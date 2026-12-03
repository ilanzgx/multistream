import { onMounted, onUnmounted } from "vue";
import { onOpenUrl, getCurrent } from "@tauri-apps/plugin-deep-link";
import { invoke } from "@tauri-apps/api/core";
import { useStreams } from "./useStreams";
import { useTabs, MAX_TABS } from "./useTabs";
import { useLiveStatus } from "./useLiveStatus";
import { parseUrlOptions } from "../lib/parseUrlOptions";
import { resolveStream } from "../lib/streamResolver";
import { toast } from "@/composables/useToast";
import { i18n } from "../i18n";

export function useDeepLink() {
  const { streams, addStream, clearStreams } = useStreams();
  const { createTab, switchTab, closeTab, getTabById } = useTabs();
  const { getStatus } = useLiveStatus();
  let unlisten: (() => void) | null = null;
  let isUnmounted = false;

  const handleDeepLink = async (urls: string[] | null) => {
    if (!urls) return;
    for (const link of urls) {
      try {
        const url = new URL(link);

        if (url.protocol === "multistream:" && (url.host === "share" || url.host === "add")) {
          const parsedStreams = parseUrlOptions(url.search);
          if (parsedStreams && parsedStreams.length > 0) {
            const isAppend = url.host === "add" || url.searchParams.get("mode") === "append";
            let openedTabId: string | null = null;
            if (!isAppend) {
              if ((streams?.value?.length ?? 0) > 0) {
                const opened = createTab({ switchTo: true });
                if (!opened) {
                  toast.warning(i18n.global.t("tabs.maxTabs", { max: MAX_TABS }));
                  continue;
                }
                openedTabId = opened.id;
              } else {
                clearStreams();
              }
            }
            const hasYoutube = parsedStreams.some((s) => s.platform === "youtube");
            if (hasYoutube) {
              toast.info(i18n.global.t("toasts.youtube.detecting"), {
                id: "yt-detecting",
                duration: 8000,
              });
            }
            let addedCount = 0;
            try {
              for (const s of parsedStreams) {
                const resolved = await resolveStream(s, getStatus);
                if (resolved) {
                  if (openedTabId) {
                    switchTab(openedTabId);
                  }
                  addStream(
                    resolved.channel,
                    resolved.platform,
                    resolved.iframeUrl,
                    resolved.displayName,
                    resolved.handle
                  );
                  addedCount++;
                } else if (s.platform === "youtube") {
                  toast.error(i18n.global.t("toasts.youtube.offline"));
                }
              }
            } finally {
              if (hasYoutube) {
                toast.dismiss("yt-detecting");
              }
            }
            if (openedTabId) {
              const createdTab = getTabById(openedTabId);
              if (createdTab && createdTab.streams.length === 0) {
                closeTab(openedTabId);
              } else {
                switchTab(openedTabId);
              }
            }
            if (addedCount > 0) {
              toast.success(i18n.global.t("import.deepLinkSuccess"));
            }
          }
        }

        if (url.protocol === "multistream:" && url.host === "kick-callback") {
          const params = new URLSearchParams(url.search);
          const code = params.get("code");
          const state = params.get("state");
          if (code && state) {
            try {
              await invoke("kick_handle_callback", { code, oauthState: state });
            } catch {
              console.error("Kick OAuth callback failed");
            }
          }
        }
      } catch (e) {
        console.error("Failed to parse deep link:", link, e);
      }
    }
  };

  onMounted(async () => {
    try {
      const unlistenFn = await onOpenUrl(handleDeepLink);
      if (isUnmounted) {
        unlistenFn();
      } else {
        unlisten = unlistenFn;
      }

      const initialUrls = await getCurrent();
      if (isUnmounted) return;

      if (initialUrls && initialUrls.length > 0) {
        await handleDeepLink(initialUrls);
      }
    } catch (e) {
      console.warn("Deep linking not supported or failed to initialize:", e);
    }
  });

  onUnmounted(() => {
    isUnmounted = true;
    if (unlisten) {
      unlisten();
    }
  });
}

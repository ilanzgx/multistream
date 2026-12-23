<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { Menu, X, WifiOff } from "@lucide/vue";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useStreams, type Platform } from "./composables/useStreams";
import { useTabs, MAX_TABS } from "./composables/useTabs";
import { usePreferences } from "./composables/usePreferences";
import { useUpdater, isTauri } from "./composables/useUpdater";
import { useLiveStatus } from "./composables/useLiveStatus";
import { useMediaCodecs } from "./composables/useMediaCodecs";
import { useAutoRecording } from "./composables/useAutoRecording";
import RecordingControls from "./components/dialogs/RecordingControls.vue";
import { useRecording } from "./composables/useRecording";
import { useDeepLink } from "./composables/useDeepLink";
import { useNetworkStatus } from "./composables/useNetworkStatus";
import { useImmersiveMode } from "./composables/useImmersiveMode";
import { useLinuxGraphics } from "./composables/useLinuxGraphics";
import ToastProvider from "./components/ui/toast/ToastProvider.vue";
import FollowedChannelsSidebar from "./components/main/FollowedChannelsSidebar.vue";
import SidebarPanel from "./components/main/SidebarPanel.vue";
import StreamGrid from "./components/main/StreamGrid.vue";
import StreamTabs from "./components/main/StreamTabs.vue";
import EmptyState from "./components/main/EmptyState.vue";
import OnboardingTour from "./components/dialogs/OnboardingTour.vue";
import TwitchAuthDialog from "./components/dialogs/TwitchAuthDialog.vue";
import KickAuthDialog from "./components/dialogs/KickAuthDialog.vue";
import YoutubeAuthDialog from "./components/dialogs/YoutubeAuthDialog.vue";
import ChangelogDialog from "./components/dialogs/ChangelogDialog.vue";
import HardwareAccelerationConfirmDialog from "./components/dialogs/HardwareAccelerationConfirmDialog.vue";

import { toast } from "@/composables/useToast";
import { useI18n } from "vue-i18n";
import { parseUrlOptions } from "./lib/parseUrlOptions";
import { resolveStream } from "./lib/streamResolver";
import { APP_LINKS } from "./config/links";
import { REFRESH_CONFIG } from "./config/api";

const sidebarRef = ref<InstanceType<typeof SidebarPanel> | null>(null);
const showOnboarding = ref(false);
const dismissedWebBanner = ref(false);
const showTwitchAuth = ref(false);
const showKickAuth = ref(false);
const showYoutubeAuth = ref(false);
const showChangelog = ref(false);

const hasOpenedOnboarding = ref(false);
const hasOpenedTwitchAuth = ref(false);
const hasOpenedKickAuth = ref(false);
const hasOpenedYoutubeAuth = ref(false);
const hasOpenedChangelog = ref(false);

watch(
  showOnboarding,
  (val) => {
    if (val) hasOpenedOnboarding.value = true;
  },
  { immediate: true }
);
watch(
  showTwitchAuth,
  (val) => {
    if (val) hasOpenedTwitchAuth.value = true;
  },
  { immediate: true }
);
watch(
  showKickAuth,
  (val) => {
    if (val) hasOpenedKickAuth.value = true;
  },
  { immediate: true }
);
watch(
  showYoutubeAuth,
  (val) => {
    if (val) hasOpenedYoutubeAuth.value = true;
  },
  { immediate: true }
);
watch(
  showChangelog,
  (val) => {
    if (val) hasOpenedChangelog.value = true;
  },
  { immediate: true }
);

const { streams, mountedStreams, addStream, clearStreams } = useStreams();
const {
  tabs,
  isTabMounted,
  activeTabId,
  hasMultipleTabs,
  createTab,
  restoreClosedTab,
  switchTab,
  cycleTab,
  switchTabByIndex,
} = useTabs();
const {
  sidebarOpen,
  setSelectedChat,
  onboardingCompleted,
  setOnboardingCompleted,
  pendingChangelogVersion,
  setPendingChangelogVersion,
  alwaysShowTabBar,
} = usePreferences();
const { checkForUpdates } = useUpdater();
const { refreshSuggestions, startPolling, suggestedStreams, lastSuggestionsFetch } =
  useLiveStatus();
const { checkVideoCodecs } = useMediaCodecs();
const { checkDependencies, restoreRecordings } = useRecording();
if (isTauri()) useAutoRecording();
const { t } = useI18n();
const { isOnline, onReconnect } = useNetworkStatus();
const {
  immersiveModeEnabled,
  isLeftPanelRevealed,
  isRightPanelRevealed,
  isTopBarRevealed,
  revealLeftPanel,
  revealRightPanel,
  revealTopBar,
  toggleFullscreen,
  handleEscape,
} = useImmersiveMode();

const emptyTabs = computed(() =>
  tabs.value.filter((tab) => isTabMounted(tab.id) && tab.streams.length === 0)
);

const shouldShowTabBar = computed(() => hasMultipleTabs.value || alwaysShowTabBar.value);

function handleTabShortcut(key: string, shiftKey: boolean): boolean {
  const lower = key.toLowerCase();
  if (lower === "t") {
    if (shiftKey) {
      const result = restoreClosedTab();
      if (result === "maxTabs") toast.warning(t("tabs.maxTabs", { max: MAX_TABS }));
      if (result === "maxStreams") toast.warning(t("toasts.add.maxStreams"));
      if (result === "duplicate") toast.warning(t("toasts.add.alreadyAdded"));
      return true;
    }
    const created = createTab({ switchTo: true });
    if (!created) {
      toast.warning(t("tabs.maxTabs", { max: MAX_TABS }));
    }
    return true;
  }

  if (lower === "w") {
    window.dispatchEvent(new CustomEvent("multistream-close-active-tab"));
    return true;
  }

  if (key === "Tab") {
    cycleTab(shiftKey ? -1 : 1);
    return true;
  }

  const num = parseInt(key, 10);
  if (num >= 1 && num <= 9) {
    switchTabByIndex(num - 1);
    return true;
  }

  return false;
}
const {
  needsConfirmation: needsGraphicsConfirmation,
  wasAutoReverted: wasGraphicsAutoReverted,
  initLinuxGraphics,
  acknowledgeRevert: acknowledgeGraphicsRevert,
} = useLinuxGraphics();

function isModalDialogOpen(): boolean {
  return (
    showOnboarding.value ||
    showTwitchAuth.value ||
    showKickAuth.value ||
    showYoutubeAuth.value ||
    showChangelog.value ||
    Boolean(document.querySelector('[role="dialog"]'))
  );
}

onReconnect(() => {
  toast.success(t("network.reconnected"), { id: "network-reconnected", duration: 3000 });
});

useDeepLink();

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (showOnboarding.value) return;

  const target = e.target as HTMLElement;
  if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) {
    return;
  }

  // Ctrl/Cmd tab shortcuts: Ctrl+T, Ctrl+Shift+T, Ctrl+W, Ctrl+Tab, Ctrl+1..9
  if (e.ctrlKey || e.metaKey) {
    if (handleTabShortcut(e.key, e.shiftKey)) {
      e.preventDefault();
      return;
    }
  }

  // F11: toggle fullscreen
  if (e.key === "F11") {
    e.preventDefault();
    toggleFullscreen();
    return;
  }

  // Escape: exit immersive mode / auto-hide revealed panels if no modal dialog is open
  if (e.key === "Escape") {
    if (!isModalDialogOpen()) {
      handleEscape();
      return;
    }
  }

  const num = parseInt(e.key, 10);
  if (num >= 1 && num <= 9) {
    const stream = streams.value[num - 1];
    if (stream) {
      setSelectedChat(`${stream.platform}:${stream.channel}`);
    }
    return;
  }

  // S: screenshot focused stream
  if (e.key.toLowerCase() === "s") {
    window.dispatchEvent(new CustomEvent("multistream-screenshot"));
    return;
  }

  // D: open add stream dialog
  if (e.key.toLowerCase() === "d") {
    window.dispatchEvent(
      new CustomEvent("multistream-show-dialog", {
        detail: "add-stream",
      })
    );
  }
}

function handleFrameShortcuts(e: MessageEvent) {
  if (e.data?.type !== "SHORTCUT" || showOnboarding.value) return;

  if (e.data?.ctrlKey && typeof e.data?.key === "string") {
    if (handleTabShortcut(e.data.key, Boolean(e.data.shiftKey))) {
      return;
    }
  }

  if (e.data?.key === "F11") {
    toggleFullscreen();
    return;
  }

  if (e.data?.key === "Escape") {
    if (!isModalDialogOpen()) {
      handleEscape();
      return;
    }
  }

  // 1-9: quick select chat
  const num = parseInt(e.data.key, 10);
  if (num >= 1 && num <= 9) {
    const stream = streams.value[num - 1];
    if (stream) {
      setSelectedChat(`${stream.platform}:${stream.channel}`);
    }
    return;
  }

  // S: screenshot focused stream
  if (e.data?.key?.toLowerCase() === "s") {
    window.dispatchEvent(new CustomEvent("multistream-screenshot"));
    return;
  }

  // D: open add stream dialog
  if (e.data?.key?.toLowerCase() === "d") {
    window.dispatchEvent(
      new CustomEvent("multistream-show-dialog", {
        detail: "add-stream",
      })
    );
  }
}

watch(immersiveModeEnabled, (enabled) => {
  if (enabled) {
    toast.info(t("preferences.immersive.toastEnabled"), {
      id: "immersive-mode-toast",
      duration: 3500,
    });
  }
});

watch(streams, (newStreams) => {
  if (
    newStreams.length === 0 &&
    (suggestedStreams.value.length === 0 ||
      Date.now() - lastSuggestionsFetch.value >= REFRESH_CONFIG.suggestionsInterval)
  ) {
    refreshSuggestions();
  }
});

function handleDialogShowEvent(e: Event) {
  const evt = e as CustomEvent;
  if (evt.detail === "onboarding-tour") {
    showOnboarding.value = true;
  } else if (evt.detail === "twitch-auth") {
    showTwitchAuth.value = true;
  } else if (evt.detail === "kick-auth") {
    showKickAuth.value = true;
  } else if (evt.detail === "youtube-auth") {
    showYoutubeAuth.value = true;
  } else if (evt.detail === "changelog") {
    showChangelog.value = true;
  }
}

let unlistenWatch: UnlistenFn | null = null;

let deferredStartupTimer: ReturnType<typeof setTimeout> | null = null;

onMounted(async () => {
  window.addEventListener("keydown", handleGlobalKeyDown);
  window.addEventListener("message", handleFrameShortcuts);
  window.addEventListener("multistream-show-dialog", handleDialogShowEvent);

  if (isTauri()) {
    void restoreRecordings();
    try {
      unlistenWatch = await listen<{ channel: string; platform: Platform }>(
        "notification-watch",
        async (event) => {
          const { channel, platform } = event.payload;
          if (platform === "youtube") {
            const resolved = await resolveStream({ channel, platform });
            if (resolved) {
              addStream(
                resolved.channel,
                resolved.platform,
                resolved.iframeUrl,
                resolved.displayName,
                resolved.handle
              );
              return;
            }
          }
          addStream(channel, platform);
        }
      );
    } catch (e) {
      console.warn("Failed to register notification listener:", e);
    }
  }

  if (!onboardingCompleted.value) {
    if (pendingChangelogVersion.value) {
      setPendingChangelogVersion("");
    }
    showOnboarding.value = true;
  } else if (pendingChangelogVersion.value) {
    const normalizedPending = pendingChangelogVersion.value.replace(/^v/, "").trim();
    const normalizedCurrent = (import.meta.env.VITE_APP_VERSION || "").replace(/^v/, "").trim();
    setPendingChangelogVersion("");
    if (!normalizedCurrent || normalizedPending === normalizedCurrent) {
      showChangelog.value = true;
    }
  }

  // Defer non-visual background checks so they do not compete with initial paint & sidebar load
  deferredStartupTimer = setTimeout(() => {
    deferredStartupTimer = null;
    checkForUpdates();
    checkVideoCodecs();
    checkDependencies();

    if (isTauri()) {
      void initLinuxGraphics().then(() => {
        if (wasGraphicsAutoReverted.value) {
          toast.warning(t("settings.hardwareAcceleration.autoRevertedToast"), {
            duration: 6000,
          });
          void acknowledgeGraphicsRevert();
        }
      });
    }
  }, 1500);

  // start polling favorites live status (every 30s)
  startPolling();

  // check for streams on startup
  try {
    const parsedStreams = parseUrlOptions(window.location.search);

    if (parsedStreams === null) {
      if (streams.value.length === 0) {
        refreshSuggestions();
      }
    } else {
      if ((await clearStreams()) === false) return;
      const startupTabId = activeTabId.value;
      for (const s of parsedStreams) {
        const resolved = await resolveStream(s);
        if (resolved) {
          if (!switchTab(startupTabId)) break;
          addStream(
            resolved.channel,
            resolved.platform,
            resolved.iframeUrl,
            resolved.displayName,
            resolved.handle
          );
        } else if (s.platform === "youtube") {
          toast.error(t("toasts.youtube.offline"));
        }
      }
      switchTab(startupTabId);
      window.history.replaceState({}, "", window.location.pathname);
    }
  } catch {
    toast.error(t("import.invalidCustom"));
    window.history.replaceState({}, "", window.location.pathname);
  }
});

onUnmounted(() => {
  if (deferredStartupTimer !== null) {
    clearTimeout(deferredStartupTimer);
    deferredStartupTimer = null;
  }
  window.removeEventListener("keydown", handleGlobalKeyDown);
  window.removeEventListener("message", handleFrameShortcuts);
  window.removeEventListener("multistream-show-dialog", handleDialogShowEvent);

  if (unlistenWatch) {
    unlistenWatch();
  }
});
</script>

<template>
  <div class="flex h-screen overflow-hidden bg-[#191b1f]">
    <!-- offline banner -->
    <Transition
      enter-active-class="transition duration-300 ease-out"
      enter-from-class="opacity-0 -translate-y-2 scale-95"
      enter-to-class="opacity-100 translate-y-0 scale-100"
      leave-active-class="transition duration-200 ease-in"
      leave-from-class="opacity-100 translate-y-0 scale-100"
      leave-to-class="opacity-0 -translate-y-2 scale-95"
    >
      <div
        v-if="!isOnline"
        data-testid="network-offline-banner"
        class="fixed top-3 left-1/2 -translate-x-1/2 z-50 pointer-events-none flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#14161a]/95 border border-[#2a2d33] text-xs shadow-xl shadow-black/50 backdrop-blur-md select-none"
      >
        <WifiOff class="size-3.5 text-zinc-400 shrink-0" />
        <span class="text-zinc-200 font-medium">{{ $t("network.offline") }}</span>
        <span class="text-zinc-500 font-normal">({{ $t("network.reconnecting") }})</span>
      </div>
    </Transition>

    <!-- left sidebar -->
    <FollowedChannelsSidebar />

    <div class="flex flex-col flex-1 overflow-hidden relative">
      <div
        v-if="!isTauri() && !dismissedWebBanner"
        class="w-full flex items-center justify-center gap-4 px-4 py-2 bg-[#14161a] border-b border-[#2a2d33] shrink-0 animate-in fade-in slide-in-from-top-2 duration-300"
      >
        <span class="text-[13px] text-[#e0e0e0] whitespace-nowrap">{{
          $t("webBanner.title")
        }}</span>
        <div class="flex items-center gap-3 border-l border-[#2a2d33] pl-3">
          <a
            :href="APP_LINKS.github.releases"
            target="_blank"
            class="text-[13px] font-medium text-white hover:text-gray-300 transition-colors"
            >{{ $t("webBanner.button") }}</a
          >
          <button
            :aria-label="$t('common.close')"
            class="text-[#787774] hover:text-white transition-colors flex items-center justify-center cursor-pointer"
            @click="dismissedWebBanner = true"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <!-- tab bar -->
      <StreamTabs />

      <!-- main -->
      <main class="flex-1 overflow-y-auto bg-[#1f2227]">
        <!-- stream grid (kept mounted across visited tabs to preserve iframes / Graveyard) -->
        <StreamGrid v-if="mountedStreams.length > 0" v-show="streams.length > 0" />

        <div
          v-for="tab in emptyTabs"
          v-show="tab.id === activeTabId"
          :key="tab.id"
          class="h-full overflow-y-auto"
        >
          <EmptyState
            :data-testid="tab.id === activeTabId ? 'empty-state' : undefined"
            @add="sidebarRef?.openAddDialog()"
            @tour="showOnboarding = true"
          />
        </div>
      </main>
    </div>

    <!-- sidebar -->
    <SidebarPanel ref="sidebarRef" />

    <!-- edge hover trigger zones for immersive mode -->
    <div
      v-if="immersiveModeEnabled && shouldShowTabBar && !isTopBarRevealed"
      data-testid="immersive-top-trigger"
      class="fixed top-0 inset-x-0 h-2.5 z-40 pointer-events-auto"
      @mouseenter="revealTopBar"
    />
    <div
      v-if="immersiveModeEnabled && !isLeftPanelRevealed"
      data-testid="immersive-left-trigger"
      class="fixed inset-y-0 left-0 w-3.5 z-40 pointer-events-auto"
      @mouseenter="revealLeftPanel"
    />
    <div
      v-if="immersiveModeEnabled && !isRightPanelRevealed"
      data-testid="immersive-right-trigger"
      class="fixed inset-y-0 right-0 w-3.5 z-40 pointer-events-auto"
      @mouseenter="revealRightPanel"
    />

    <!-- toggle button -->
    <button
      v-if="!sidebarOpen && !immersiveModeEnabled"
      :aria-label="$t('sidebar.openSidebar')"
      class="fixed right-0 top-5/12 -translate-y-1/2 flex items-center justify-center w-8 py-6 bg-[#14161a] border border-r-0 border-[#2a2d33] rounded-l-lg shadow-xl shadow-black/30 cursor-pointer transition-all duration-300 hover:w-8 hover:bg-[#1c1f24] hover:border-[#3a3f4b] hover:shadow-black/50 group animate-in fade-in slide-in-from-right-2"
      @click="sidebarOpen = true"
    >
      <Menu class="size-4 text-gray-400 group-hover:text-white transition-colors duration-200" />
    </button>

    <ToastProvider />

    <!-- onboarding tour -->
    <OnboardingTour
      v-if="hasOpenedOnboarding"
      v-model:open="showOnboarding"
      :allow-outside-close="onboardingCompleted"
      @complete="setOnboardingCompleted(true)"
    />

    <RecordingControls />
    <TwitchAuthDialog v-if="hasOpenedTwitchAuth" v-model:open="showTwitchAuth" />
    <KickAuthDialog v-if="hasOpenedKickAuth" v-model:open="showKickAuth" />
    <YoutubeAuthDialog v-if="hasOpenedYoutubeAuth" v-model:open="showYoutubeAuth" />
    <ChangelogDialog v-if="hasOpenedChangelog" v-model:open="showChangelog" />
    <HardwareAccelerationConfirmDialog v-if="needsGraphicsConfirmation" />
  </div>
</template>

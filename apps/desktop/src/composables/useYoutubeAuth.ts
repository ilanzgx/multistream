import { ref, computed, onScopeDispose } from "vue";
import { createSharedComposable } from "@vueuse/core";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "./useUpdater";
import { toast } from "./useToast";
import { i18n } from "@/i18n";

export interface YouTubeAuthState {
  authenticated: boolean;
  username: string | null;
  avatarUrl: string | null;
}

const _useYoutubeAuth = () => {
  const authenticated = ref(false);
  const username = ref<string | null>(null);
  const avatarUrl = ref<string | null>(null);
  const loading = ref(false);

  const isAuthenticated = computed(() => authenticated.value);

  let unlistenAuthChanged: UnlistenFn | null = null;
  let unlistenAuthError: UnlistenFn | null = null;
  let unlistenAuthExpired: UnlistenFn | null = null;
  let initPromise: Promise<void> | null = null;

  async function init() {
    if (!isTauri()) return;

    if (!unlistenAuthChanged) {
      unlistenAuthChanged = await listen<YouTubeAuthState>("youtube-auth-changed", (event) => {
        authenticated.value = event.payload.authenticated;
        username.value = event.payload.username;
        avatarUrl.value = event.payload.avatarUrl ?? null;
      });
    }

    if (!unlistenAuthError) {
      unlistenAuthError = await listen<string>("youtube-auth-error", (event) => {
        window.dispatchEvent(new CustomEvent("youtube-auth-error", { detail: event.payload }));
      });
    }

    if (!unlistenAuthExpired) {
      unlistenAuthExpired = await listen("youtube-auth-expired", () => {
        authenticated.value = false;
        username.value = null;
        avatarUrl.value = null;
        toast.warning(i18n.global.t("chat.youtube.authExpired"), {
          id: "youtube-auth-expired",
          duration: 6000,
        });
      });
    }

    try {
      const state = await invoke<YouTubeAuthState>("youtube_get_auth_state");
      authenticated.value = state.authenticated;
      username.value = state.username;
      avatarUrl.value = state.avatarUrl ?? null;
    } catch {
      authenticated.value = false;
      username.value = null;
      avatarUrl.value = null;
    }
  }

  function ensureInit() {
    if (!initPromise) {
      initPromise = init().catch((error) => {
        initPromise = null;
        throw error;
      });
    }
    return initPromise;
  }

  async function startLogin() {
    if (!isTauri() || loading.value) return;
    await ensureInit();
    loading.value = true;
    try {
      await invoke("youtube_login");
    } catch (e) {
      console.error("Failed to start YouTube auth flow:", e);
      window.dispatchEvent(new CustomEvent("youtube-auth-error", { detail: String(e) }));
    } finally {
      loading.value = false;
    }
  }

  async function logout() {
    if (!isTauri()) return;
    try {
      await invoke("youtube_logout");
    } catch (e) {
      console.error("Failed to logout from YouTube:", e);
    }
  }

  async function cancelLogin() {
    if (!isTauri()) return;
    try {
      await invoke("youtube_cancel_login");
    } catch (e) {
      console.error("Failed to cancel YouTube auth flow:", e);
    }
  }

  onScopeDispose(() => {
    unlistenAuthChanged?.();
    unlistenAuthError?.();
    unlistenAuthExpired?.();
  });

  if (isTauri()) {
    ensureInit().catch(console.error);
  }

  return {
    authenticated: isAuthenticated,
    username,
    avatarUrl,
    loading,
    startLogin,
    cancelLogin,
    logout,
  };
};

export const useYoutubeAuth = createSharedComposable(_useYoutubeAuth);

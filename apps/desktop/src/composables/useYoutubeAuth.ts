import { resetSendGuard } from "./../lib/youtubeSendGuard";
import { ref, computed, onScopeDispose } from "vue";
import { createSharedComposable } from "@vueuse/core";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "./useUpdater";
import { useNetworkStatus } from "./useNetworkStatus";
import { toast } from "./useToast";
import { i18n } from "@/i18n";

export interface YouTubeAuthState {
  authenticated: boolean;
  username: string | null;
  avatarUrl: string | null;
}

let nextAttemptId = Date.now();

const _useYoutubeAuth = () => {
  const authenticated = ref(false);
  const username = ref<string | null>(null);
  const avatarUrl = ref<string | null>(null);
  const loading = ref(false);
  const loginFailed = ref(false);

  const isAuthenticated = computed(() => authenticated.value);

  const revision = ref(0);
  const listeners: UnlistenFn[] = [];
  let disposed = false;
  type LoginAttempt = { id: number; request?: Promise<boolean> };
  let activeAttempt: LoginAttempt | undefined;
  let closingLogin: Promise<boolean | undefined> | undefined;
  let initPromise: Promise<void> | undefined;

  function applyState(state: YouTubeAuthState) {
    if (!state.authenticated || (username.value && username.value !== state.username))
      resetSendGuard();
    username.value = state.username;
    avatarUrl.value = state.avatarUrl ?? null;
    authenticated.value = state.authenticated;
    revision.value++;
  }

  async function register<T>(name: string, apply: (payload: T) => void) {
    const unlisten = await listen<T>(name, (event) => {
      if (!disposed) apply(event.payload);
    });
    if (disposed) unlisten();
    else listeners.push(unlisten);
  }

  async function init() {
    try {
      await register<YouTubeAuthState>("youtube-auth-changed", applyState);
      if (disposed) return;
      await register("youtube-auth-expired", () => {
        applyState({ authenticated: false, username: null, avatarUrl: null });
        toast.warning(i18n.global.t("chat.youtube.authExpired"), {
          id: "youtube-auth-expired",
          duration: 6000,
        });
      });
      if (disposed) return;
      await register("youtube-auth-storage-error", () => {
        toast.warning(i18n.global.t("chat.youtube.authStorageWarning"), {
          id: "youtube-auth-storage-error",
        });
      });
    } catch (error) {
      listeners.splice(0).forEach((unlisten) => unlisten());
      throw error;
    }
    if (disposed) return;
    const before = revision.value;
    try {
      const state = await invoke<YouTubeAuthState>("youtube_get_auth_state");
      if (!disposed && before === revision.value) applyState(state);
    } catch (error) {
      if (!disposed && before === revision.value) {
        console.error("Failed to read YouTube auth state:", error);
      }
    }
  }

  function ensureInit() {
    initPromise ??= init().catch((error) => {
      initPromise = undefined;
      throw error;
    });
    return initPromise;
  }

  async function startLogin() {
    if (!isTauri() || disposed || activeAttempt) return;
    const attempt: LoginAttempt = { id: ++nextAttemptId };
    activeAttempt = attempt;
    loading.value = true;
    loginFailed.value = false;
    try {
      await ensureInit();
      if (closingLogin) await closingLogin;
      if (activeAttempt !== attempt || disposed || authenticated.value) return;
      attempt.request = invoke<boolean>("youtube_login", { attemptId: attempt.id });
      const completed = await attempt.request;
      if (activeAttempt === attempt && !disposed) return completed;
    } catch (error) {
      if (activeAttempt !== attempt || disposed) return;
      console.error("Failed to start YouTube auth flow:", error);
      loginFailed.value = true;
    } finally {
      if (activeAttempt === attempt) {
        activeAttempt = undefined;
        loading.value = false;
      }
    }
  }

  async function logout() {
    if (!isTauri()) return;
    await cancelLogin();
    try {
      await invoke("youtube_logout");
    } catch (error) {
      console.error("Failed to logout from YouTube:", error);
    }
  }

  async function cancelLogin() {
    const attempt = activeAttempt;
    if (!attempt) return;
    activeAttempt = undefined;
    loading.value = false;
    if (!attempt.request) return;
    closingLogin = attempt.request.catch(() => undefined);
    try {
      await invoke("youtube_cancel_login", { attemptId: attempt.id });
    } catch (error) {
      console.error("Failed to cancel YouTube auth flow:", error);
    }
  }

  const { onReconnect } = useNetworkStatus();
  if (isTauri()) {
    onReconnect(() => {
      void ensureInit()
        .then(() => (disposed ? undefined : invoke("youtube_restore_auth")))
        .catch(console.error);
    });
  }

  onScopeDispose(() => {
    disposed = true;
    void cancelLogin();
    listeners.splice(0).forEach((unlisten) => unlisten());
  });

  if (isTauri()) {
    ensureInit().catch(console.error);
  }

  return {
    authenticated: isAuthenticated,
    username,
    avatarUrl,
    loading,
    loginFailed,
    revision,
    startLogin,
    cancelLogin,
    logout,
  };
};

export const useYoutubeAuth = createSharedComposable(_useYoutubeAuth);

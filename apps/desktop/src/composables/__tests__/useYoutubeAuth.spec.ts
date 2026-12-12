import { describe, it, expect, beforeEach, vi } from "vitest";
import { effectScope } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useYoutubeAuth } from "../useYoutubeAuth";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

vi.mock("../useUpdater", () => ({
  isTauri: vi.fn(() => true),
}));

vi.mock("../useToast", () => ({
  toast: {
    warning: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const reconnect = vi.hoisted(() => ({ callback: undefined as (() => void) | undefined }));
vi.mock("../useNetworkStatus", () => ({
  useNetworkStatus: () => ({
    onReconnect: (callback: () => void) => {
      reconnect.callback = callback;
    },
  }),
}));

describe("useYoutubeAuth composable", () => {
  const listeners = new Map<string, (event: { payload: unknown }) => void>();

  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
    reconnect.callback = undefined;
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      listeners.set(eventName, cb as (event: { payload: unknown }) => void);
      return () => {};
    });
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "youtube_get_auth_state") {
        return { authenticated: false, username: null, avatarUrl: null };
      }
      return undefined;
    });
  });

  it("cancels the matching login attempt before logging out", async () => {
    // Arrange
    const scope = effectScope();
    const auth = scope.run(() => useYoutubeAuth())!;
    const login = createDeferred<void>();
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "youtube_login") return login.promise;
      if (cmd === "youtube_cancel_login") login.resolve();
      if (cmd === "youtube_get_auth_state") return { authenticated: false, username: null };
    });

    // Act
    const starting = auth.startLogin();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("youtube_login", expect.anything()));
    await auth.logout();
    await starting;

    // Assert
    const args = vi.mocked(invoke).mock.calls.find(([cmd]) => cmd === "youtube_login")?.[1];
    expect(invoke).toHaveBeenCalledWith("youtube_cancel_login", args);
    expect(invoke).toHaveBeenLastCalledWith("youtube_logout");
    expect(auth.loading.value).toBe(false);
    scope.stop();
  });

  it("waits for a cancelled login and ignores its close result when reopened", async () => {
    // Arrange
    const scope = effectScope();
    const auth = scope.run(() => useYoutubeAuth())!;
    const first = createDeferred<boolean>();
    const login = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(true);
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "youtube_login") return login();
      if (cmd === "youtube_get_auth_state") return { authenticated: false };
    });

    // Act
    const oldFlow = auth.startLogin();
    await vi.waitFor(() => expect(login).toHaveBeenCalledOnce());
    await auth.cancelLogin();
    const newFlow = auth.startLogin();
    await Promise.resolve();
    const countBeforeClose = login.mock.calls.length;
    first.resolve(false);
    const results = await Promise.all([oldFlow, newFlow]);

    // Assert
    expect(countBeforeClose).toBe(1);
    expect(results).toEqual([undefined, true]);
    expect(login).toHaveBeenCalledTimes(2);
    expect(auth.loading.value).toBe(false);
    scope.stop();
  });

  it("cancels before dispatching IPC while listeners initialize", async () => {
    // Arrange
    const registration = createDeferred<() => void>();
    vi.mocked(listen).mockReturnValueOnce(registration.promise);
    const scope = effectScope();
    const auth = scope.run(() => useYoutubeAuth())!;

    // Act
    const starting = auth.startLogin();
    await auth.cancelLogin();
    registration.resolve(vi.fn());
    await starting;

    // Assert
    expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual(["youtube_get_auth_state"]);
    expect(auth.loading.value).toBe(false);
    scope.stop();
  });

  it("unregisters a listener that resolves after disposal", async () => {
    // Arrange
    const registration = createDeferred<() => void>();
    const unlisten = vi.fn();
    vi.mocked(listen).mockReturnValueOnce(registration.promise);
    const scope = effectScope();

    // Act
    scope.run(() => useYoutubeAuth());
    scope.stop();
    registration.resolve(unlisten);
    await registration.promise;

    // Assert
    expect(unlisten).toHaveBeenCalledOnce();
    expect(listen).toHaveBeenCalledOnce();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("ignores a stale startup snapshot after a live auth event", async () => {
    // Arrange
    const scope = effectScope();
    const snapshot = createDeferred<{ authenticated: boolean }>();
    vi.mocked(invoke).mockReturnValueOnce(snapshot.promise);
    const auth = scope.run(() => useYoutubeAuth())!;
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("youtube_get_auth_state"));

    // Act
    listeners.get("youtube-auth-changed")?.({
      payload: { authenticated: true, username: "connected", avatarUrl: null },
    });
    snapshot.resolve({ authenticated: false });
    await snapshot.promise;

    // Assert
    expect(auth.authenticated.value).toBe(true);
    expect(auth.username.value).toBe("connected");
    scope.stop();
  });

  it("reports a rejected login without rendering raw backend errors", async () => {
    // Arrange
    const scope = effectScope();
    const auth = scope.run(() => useYoutubeAuth())!;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "youtube_login") throw new Error("raw error");
      return { authenticated: false, username: null, avatarUrl: null };
    });

    // Act
    await auth.startLogin();

    // Assert
    expect(auth.loginFailed.value).toBe(true);
    expect(auth.loading.value).toBe(false);
    log.mockRestore();
    scope.stop();
  });

  it("requests revalidation on network reconnect", async () => {
    // Arrange
    const scope = effectScope();
    scope.run(() => useYoutubeAuth());

    // Act
    reconnect.callback?.();

    // Assert
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("youtube_restore_auth"));
    scope.stop();
  });

  it("should react to youtube-auth-changed and youtube-auth-expired events", async () => {
    // Arrange
    const scope = effectScope();
    const auth = scope.run(() => useYoutubeAuth())!;
    await vi.waitFor(() => expect(listeners.has("youtube-auth-expired")).toBe(true));

    // Act
    listeners.get("youtube-auth-changed")?.({
      payload: {
        authenticated: true,
        username: "ilangaming",
        avatarUrl: "https://yt3.ggpht.com/avatar.jpg",
      },
    });

    // Assert
    expect(auth.authenticated.value).toBe(true);
    expect(auth.username.value).toBe("ilangaming");
    expect(auth.avatarUrl.value).toBe("https://yt3.ggpht.com/avatar.jpg");

    // Act
    listeners.get("youtube-auth-expired")?.({ payload: undefined });

    // Assert
    expect(auth.authenticated.value).toBe(false);
    expect(auth.username.value).toBeNull();
    scope.stop();
  });
});

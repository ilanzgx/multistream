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

describe("useYoutubeAuth composable", () => {
  const listeners = new Map<string, (event: { payload: unknown }) => void>();

  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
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

  it("should start login, cancel login, and logout via Tauri IPC", async () => {
    // Arrange
    const scope = effectScope();
    const auth = scope.run(() => useYoutubeAuth())!;

    // Act
    await auth.startLogin();
    await auth.cancelLogin();
    await auth.logout();

    // Assert
    expect(invoke).toHaveBeenCalledWith("youtube_login");
    expect(invoke).toHaveBeenCalledWith("youtube_cancel_login");
    expect(invoke).toHaveBeenCalledWith("youtube_logout");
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

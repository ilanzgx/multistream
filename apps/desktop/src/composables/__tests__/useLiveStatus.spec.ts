import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { type RecordingRule, ruleKey } from "../useRecordingRules";
import { useLiveStatus } from "../useLiveStatus";
import { ref, effectScope, type EffectScope } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "../useToast";

// Module-level refs so tests can populate them before startPolling
const rules = ref<Record<string, RecordingRule>>({});
vi.mock("../useRecordingRules", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useRecordingRules")>()),
  useRecordingRules: () => ({ rules }),
}));
const mockRecents = ref<any[]>([]);
const mockFavorites = ref<any[]>([]);
const mockNotificationsEnabled = ref(false);
const mockVisibility = ref<"visible" | "hidden">("visible");
const mockAddStream = vi.fn();
const mockStreams = ref<any[]>([]);
const mockIsTauri = vi.fn(() => false);

vi.mock("../useRecents", () => ({
  useRecents: () => ({
    recents: mockRecents,
  }),
}));

vi.mock("../useFavorites", () => ({
  useFavorites: () => ({
    favorites: mockFavorites,
  }),
}));

vi.mock("../usePreferences", () => ({
  usePreferences: () => ({
    notificationsEnabled: mockNotificationsEnabled,
  }),
}));

vi.mock("../useStreams", () => ({
  useStreams: () => ({
    addStream: mockAddStream,
    streams: mockStreams,
  }),
}));

vi.mock("../useToast", () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@vueuse/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vueuse/core")>();
  return {
    ...actual,
    useDocumentVisibility: () => mockVisibility,
    createSharedComposable: (fn: any) => fn,
  };
});

vi.mock("@/lib/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/http")>();
  return {
    ...actual,
    isTauri: () => mockIsTauri(),
  };
});

vi.mock("vue-i18n", () => ({
  useI18n: () => ({
    t: (key: string, params?: any) => (params ? `${key}:${JSON.stringify(params)}` : key),
  }),
}));

vi.mock("@/i18n", () => ({
  i18n: {
    global: {
      t: (key: string, params?: any) => (params ? `${key}:${JSON.stringify(params)}` : key),
    },
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]),
}));

describe("useLiveStatus composable unit tests (Critical Paths)", () => {
  let scope: EffectScope;
  let sut: ReturnType<typeof useLiveStatus>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockRecents.value = [];
    mockFavorites.value = [];
    mockStreams.value = [];
    mockNotificationsEnabled.value = false;
    mockVisibility.value = "visible";
    mockIsTauri.mockReturnValue(false);

    scope = effectScope();
    sut = scope.run(() => useLiveStatus())!;
    sut.stopPolling();
    sut.statuses.value = {};
  });

  afterEach(() => {
    scope.stop();
    vi.useRealTimers();
  });

  describe("Initial State", () => {
    it("should initialize with default states", () => {
      // Arrange & Act & Assert
      expect(sut.isChecking.value).toBe(false);
      expect(sut.isLoadingSuggestions.value).toBe(false);
      expect(Object.keys(sut.statuses.value).length).toBe(0);
      expect(sut.suggestedStreams.value.length).toBe(0);
    });
  });

  describe("getStatus()", () => {
    it("should retrieve correctly the status for registered streams", () => {
      // Arrange
      sut.statuses.value["twitch:gaules"] = {
        isLive: true,
        viewerCount: 45000,
      };
      sut.statuses.value["kick:alanzoka"] = { isLive: false };

      // Act & Assert
      expect(sut.getStatus("gaules", "twitch")).toEqual({
        isLive: true,
        viewerCount: 45000,
      });
      expect(sut.getStatus("alanzoka", "kick")).toEqual({ isLive: false });
    });

    it("should handle case-insensitivity on channel names", () => {
      // Arrange
      sut.statuses.value["twitch:ninja"] = { isLive: true };

      // Act & Assert
      expect(sut.getStatus("NINJA", "twitch")).toEqual({ isLive: true });
      expect(sut.getStatus("NiNjA", "twitch")).toEqual({ isLive: true });
    });

    it("should return null for non-existent channels or unsupported platforms", () => {
      // Arrange & Act & Assert
      expect(sut.getStatus("unknown", "twitch")).toBeNull();
      expect(sut.getStatus("gaules", "custom" as any)).toBeNull();
      expect(sut.getStatus("gaules", "youtube" as any)).toBeNull();
    });

    it("should find Twitch and Kick status by displayName when query differs from channel slug", () => {
      // Arrange
      sut.statuses.value["twitch:gaules"] = {
        isLive: true,
        displayName: "Gaules",
        viewerCount: 25000,
      };
      sut.statuses.value["kick:alanzoka_stream"] = {
        isLive: true,
        displayName: "Alanzoka",
        viewerCount: 12000,
      };

      // Act & Assert
      expect(sut.getStatus("Gaules", "twitch")?.viewerCount).toBe(25000);
      expect(sut.getStatus("gaules", "twitch")?.viewerCount).toBe(25000);
      expect(sut.getStatus("Alanzoka", "kick")?.viewerCount).toBe(12000);
      expect(sut.getStatus("alanzoka", "kick")?.viewerCount).toBe(12000);
    });

    it("should find YouTube status by videoId present in liveStreams array", () => {
      // Arrange
      sut.statuses.value["youtube:cazetv"] = {
        isLive: true,
        displayName: "CazéTV",
        handle: "@CazeTV",
        videoId: "mainVid1",
        liveStreams: [
          { videoId: "streamVid1", title: "Game 1", viewerCount: 150000 },
          { videoId: "streamVid2", title: "Game 2", viewerCount: 80000 },
        ],
      };

      // Act
      const result = sut.getStatus("streamVid2", "youtube");

      // Assert
      expect(result).not.toBeNull();
      expect(result?.displayName).toBe("CazéTV");
      expect(result?.handle).toBe("@CazeTV");
      expect(result?.videoId).toBe("streamVid2");
      expect(result?.title).toBe("Game 2");
      expect(result?.viewerCount).toBe(80000);
    });

    it("should normalize @ when matching YouTube channel or handle in getStatus", () => {
      // Arrange
      sut.statuses.value["youtube:cazetv"] = {
        isLive: true,
        displayName: "CazéTV",
        handle: "@CazeTV",
        videoId: "vid123",
      };

      // Act & Assert
      expect(sut.getStatus("@CazeTV", "youtube")?.displayName).toBe("CazéTV");
      expect(sut.getStatus("cazetv", "youtube")?.displayName).toBe("CazéTV");
      expect(sut.getStatus("CazeTV", "youtube")?.displayName).toBe("CazéTV");
    });
  });

  describe("Polling Controls", () => {
    it("should not start polling when there are no channels to track", () => {
      // Arrange
      mockRecents.value = [];
      mockFavorites.value = [];

      // Act
      sut.startPolling();

      // Assert
      expect(sut.isChecking.value).toBe(false);
    });

    it("should start interval polling without duplicating existing ones", async () => {
      // Arrange
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ data: { c0: { stream: { viewersCount: 100 } } } }),
      } as Response);

      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      await vi.advanceTimersByTimeAsync(1100);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Act
      sut.startPolling(); // duplicate call since watcher already started it
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Fast-forward interval
      await vi.advanceTimersByTimeAsync(60000);

      // Assert
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      fetchSpy.mockRestore();
    });

    it("should safely stop polling and clear the interval id", async () => {
      // Arrange
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ data: { c0: { stream: { viewersCount: 100 } } } }),
      } as Response);

      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      await vi.advanceTimersByTimeAsync(1100);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Act
      sut.stopPolling();
      sut.stopPolling(); // safe multiple calls

      await vi.advanceTimersByTimeAsync(60000);

      // Assert
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      fetchSpy.mockRestore();
    });

    it("should clean up intervals on scope dispose", async () => {
      // Arrange
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ data: { c0: { stream: { viewersCount: 100 } } } }),
      } as Response);

      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      await vi.advanceTimersByTimeAsync(1100);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Act
      scope.stop();
      await vi.advanceTimersByTimeAsync(60000);

      // Assert
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      fetchSpy.mockRestore();
    });

    it("should start suggestions polling interval and refresh periodically when streams are empty", async () => {
      // Arrange
      mockStreams.value = [];
      expect(sut.lastSuggestionsFetch.value).toBe(0);
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({
          data: { user: null, users: [], streams: { edges: [] } },
        }),
      } as Response);

      // Act
      sut.startPolling();
      expect(sut.lastSuggestionsFetch.value).toBe(0);

      // Advance by 5 minutes (300,000ms)
      await vi.advanceTimersByTimeAsync(300000);

      // Assert
      expect(sut.lastSuggestionsFetch.value).toBeGreaterThan(0);

      fetchSpy.mockRestore();
    });

    it("should not auto-refresh suggestions when active streams are open", async () => {
      // Arrange
      mockStreams.value = [{ channel: "gaules", platform: "twitch" }];
      expect(sut.lastSuggestionsFetch.value).toBe(0);
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      // Act
      sut.startPolling();
      await vi.advanceTimersByTimeAsync(300000);

      // Assert
      expect(sut.lastSuggestionsFetch.value).toBe(0);

      fetchSpy.mockRestore();
    });
  });

  describe("checkAll (Early return)", () => {
    it("should return early and clean statuses if no channels are available from favorites/recents", async () => {
      // Arrange
      sut.statuses.value["twitch:old"] = { isLive: true };
      mockRecents.value = [];
      mockFavorites.value = [];

      // Act
      await sut.checkAll();

      // Assert
      expect(Object.keys(sut.statuses.value).length).toBe(0);
      expect(sut.isChecking.value).toBe(false);
    });

    it("should not reset previousStatuses when all channels are removed (EC-14)", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "streamer1", platform: "twitch" }];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({
          data: {
            c0: {
              profileImageURL: "https://example.com/avatar.png",
              stream: {
                title: "Live Stream",
                viewersCount: 1000,
                game: { displayName: "Game" },
              },
            },
          },
        }),
      } as Response);

      await sut.checkAll();
      expect(sut.getStatus("streamer1", "twitch")?.isLive).toBe(true);

      // Act
      mockFavorites.value = [];
      await sut.checkAll();

      // Assert
      expect(sut.statuses.value).toEqual({});

      fetchSpy.mockRestore();
    });

    it("checks active recording rules in the background without enabling notifications", async () => {
      // Arrange
      const favorite = { channel: "gaules", platform: "twitch" as const, addedAt: 1 };
      mockFavorites.value = [favorite];
      mockVisibility.value = "hidden";
      rules.value[ruleKey(favorite)] = {
        enabled: true,
        quality: "",
        folder: "",
        minutes: 0,
        limit: 1,
      };
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(
          new Response(JSON.stringify({ data: { c0: { stream: { id: "live1", title: "test" } } } }))
        );
      try {
        // Act
        await sut.checkAll();

        // Assert
        expect(sut.getStatus("gaules", "twitch")?.broadcastId).toBe("live1");
        expect(mockNotificationsEnabled.value).toBe(false);
      } finally {
        delete rules.value[ruleKey(favorite)];
        fetchSpy.mockRestore();
      }
    });

    it("should return early when app is hidden and notifications are disabled", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      mockVisibility.value = "hidden";
      mockNotificationsEnabled.value = false;
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      // Act
      await sut.checkAll();

      // Assert
      expect(fetchSpy).not.toHaveBeenCalled();

      fetchSpy.mockRestore();
    });
  });

  describe("Fetching Behavior", () => {
    it("should call twitch and kick APIs and update statuses", async () => {
      // Arrange
      mockFavorites.value = [
        { channel: "gaules", platform: "twitch" },
        { channel: "alanzoka", platform: "kick" },
      ];

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        const urlStr = url.toString();
        if (urlStr.includes("twitch.tv")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                c0: {
                  profileImageURL: "https://img.twitch/gaules.jpg",
                  stream: {
                    title: "Tribo",
                    viewersCount: 30000,
                    game: { displayName: "CS2" },
                  },
                },
              },
            }),
          } as Response;
        }
        if (urlStr.includes("kick.com")) {
          return {
            ok: true,
            json: async () => ({
              livestream: {
                session_title: "Jogando",
                viewer_count: 5000,
                categories: [{ name: "GTA V" }],
                thumbnail: { url: "https://img.kick/thumb.jpg" },
              },
              user: { profile_pic: "https://img.kick/alanzoka.jpg" },
            }),
          } as Response;
        }
        return { ok: false } as Response;
      });

      // Act
      await sut.checkAll();

      // Assert
      expect(sut.getStatus("gaules", "twitch")).toEqual({
        isLive: true,
        viewerCount: 30000,
        title: "Tribo",
        category: "CS2",
        avatarUrl: "https://img.twitch/gaules.jpg",
        thumbnailUrl: "https://static-cdn.jtvnw.net/previews-ttv/live_user_gaules-320x180.jpg",
      });

      expect(sut.getStatus("alanzoka", "kick")).toEqual({
        isLive: true,
        viewerCount: 5000,
        title: "Jogando",
        category: "GTA V",
        avatarUrl: "https://img.kick/alanzoka.jpg",
        thumbnailUrl: "https://img.kick/thumb.jpg",
      });

      fetchSpy.mockRestore();
    });

    it("should fall back to Kick web thumbnail URL when v2 livestream thumbnail is null", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "jaycartwrightusa", platform: "kick" }];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          id: 76096252,
          livestream: {
            channel_id: 76096252,
            viewer_count: 1200,
            session_title: "Live now",
            categories: [{ name: "Just Chatting" }],
            thumbnail: null,
          },
          user: { profile_pic: "https://img.kick/jay.jpg" },
        }),
      } as Response);

      // Act
      await sut.checkAll();

      // Assert
      expect(sut.getStatus("jaycartwrightusa", "kick")?.thumbnailUrl).toBe(
        "https://web.kick.com/api/v1/channels/76096252/thumbnail.jpeg?height=360"
      );

      fetchSpy.mockRestore();
    });

    it("should handle Kick 404 response as offline channel", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "offline_user", platform: "kick" }];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 404,
      } as Response);

      // Act
      await sut.checkAll();

      // Assert
      expect(sut.getStatus("offline_user", "kick")).toEqual({ isLive: false });

      fetchSpy.mockRestore();
    });

    it("should gracefully handle API failures", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("Network connection error"));

      // Act
      const checkPromise = sut.checkAll();
      await vi.advanceTimersByTimeAsync(600);
      await checkPromise;

      // Assert
      expect(sut.isChecking.value).toBe(false);
      expect(sut.getStatus("gaules", "twitch")).toBeNull();

      fetchSpy.mockRestore();
    });

    it("should not update statuses when both APIs fail (notification bug fix)", async () => {
      // Arrange
      mockFavorites.value = [
        { channel: "gaules", platform: "twitch" },
        { channel: "alanzoka", platform: "kick" },
      ];
      sut.statuses.value = {
        "twitch:gaules": { isLive: true, viewerCount: 1000 },
        "kick:alanzoka": { isLive: true, viewerCount: 500 },
      };

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 500,
      } as Response);

      // Act
      const checkPromise = sut.checkAll();
      await vi.advanceTimersByTimeAsync(1000);
      await checkPromise;

      // Assert
      expect(sut.statuses.value["twitch:gaules"]?.isLive).toBe(true);
      expect(sut.statuses.value["kick:alanzoka"]?.isLive).toBe(true);

      fetchSpy.mockRestore();
    });

    it("should not fire spurious notifications when Twitch returns empty data.data (flaky network)", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      sut.statuses.value = {
        "twitch:gaules": { isLive: true, viewerCount: 1000 },
      };

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ data: {} }),
      } as Response);

      // Act
      await sut.checkAll();

      // Assert
      expect(sut.statuses.value["twitch:gaules"]?.isLive).toBe(true);

      fetchSpy.mockRestore();
    });

    it("should detect channel swaps even with the same channel count (EC-1/EC-10 watcher fix)", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "streamer1", platform: "twitch" }];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ data: { c0: { stream: { viewersCount: 100 } } } }),
      } as Response);

      await sut.checkAll();
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Act: Swap channel (same count: 1 -> 1)
      mockFavorites.value = [{ channel: "streamer2", platform: "twitch" }];
      await vi.advanceTimersByTimeAsync(1100);

      // Assert
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      fetchSpy.mockRestore();
    });

    it("should escape channel names in GQL queries (EC-13 regression)", async () => {
      // Arrange
      mockFavorites.value = [{ channel: 'test"channel', platform: "twitch" }];
      let requestedBody = "";

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, opts) => {
        requestedBody = opts?.body as string;
        return {
          ok: true,
          json: async () => ({ data: { c0: { stream: null } } }),
        } as Response;
      });

      // Act
      await sut.checkAll();

      // Assert
      const parsed = JSON.parse(requestedBody);
      expect(parsed.query).toContain('user(login: "test\\"channel")');

      fetchSpy.mockRestore();
    });
  });

  describe("Desktop Notifications", () => {
    beforeEach(() => {
      mockNotificationsEnabled.value = true;
      mockIsTauri.mockReturnValue(true);
    });

    it("should trigger a single welcome toast on first check when 1 favorite is live", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({
          data: {
            c0: {
              profileImageURL: "https://avatar.png",
              stream: { title: "CS2", viewersCount: 1000, game: { displayName: "CS2" } },
            },
          },
        }),
      } as Response);

      // Act
      await sut.checkAll();

      // Assert
      expect(toast.info).toHaveBeenCalledTimes(1);
      const [title, options] = vi.mocked(toast.info).mock.calls[0]!;
      expect(title).toBe("notifications.welcome");
      expect((options as any)?.description).toContain("gaules");

      // Verify watch action button
      (options as any)?.action?.onClick();
      expect(mockAddStream).toHaveBeenCalledWith("gaules", "twitch");

      fetchSpy.mockRestore();
    });

    it("should trigger a welcome toast for 2 to 12 live favorites", async () => {
      // Arrange
      mockFavorites.value = [
        { channel: "streamer1", platform: "twitch" },
        { channel: "streamer2", platform: "twitch" },
      ];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({
          data: {
            c0: { stream: { title: "S1", viewersCount: 1000 } },
            c1: { stream: { title: "S2", viewersCount: 2000 } },
          },
        }),
      } as Response);

      // Act
      await sut.checkAll();

      // Assert
      expect(toast.info).toHaveBeenCalledTimes(1);
      const [, options] = vi.mocked(toast.info).mock.calls[0]!;
      expect((options as any)?.description).toContain("notifications.welcomeBody");

      fetchSpy.mockRestore();
    });

    it("should trigger a welcome toast with overflow count when more than 12 favorites are live", async () => {
      // Arrange
      const favoritesList = Array.from({ length: 15 }, (_, i) => ({
        channel: `streamer_${i}`,
        platform: "twitch",
      }));
      mockFavorites.value = favoritesList;

      const dataObj: any = {};
      favoritesList.forEach((_, i) => {
        dataObj[`c${i}`] = { stream: { title: `Stream ${i}`, viewersCount: 100 + i } };
      });

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ data: dataObj }),
      } as Response);

      // Act
      await sut.checkAll();

      // Assert
      expect(toast.info).toHaveBeenCalledTimes(1);
      const [, options] = vi.mocked(toast.info).mock.calls[0]!;
      expect((options as any)?.description).toContain("notifications.welcomeBodyMore");

      fetchSpy.mockRestore();
    });

    it("should send desktop notification when an offline favorite transitions to online", async () => {
      // Arrange: First check (streamer is offline)
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            c0: { profileImageURL: "https://avatar.png", stream: null },
          },
        }),
      } as Response);

      await sut.checkAll();
      expect(toast.info).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();

      // Second check: streamer goes live with title & category
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            c0: {
              profileImageURL: "https://avatar.png",
              stream: {
                title: "Major Finals",
                viewersCount: 50000,
                game: { displayName: "CS2" },
              },
            },
          },
        }),
      } as Response);

      // Act
      await sut.checkAll();

      // Assert
      expect(invoke).toHaveBeenCalledWith(
        "send_notification",
        expect.objectContaining({
          title: expect.stringContaining("gaules"),
          body: expect.stringContaining("Major Finals"),
          channel: "gaules",
          platform: "twitch",
          avatarUrl: "https://avatar.png",
        })
      );

      fetchSpy.mockRestore();
    });

    it("should send desktop notification with title-only or fallback body when category or title are missing", async () => {
      // Arrange: First check (offline)
      mockFavorites.value = [{ channel: "alanzoka", platform: "kick" }];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => ({ livestream: null }),
      } as Response);

      await sut.checkAll();

      // Second check: live with title only (no category)
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          livestream: {
            session_title: "Just Playing",
            viewer_count: 5000,
            categories: [],
          },
        }),
      } as Response);

      // Act
      await sut.checkAll();

      // Assert
      expect(invoke).toHaveBeenCalledWith(
        "send_notification",
        expect.objectContaining({
          body: expect.stringContaining("notifications.liveBodyTitleOnly"),
        })
      );

      fetchSpy.mockRestore();
    });

    it("should send desktop notification with fallback body when both title and category are missing", async () => {
      // Arrange: First check (offline)
      mockFavorites.value = [{ channel: "coringa", platform: "kick" }];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => ({ livestream: null }),
      } as Response);

      await sut.checkAll();

      // Second check: live with empty title and empty categories
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          livestream: {
            session_title: "",
            viewer_count: 1000,
            categories: [],
          },
        }),
      } as Response);

      // Act
      await sut.checkAll();

      // Assert
      expect(invoke).toHaveBeenCalledWith(
        "send_notification",
        expect.objectContaining({
          body: expect.stringContaining("notifications.liveBodyFallback"),
        })
      );

      fetchSpy.mockRestore();
    });

    it("should ignore custom or youtube favorites for desktop notifications", async () => {
      // Arrange
      mockFavorites.value = [
        { channel: "custom_ch", platform: "custom" },
        { channel: "yt_video_id", platform: "youtube" },
      ];
      const fetchSpy = vi.spyOn(globalThis, "fetch");

      // Act
      await sut.checkAll();

      // Assert
      expect(toast.info).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalledWith("send_notification", expect.anything());

      fetchSpy.mockRestore();
    });

    it("should query youtube_check_channels_status and update statuses", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "@casimiro", platform: "youtube" }];
      vi.mocked(invoke).mockResolvedValueOnce([
        {
          channel: "@casimiro",
          observationId: 1,
          isLive: true,
          videoId: "dQw4w9WgXcQ",
          viewerCount: 15000,
          title: "Transmissao ao vivo",
          avatarUrl: "http://avatar.com/caze",
        },
      ]);

      // Act
      await sut.checkAll();

      // Assert
      expect(invoke).toHaveBeenCalledWith("youtube_check_channels_status", {
        channels: ["@casimiro"],
      });
      const status = sut.getStatus("@casimiro", "youtube");
      expect(status).toEqual({
        isLive: true,
        videoId: "dQw4w9WgXcQ",
        viewerCount: 15000,
        title: "Transmissao ao vivo",
        avatarUrl: "http://avatar.com/caze",
        thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      });
    });
  });

  describe("Watchers & Visibility", () => {
    it("should trigger checkAll when document visibility changes to visible", async () => {
      // Arrange
      mockVisibility.value = "hidden";
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      await vi.advanceTimersByTimeAsync(1100);

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ data: { c0: { stream: null } } }),
      } as Response);

      // Act
      mockVisibility.value = "visible";
      await vi.advanceTimersByTimeAsync(50);

      // Assert
      expect(fetchSpy).toHaveBeenCalled();

      fetchSpy.mockRestore();
    });

    it("should trigger checkAll via debounce watcher when already polling", async () => {
      // Arrange
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ data: { c0: { stream: null }, c1: { stream: null } } }),
      } as Response);

      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      await vi.advanceTimersByTimeAsync(1100);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Act: Add another channel while polling is active (intervalId is not null)
      mockFavorites.value = [
        { channel: "gaules", platform: "twitch" },
        { channel: "shroud", platform: "twitch" },
      ];
      await vi.advanceTimersByTimeAsync(1100);

      // Assert: checkAll is called again via the debounce watcher
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      fetchSpy.mockRestore();
    });

    it("should auto-stop polling when all channels are removed", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ data: { c0: { stream: null } } }),
      } as Response);

      sut.startPolling();
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Act: Remove all channels
      mockFavorites.value = [];
      await vi.advanceTimersByTimeAsync(1100);

      // Advance time to verify interval stopped
      await vi.advanceTimersByTimeAsync(60000);

      // Assert: No new fetch calls were made
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      fetchSpy.mockRestore();
    });

    it("should re-fetch suggestions when visibility becomes visible and stale threshold is met", async () => {
      // Arrange
      mockVisibility.value = "hidden";
      mockStreams.value = [];
      await vi.advanceTimersByTimeAsync(50);

      const baseTime = 1000000;
      vi.setSystemTime(baseTime);
      sut.lastSuggestionsFetch.value = baseTime - 350000;

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({
          data: { user: null, users: [], streams: { edges: [] } },
        }),
      } as Response);

      // Act
      mockVisibility.value = "visible";
      await vi.advanceTimersByTimeAsync(50);

      // Assert
      expect(sut.lastSuggestionsFetch.value).toBe(baseTime);

      fetchSpy.mockRestore();
    });

    it("should not re-fetch suggestions when visibility becomes visible if not yet stale", async () => {
      // Arrange
      mockVisibility.value = "hidden";
      mockStreams.value = [];
      await vi.advanceTimersByTimeAsync(50);

      const baseTime = 1000000;
      vi.setSystemTime(baseTime);
      sut.lastSuggestionsFetch.value = baseTime - 10000;

      const fetchSpy = vi.spyOn(globalThis, "fetch");

      // Act
      mockVisibility.value = "visible";
      await vi.advanceTimersByTimeAsync(50);

      // Assert
      expect(sut.lastSuggestionsFetch.value).toBe(baseTime - 10000);

      fetchSpy.mockRestore();
    });
  });

  describe("refreshSuggestions", () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      fetchSpy = vi.spyOn(globalThis, "fetch");
    });

    afterEach(() => {
      fetchSpy.mockRestore();
    });

    it("should update lastSuggestionsFetch timestamp when refreshSuggestions is executed", async () => {
      // Arrange
      expect(sut.lastSuggestionsFetch.value).toBe(0);
      const before = Date.now();
      fetchSpy.mockResolvedValue({
        ok: true,
        json: async () => ({
          data: {
            user: null,
            users: [],
            streams: { edges: [] },
          },
        }),
      } as Response);

      // Act
      await sut.refreshSuggestions();

      // Assert
      expect(sut.lastSuggestionsFetch.value).toBeGreaterThanOrEqual(before);
    });

    it("should early return if already loading suggestions", async () => {
      // Arrange
      sut.isLoadingSuggestions.value = true;

      // Act
      await sut.refreshSuggestions();

      // Assert
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("should fetch suggestions from both platforms and interleave them, including phase 2", async () => {
      // Arrange
      let twitchCallCount = 0;
      fetchSpy.mockImplementation(async (url: string | Request | URL) => {
        const urlStr = url.toString();
        if (urlStr.includes("twitch.tv")) {
          twitchCallCount++;
          // First call returns 30 items with nextCursor to trigger Phase 2. Second call returns 1 item.
          const edgeCount = twitchCallCount === 1 ? 30 : 1;
          return {
            ok: true,
            json: async () => ({
              data: {
                streams: {
                  edges: Array.from({ length: edgeCount }).map((_, i) => ({
                    cursor: `cursor_${i}`,
                    node: {
                      broadcaster: {
                        login: `streamer_${twitchCallCount}_${i}`,
                        broadcastSettings: { language: "PT" },
                      },
                      title: "Valo",
                      viewersCount: 10000 - i,
                      game: { displayName: "Valorant" },
                    },
                  })),
                },
              },
            }),
          } as Response;
        }
        if (urlStr.includes("web.kick.com/api/v1/livestreams")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                livestreams: [
                  {
                    title: "Reacts",
                    viewer_count: 15000,
                    language: "pt",
                    channel: { slug: "xqc", username: "xQc" },
                    category: { id: 15, name: "Just Chatting", slug: "just-chatting" },
                  },
                ],
                pagination: { next_cursor: null },
              },
            }),
          } as Response;
        }
        return { ok: false } as Response;
      });

      // Act
      await sut.refreshSuggestions();

      // Assert
      expect(sut.suggestedStreams.value.length).toBeGreaterThan(0);
      expect(sut.suggestedStreams.value[0]?.platform).toBe("twitch");
      expect(sut.suggestedStreams.value[1]?.platform).toBe("kick");
      expect(twitchCallCount).toBeGreaterThan(1);
    });

    it("should fetch suggestions from Twitch, Kick, and YouTube and interleave all three platforms", async () => {
      // Arrange
      const { invoke } = await import("@tauri-apps/api/core");
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === "youtube_get_suggested_streams") {
          return [
            {
              channel: "caze_yt_live",
              displayName: "CazéTV",
              platform: "youtube",
              title: "Copa do Mundo",
              category: "Live",
              viewerCount: 500000,
            },
          ];
        }
        return true;
      });

      fetchSpy.mockImplementation(async (url: string | Request | URL) => {
        const urlStr = url.toString();
        if (urlStr.includes("twitch.tv")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                streams: {
                  edges: [
                    {
                      cursor: "c1",
                      node: {
                        broadcaster: { login: "gaules", broadcastSettings: { language: "PT" } },
                        title: "Tribo",
                        viewersCount: 20000,
                        game: { displayName: "CS2" },
                      },
                    },
                  ],
                },
              },
            }),
          } as Response;
        }
        if (urlStr.includes("web.kick.com/api/v1/livestreams")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                livestreams: [
                  {
                    title: "RP",
                    viewer_count: 15000,
                    language: "pt",
                    channel: { slug: "coringa", username: "Coringa" },
                    category: { id: 1, name: "Grand Theft Auto V (GTA)", slug: "gta-v" },
                  },
                ],
                pagination: { next_cursor: null },
              },
            }),
          } as Response;
        }
        return { ok: false } as Response;
      });

      // Act
      await sut.refreshSuggestions();

      // Assert
      expect(sut.suggestedStreams.value.length).toBe(3);
      expect(sut.suggestedStreams.value[0]?.platform).toBe("twitch");
      expect(sut.suggestedStreams.value[0]?.channel).toBe("gaules");
      expect(sut.suggestedStreams.value[1]?.platform).toBe("kick");
      expect(sut.suggestedStreams.value[1]?.channel).toBe("coringa");
      expect(sut.suggestedStreams.value[1]?.category).toBe("Grand Theft Auto V");
      expect(sut.suggestedStreams.value[2]?.platform).toBe("youtube");
      expect(sut.suggestedStreams.value[2]?.channel).toBe("caze_yt_live");
      expect(sut.suggestedStreams.value[2]?.displayName).toBe("CazéTV");
    });
  });

  describe("fetchStreamsForCategory", () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      fetchSpy = vi.spyOn(globalThis, "fetch");
    });

    afterEach(() => {
      fetchSpy.mockRestore();
    });

    it("should fetch from both platforms and interleave results for a category", async () => {
      // Arrange
      fetchSpy.mockImplementation(async (url: string | Request | URL, options?: RequestInit) => {
        const urlStr = url.toString();
        if (urlStr.includes("twitch.tv/gql")) {
          const bodyStr = typeof options?.body === "string" ? options.body : "";
          if (bodyStr.includes("searchCategories")) {
            return {
              ok: true,
              json: async () => ({
                data: {
                  searchCategories: { edges: [{ node: { slug: "valorant" } }] },
                },
              }),
            } as Response;
          } else {
            return {
              ok: true,
              json: async () => ({
                data: {
                  game: {
                    streams: {
                      edges: [
                        {
                          node: {
                            broadcaster: { login: "shroud", broadcastSettings: { language: "PT" } },
                            title: "Valo",
                            viewersCount: 10000,
                            game: { displayName: "Valorant" },
                          },
                        },
                      ],
                    },
                  },
                },
              }),
            } as Response;
          }
        }
        if (urlStr.includes("/api/v1/subcategories/valorant")) {
          return {
            ok: true,
            json: async () => ({ id: 99, name: "Valorant", slug: "valorant" }),
          } as Response;
        }
        if (urlStr.includes("web.kick.com/api/v1/livestreams")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                livestreams: [
                  {
                    title: "Reacts",
                    viewer_count: 15000,
                    language: "pt",
                    channel: { slug: "xqc", username: "xQc" },
                    category: { id: 99, name: "Valorant", slug: "valorant" },
                  },
                ],
                pagination: { next_cursor: null },
              },
            }),
          } as Response;
        }
        return { ok: false } as Response;
      });

      // Act
      const results = await sut.fetchStreamsForCategory("Valorant");

      // Assert
      expect(results.length).toBeGreaterThan(0);
      expect(results[0]?.platform).toBe("twitch");
      expect(results[0]?.channel).toBe("shroud");
      expect(results[1]?.platform).toBe("kick");
      expect(results[1]?.channel).toBe("xqc");
    });

    it("should fallback to derived slug when searchCategories returns no match", async () => {
      // Arrange
      let queryBody = "";
      fetchSpy.mockImplementation(async (url: string | Request | URL, options?: RequestInit) => {
        const urlStr = url.toString();
        if (urlStr.includes("twitch.tv/gql")) {
          const body = typeof options?.body === "string" ? options.body : "";
          if (body.includes("searchCategories")) {
            return {
              ok: true,
              json: async () => ({
                data: { searchCategories: { edges: [] } },
              }),
            } as Response;
          }
          queryBody = body;
          return {
            ok: true,
            json: async () => ({
              data: {
                game: {
                  streams: {
                    edges: [
                      {
                        node: {
                          broadcaster: { login: "gamer", broadcastSettings: { language: "PT" } },
                          title: "Playing",
                          viewersCount: 500,
                          game: { displayName: "Just Chatting" },
                        },
                      },
                    ],
                  },
                },
              },
            }),
          } as Response;
        }
        return { ok: true, json: async () => ({ data: [] }) } as Response;
      });

      // Act
      const results = await sut.fetchStreamsForCategory("Just Chatting");

      // Assert
      expect(results.length).toBe(1);
      expect(results[0]?.channel).toBe("gamer");
      const parsed = JSON.parse(queryBody);
      expect(parsed.query).toContain('game(slug: "just-chatting")');
    });

    it("should fallback to global category query if language-filtered returns 0 streams", async () => {
      // Arrange
      let callCount = 0;
      fetchSpy.mockImplementation(async (url: string | Request | URL, options?: RequestInit) => {
        const urlStr = url.toString();
        if (urlStr.includes("twitch.tv/gql")) {
          const body = typeof options?.body === "string" ? options.body : "";
          if (body.includes("searchCategories")) {
            return {
              ok: true,
              json: async () => ({
                data: { searchCategories: { edges: [{ node: { slug: "rare-game" } }] } },
              }),
            } as Response;
          }

          callCount++;
          // First call (with language) returns 0 streams, second call (global) returns 1
          if (callCount === 1) {
            return {
              ok: true,
              json: async () => ({ data: { game: { streams: { edges: [] } } } }),
            } as Response;
          }

          return {
            ok: true,
            json: async () => ({
              data: {
                game: {
                  streams: {
                    edges: [
                      {
                        node: {
                          broadcaster: {
                            login: "foreign_streamer",
                            broadcastSettings: { language: "EN" },
                          },
                          title: "Rare Game Play",
                          viewersCount: 200,
                          game: { displayName: "Rare Game" },
                        },
                      },
                    ],
                  },
                },
              },
            }),
          } as Response;
        }
        return { ok: true, json: async () => ({ data: [] }) } as Response;
      });

      // Act
      const results = await sut.fetchStreamsForCategory("Rare Game");

      // Assert
      expect(results.length).toBe(1);
      expect(results[0]?.channel).toBe("foreign_streamer");
      expect(callCount).toBe(2);
    });

    it("should gracefully return empty list or partial results when category API rejects", async () => {
      // Arrange: Twitch rejects, Kick returns 1 stream
      fetchSpy.mockImplementation(async (url: string | Request | URL) => {
        const urlStr = url.toString();
        if (urlStr.includes("twitch.tv/gql")) {
          throw new Error("Twitch category failure");
        }
        if (urlStr.includes("/api/v1/subcategories/valorant")) {
          return {
            ok: true,
            json: async () => ({ id: 99, name: "Valorant", slug: "valorant" }),
          } as Response;
        }
        if (urlStr.includes("web.kick.com/api/v1/livestreams")) {
          return {
            ok: true,
            json: async () => ({
              data: {
                livestreams: [
                  {
                    title: "Playing",
                    viewer_count: 1000,
                    language: "pt",
                    channel: { slug: "kick_streamer", username: "KickStreamer" },
                    category: { id: 99, name: "Valorant", slug: "valorant" },
                  },
                ],
                pagination: { next_cursor: null },
              },
            }),
          } as Response;
        }
        return { ok: false } as Response;
      });

      // Act
      const results = await sut.fetchStreamsForCategory("Valorant");

      // Assert
      expect(results.length).toBe(1);
      expect(results[0]?.platform).toBe("kick");
      expect(results[0]?.channel).toBe("kick_streamer");
    });
  });

  describe("Notification correctness (isFirstCheck)", () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      mockIsTauri.mockReturnValue(true);
      mockNotificationsEnabled.value = true;
      fetchSpy = vi.spyOn(globalThis, "fetch");
    });

    afterEach(() => {
      fetchSpy.mockRestore();
    });

    it("should not re-fire notifications for already-live favorites on subsequent checks (EC-isFirstCheck regression)", async () => {
      // Arrange — gaules is a favorite and is live
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      mockRecents.value = [{ channel: "gaules", platform: "twitch" }];

      fetchSpy.mockResolvedValue({
        ok: true,
        json: async () => ({
          data: {
            c0: {
              stream: { title: "FURIA vs NaVi", viewersCount: 50000, game: { displayName: "CS2" } },
              profileImageURL: null,
            },
          },
        }),
      } as any);

      // Act — first check sets hasCompletedFirstCheck = true
      const p1 = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p1;

      // toast.info fires once for the welcome notification
      expect(vi.mocked(toast.info)).toHaveBeenCalledTimes(1);
      vi.mocked(toast.info).mockClear();

      // Act — second check (simulates foreground wake-up or next interval tick)
      const p2 = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p2;

      // Assert — no new notification: gaules was already live, isFirstCheck is now false
      expect(vi.mocked(toast.info)).not.toHaveBeenCalled();
      expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
        "send_notification",
        expect.objectContaining({ channel: "gaules" })
      );
    });

    it("should not re-fire notifications after a foreground wake-up check (visibility watcher)", async () => {
      // Arrange — complete a first check so hasCompletedFirstCheck = true
      mockFavorites.value = [{ channel: "alanzoka", platform: "kick" }];
      mockRecents.value = [{ channel: "alanzoka", platform: "kick" }];

      fetchSpy.mockResolvedValue({
        ok: true,
        json: async () => ({
          livestream: {
            viewer_count: 20000,
            session_title: "ranked",
            categories: [{ name: "Valorant" }],
            thumbnail: null,
          },
          user: { profile_pic: null },
        }),
      } as any);

      const p1 = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p1;
      vi.mocked(toast.info).mockClear();
      vi.mocked(invoke as any).mockClear();

      // Act — simulate visibility change (user returns to app)
      mockVisibility.value = "hidden";
      mockVisibility.value = "visible";
      const p2 = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p2;

      // Assert — no spurious notifications fired
      expect(vi.mocked(toast.info)).not.toHaveBeenCalled();
      expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
        "send_notification",
        expect.objectContaining({ channel: "alanzoka" })
      );
    });

    it("should not fire spurious notifications when API returns stream:null for a single cycle (flaky read)", async () => {
      // Arrange — gaules is live
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      mockRecents.value = [{ channel: "gaules", platform: "twitch" }];

      const liveResponse = {
        ok: true,
        json: async () => ({
          data: {
            c0: {
              stream: { title: "CS2", viewersCount: 80000, game: { displayName: "CS2" } },
              profileImageURL: null,
            },
          },
        }),
      } as any;
      const offlineResponse = {
        ok: true,
        json: async () => ({
          data: { c0: { stream: null, profileImageURL: null } }, // API glitch: stream null
        }),
      } as any;

      // Cycle 1: live — first check, welcome toast fires
      fetchSpy.mockResolvedValueOnce(liveResponse);
      await sut.checkAll();
      vi.mocked(toast.info).mockClear();
      vi.mocked(invoke as any).mockClear();

      // Cycle 2: API glitch — stream:null (single bad read)
      fetchSpy.mockResolvedValueOnce(offlineResponse);
      await sut.checkAll();

      // Cycle 3: API recovers — gaules is live again
      fetchSpy.mockResolvedValueOnce(liveResponse);
      await sut.checkAll();

      // Assert — no "went live" notification: previousStatuses debounce prevented
      // the single bad read from resetting the "was live" flag
      expect(vi.mocked(toast.info)).not.toHaveBeenCalled();
      expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
        "send_notification",
        expect.objectContaining({ channel: "gaules" })
      );
    });

    it("should not fire spurious notifications when YouTube status check fails with network error", async () => {
      // Arrange — batzera1 is a YouTube favorite
      mockFavorites.value = [{ channel: "batzera1", platform: "youtube" }];
      mockRecents.value = [{ channel: "batzera1", platform: "youtube" }];
      mockIsTauri.mockReturnValue(true);
      mockNotificationsEnabled.value = true;

      const liveYouTubeStatus = [
        {
          channel: "batzera1",
          observationId: 3,
          isLive: true,
          videoId: "abc12345678",
          handle: "batzera1",
          displayName: "Batzera",
          viewerCount: 5000,
          title: "Ao vivo no YouTube",
        },
      ];

      // Cycle 1: Live on initial check — triggers welcome toast
      vi.mocked(invoke).mockResolvedValueOnce(liveYouTubeStatus);
      let p = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p;
      vi.mocked(toast.info).mockClear();
      vi.mocked(invoke as any).mockClear();

      // Cycle 2: Network timeout / error during background tasks (returns empty array from Rust)
      vi.mocked(invoke).mockResolvedValueOnce([]);
      p = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p;

      // Cycle 3: Network recovers — YouTube channel still live
      vi.mocked(invoke).mockResolvedValueOnce(liveYouTubeStatus);
      p = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p;

      // Assert — no spurious notification fired because network failure returned null and preserved previous status
      expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
        "send_notification",
        expect.objectContaining({ channel: "batzera1" })
      );
    });

    it("should not fire spurious notifications when YouTube channel flakes to isLive: false for a single cycle and recovers (hysteresis)", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "kaicenat", platform: "youtube" }];
      mockRecents.value = [{ channel: "kaicenat", platform: "youtube" }];
      mockIsTauri.mockReturnValue(true);
      mockNotificationsEnabled.value = true;

      const liveStatus = [
        {
          channel: "kaicenat",
          observationId: 3,
          isLive: true,
          videoId: "live_vid_123",
          handle: "@kaicenat",
          displayName: "Kai Cenat",
          viewerCount: 80000,
          title: "Mafiathon 2",
        },
      ];

      const flakyOfflineStatus = [
        {
          channel: "kaicenat",
          observationId: 4,
          isLive: false,
          videoId: null,
          handle: "@kaicenat",
          displayName: "Kai Cenat",
        },
      ];

      // Cycle 1: Channel is live on first check (welcome toast fires)
      vi.mocked(invoke).mockResolvedValueOnce(liveStatus);
      let p = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p;
      vi.mocked(toast.info).mockClear();
      vi.mocked(invoke as any).mockClear();

      // Cycle 2: Transient glitch returns isLive: false for 1 cycle
      vi.mocked(invoke).mockResolvedValueOnce(flakyOfflineStatus);
      p = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p;

      // Cycle 3: Scraper recovers and reports live again
      vi.mocked(invoke).mockResolvedValueOnce([{ ...liveStatus[0], observationId: 5 }]);
      p = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p;

      // Assert — hysteresis prevented spurious notification on recovery
      expect(vi.mocked(invoke)).not.toHaveBeenCalledWith(
        "send_notification",
        expect.objectContaining({ channel: "kaicenat" })
      );
    });

    it("should track YouTube channel consistently regardless of @ prefix in favorite channel", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "ufc", platform: "youtube" }];
      mockRecents.value = [{ channel: "@ufc", platform: "youtube" }];
      mockIsTauri.mockReturnValue(true);
      mockNotificationsEnabled.value = true;

      const liveStatusWithAt = [
        {
          channel: "@ufc",
          observationId: 3,
          isLive: true,
          videoId: "ufc_live_999",
          handle: "@ufc",
          displayName: "UFC",
          viewerCount: 50000,
          title: "UFC Live Event",
        },
      ];

      // Act — Cycle 1 check
      vi.mocked(invoke).mockResolvedValueOnce(liveStatusWithAt);
      const p1 = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p1;

      // Assert — both ufc and @ufc keys are recognized in statuses
      expect(sut.getStatus("ufc", "youtube")).not.toBeNull();
      expect(sut.getStatus("@ufc", "youtube")).not.toBeNull();
      expect(sut.getStatus("ufc", "youtube")?.isLive).toBe(true);
    });

    it("should never send desktop notifications for youtube favorites", async () => {
      // Arrange
      mockIsTauri.mockReturnValue(true);
      mockNotificationsEnabled.value = true;
      mockFavorites.value = [{ channel: "cazetv", platform: "youtube", displayName: "CazéTV" }];
      mockStreams.value = [];

      const initialOffline = [{ channel: "cazetv", observationId: 1, isLive: false }];
      const liveStatus = [
        {
          channel: "cazetv",
          observationId: 3,
          isLive: true,
          videoId: "live_50k_stream",
          displayName: "CazéTV",
          handle: "@cazetv",
          viewerCount: 50000,
          title: "Big Match Live",
        },
      ];

      // Act — Cycle 1 (offline initial check)
      vi.mocked(invoke).mockResolvedValueOnce(initialOffline);
      const p1 = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p1;

      // Act — Cycle 2 (turns live)
      vi.mocked(invoke).mockClear();
      vi.mocked(invoke).mockResolvedValueOnce(liveStatus);
      const p2 = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p2;

      // Assert — send_notification should NOT be called for YouTube favorites
      const notificationCalls = vi
        .mocked(invoke)
        .mock.calls.filter((call) => call[0] === "send_notification");
      expect(notificationCalls.length).toBe(0);

      // Assert — but live status is still updated in statuses map for UI
      expect(sut.getStatus("cazetv", "youtube")?.isLive).toBe(true);
    });

    it("should still send desktop notifications for twitch and kick favorites", async () => {
      // Arrange
      mockIsTauri.mockReturnValue(true);
      mockNotificationsEnabled.value = true;
      mockFavorites.value = [{ channel: "gaules", platform: "twitch" }];
      mockStreams.value = [];

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({
          data: {
            c0: {
              stream: null,
            },
          },
        }),
      } as Response);

      // Act — Cycle 1 (initial check completed offline)
      const p1 = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p1;

      // Act — Cycle 2 (twitch channel goes live)
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            c0: {
              profileImageURL: "https://avatar.png",
              stream: {
                title: "Major CS2",
                viewersCount: 30000,
                game: { displayName: "CS2" },
              },
            },
          },
        }),
      } as Response);
      vi.mocked(invoke).mockClear();

      const p2 = sut.checkAll();
      await vi.advanceTimersByTimeAsync(500);
      await p2;

      // Assert — send_notification is called for twitch
      const notificationCalls = vi
        .mocked(invoke)
        .mock.calls.filter((call) => call[0] === "send_notification");
      expect(notificationCalls.length).toBe(1);

      fetchSpy.mockRestore();
    });

    it("confirms YouTube offline after ten distinct observations and retires the previous video", async () => {
      // Arrange
      const videoId = "OldStream01";
      mockFavorites.value = [{ channel: "@cazetv", platform: "youtube" }];
      mockRecents.value = [{ channel: videoId, platform: "youtube" }];
      const live = {
        channel: "@cazetv",
        handle: "@CazeTV",
        displayName: "CazéTV",
        isLive: true,
        videoId,
        viewerCount: 50000,
      };
      const offline = { channel: "@cazetv", isLive: false };
      const poll = async (results: unknown[]) => {
        vi.mocked(invoke).mockResolvedValueOnce(results);
        await sut.checkAll();
      };
      await poll([{ ...live, observationId: 1 }]);

      // Act
      for (let id = 2; id <= 10; id++) await poll([{ ...offline, observationId: id }]);
      await poll([]);
      await poll([{ ...offline, observationId: 10 }]);
      await poll([{ ...live, observationId: 1 }]);

      // Assert
      expect(sut.getStatus("cazetv", "youtube")).toMatchObject({
        isLive: true,
        viewerCount: 50000,
      });
      await poll([{ ...offline, observationId: 11 }]);
      for (const alias of ["cazetv", "@CazeTV", "CazéTV", videoId]) {
        expect(sut.getStatus(alias, "youtube")?.isLive).toBe(false);
        expect(sut.getStatus(alias, "youtube")?.viewerCount).toBeUndefined();
      }
      vi.mocked(invoke).mockResolvedValueOnce([{ ...live, channel: videoId, observationId: 1 }]);
      await sut.refreshYouTubeChannels([videoId]);
      expect(invoke).toHaveBeenLastCalledWith("youtube_check_channels_status", {
        channels: [videoId],
      });
      expect(sut.getStatus(videoId, "youtube")?.isLive).toBe(false);
    });

    it("checks an omitted broadcast directly and retires it without hiding its live sibling", async () => {
      // Arrange
      const channel = "@sports";
      const a = { videoId: "SportsLiveA", title: "Match A", viewerCount: 100 };
      const b = { videoId: "SportsLiveB", title: "Match B", viewerCount: 200 };
      mockFavorites.value = [{ channel, platform: "youtube" }];
      let cycle = 0;
      let videoObservationId = 0;
      vi.mocked(invoke).mockImplementation(async (cmd, args) => {
        if (cmd !== "youtube_check_channels_status") return [];
        const query = (args as { channels: string[] }).channels[0];
        if (query === b.videoId) {
          if (cycle === 2) return [];
          return [{ channel: b.videoId, observationId: videoObservationId, isLive: false }];
        }
        const stream = { ...a, viewerCount: 100 + cycle };
        return [
          {
            channel,
            observationId: 1 + cycle * 2,
            isLive: true,
            discoveryComplete: cycle === 0,
            videoId: a.videoId,
            liveStreams: cycle === 0 ? [stream, b] : [stream],
          },
        ];
      });

      // Act
      await sut.checkAll();
      for (cycle = 1; cycle <= 11; cycle++) {
        if (cycle > 3 || cycle === 1) videoObservationId = 2 + cycle * 2;
        await sut.checkAll();
      }
      const before = sut.getStatus(channel, "youtube");
      videoObservationId = 2 + cycle * 2;
      await sut.checkAll();

      // Assert
      expect(invoke).toHaveBeenCalledWith("youtube_check_channels_status", {
        channels: [b.videoId],
      });
      expect(before?.liveStreams?.map((stream) => stream.viewerCount)).toEqual([111, 200]);
      expect(sut.getStatus(channel, "youtube")?.liveStreams).toMatchObject([
        { videoId: a.videoId, viewerCount: 112 },
      ]);
      expect(sut.getStatus(b.videoId, "youtube")?.isLive).toBe(false);
      vi.mocked(invoke).mockClear();
      cycle++;
      await sut.checkAll();
      expect(invoke).toHaveBeenCalledTimes(1);
    });

    it("resets pending offline readings when one of two broadcasts is still live", async () => {
      // Arrange
      const channel = "@sports";
      const a = { videoId: "SportsLiveA", title: "Match A", viewerCount: 100 };
      const b = { videoId: "SportsLiveB", title: "Match B", viewerCount: 200 };
      const poll = async (observationId: number, fields: object) => {
        vi.mocked(invoke).mockResolvedValueOnce([{ channel, observationId, ...fields }]);
        await sut.refreshYouTubeChannels([channel]);
      };
      await poll(1, { isLive: true, liveStreams: [a, b] });
      for (let id = 2; id <= 10; id++) await poll(id, { isLive: false });

      // Act
      await poll(11, {
        isLive: true,
        videoId: b.videoId,
        liveStreams: [{ ...b, viewerCount: 300 }],
      });
      for (let id = 12; id <= 20; id++) await poll(id, { isLive: false });

      // Assert
      expect(sut.getStatus(a.videoId, "youtube")?.isLive).toBe(false);
      expect(sut.getStatus(b.videoId, "youtube")?.viewerCount).toBe(300);
      expect(sut.getStatus(channel, "youtube")?.liveStreams).toHaveLength(1);
      await poll(21, { isLive: false });
      expect(sut.getStatus(channel, "youtube")?.isLive).toBe(false);
    });

    it("should correctly populate avatarUrl, thumbnailUrl, and real-time viewerCount for YouTube channels", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "ufc", platform: "youtube" }];
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        if (cmd === "youtube_check_channels_status") {
          return [
            {
              channel: "ufc",
              observationId: 1,
              isLive: true,
              videoId: "ufc_live_123",
              title: "UFC Live 24/7",
              viewerCount: 3200,
              avatarUrl: "https://yt3.ggpht.com/ufc_avatar=s176-c-k-c0x00ffffff-no-rj",
            },
          ];
        }
        return [];
      });

      // Act
      await vi.advanceTimersByTimeAsync(1500);

      // Assert
      const status = sut.getStatus("ufc", "youtube");
      expect(status?.isLive).toBe(true);
      expect(status?.viewerCount).toBe(3200);
      expect(status?.avatarUrl).toBe("https://yt3.ggpht.com/ufc_avatar=s176-c-k-c0x00ffffff-no-rj");
      expect(status?.thumbnailUrl).toBe("https://i.ytimg.com/vi/ufc_live_123/hqdefault.jpg");
    });

    it("should deduplicate videoId from batch when parent channel is already present", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "CazeTV", platform: "youtube" }];
      mockRecents.value = [{ channel: "Zm5YJptWpa4", platform: "youtube" }];
      let checkedChannels: string[] = [];
      vi.mocked(invoke).mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "youtube_check_channels_status") {
          checkedChannels = args?.channels || [];
          return [
            {
              channel: "CazeTV",
              handle: "@CazeTV",
              observationId: 1,
              isLive: true,
              videoId: "TmwEk5lnQpo",
              liveStreams: [
                { videoId: "Zm5YJptWpa4", title: "Game 1", viewerCount: 50000 },
                { videoId: "TmwEk5lnQpo", title: "Game 2", viewerCount: 30000 },
              ],
            },
          ];
        }
        return [];
      });

      // Act
      await sut.checkAll();
      await sut.checkAll();

      // Assert
      expect(checkedChannels).toContain("CazeTV");
      expect(checkedChannels).not.toContain("Zm5YJptWpa4");
    });

    it("keeps polling a video-only favorite when the scraper cannot resolve its owner", async () => {
      // Arrange
      const channel = "OldStream01";
      mockFavorites.value = [{ channel, platform: "youtube" }];
      vi.mocked(invoke).mockResolvedValueOnce([
        { channel, observationId: 1, isLive: true, videoId: channel, handle: "@" + channel },
      ]);
      await sut.checkAll();
      vi.mocked(invoke).mockClear();
      vi.mocked(invoke).mockResolvedValueOnce([{ channel, observationId: 2, isLive: false }]);

      // Act
      await sut.checkAll();

      // Assert
      expect(invoke).toHaveBeenCalledWith("youtube_check_channels_status", { channels: [channel] });
      expect(sut.getStatus(channel, "youtube")?.isLive).toBe(true);
    });

    it("should skip polling offline non-favorite videoId from recents on subsequent checks", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "CazeTV", platform: "youtube" }];
      mockRecents.value = [{ channel: "dQw4w9WgXcQ", platform: "youtube" }];
      let checkedChannels: string[] = [];

      vi.mocked(invoke).mockImplementation(async (cmd: string, args: any) => {
        if (cmd === "youtube_check_channels_status") {
          checkedChannels = args?.channels || [];
          return [
            { channel: "CazeTV", observationId: 1, isLive: true, videoId: "live_vid_123" },
            { channel: "dQw4w9WgXcQ", observationId: 2, isLive: false },
          ];
        }
        return [];
      });

      // Act - First check checks both channels and discovers dQw4w9WgXcQ is offline
      await sut.checkAll();
      expect(checkedChannels).toContain("CazeTV");
      expect(checkedChannels).toContain("dQw4w9WgXcQ");

      // Reset tracked channels for second check
      checkedChannels = [];

      // Act - Second check should skip dQw4w9WgXcQ because it is already confirmed offline and not a favorite
      await sut.checkAll();

      // Assert
      expect(checkedChannels).toContain("CazeTV");
      expect(checkedChannels).not.toContain("dQw4w9WgXcQ");
    });

    it("should queue a follow-up check when checkAll is called while a previous check is in-flight (EC-2)", async () => {
      // Arrange
      mockFavorites.value = [{ channel: "first_chan", platform: "kick" }];
      let resolveFirst!: (value: Response) => void;
      let calls = 0;

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
        calls++;
        const urlStr = url.toString();
        if (urlStr.includes("first_chan") && calls === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          });
        }
        if (urlStr.includes("first_chan")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ id: 1, livestream: null }),
          } as Response);
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            id: 2,
            livestream: { channel_id: 2, viewer_count: 500, session_title: "Live" },
          }),
        } as Response);
      });

      // Act
      const firstRun = sut.checkAll();
      mockFavorites.value = [
        { channel: "first_chan", platform: "kick" },
        { channel: "second_chan", platform: "kick" },
      ];
      void sut.checkAll(); // queued while firstRun is still pending
      resolveFirst({
        ok: true,
        status: 200,
        json: async () => ({ id: 1, livestream: null }),
      } as Response);
      await firstRun;
      await vi.waitFor(() => {
        expect(sut.getStatus("second_chan", "kick")?.isLive).toBe(true);
      });

      // Assert
      expect(sut.getStatus("first_chan", "kick")?.isLive).toBe(false);
      expect(sut.getStatus("second_chan", "kick")?.isLive).toBe(true);
      fetchSpy.mockRestore();
    });

    it("should prune removed Twitch/Kick channels from statuses on next checkAll (EC-5)", async () => {
      // Arrange
      mockFavorites.value = [
        { channel: "keep_chan", platform: "kick" },
        { channel: "drop_chan", platform: "kick" },
      ];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ id: 10, livestream: { channel_id: 10, viewer_count: 100 } }),
      } as Response);

      // Act
      await sut.checkAll();
      expect(sut.getStatus("drop_chan", "kick")?.isLive).toBe(true);

      mockFavorites.value = [{ channel: "keep_chan", platform: "kick" }];
      await sut.checkAll();

      // Assert
      expect(sut.getStatus("keep_chan", "kick")?.isLive).toBe(true);
      expect(sut.getStatus("drop_chan", "kick")).toBeNull();
      fetchSpy.mockRestore();
    });
  });
});

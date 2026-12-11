import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  useYoutubeChat,
  __test_resetYoutubeChatState,
  flushPendingYoutubeMessages,
  type YouTubeChatMessage,
} from "../useYoutubeChat";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

vi.mock("../useNetworkStatus", () => ({
  useNetworkStatus: () => ({
    onReconnect: vi.fn(),
  }),
}));

describe("useYoutubeChat composable", () => {
  const listeners = new Map<string, (event: { payload: unknown }) => void>();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    listeners.clear();
    __test_resetYoutubeChatState();

    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      listeners.set(eventName, cb as (event: { payload: unknown }) => void);
      return () => {};
    });
    vi.mocked(invoke).mockResolvedValue(undefined);
  });

  afterEach(() => {
    __test_resetYoutubeChatState();
    vi.useRealTimers();
  });

  it("should preserve exact videoId case when joining and leaving a channel", async () => {
    // Arrange
    const chat = useYoutubeChat("dQw4w9WgXcQ");

    // Act
    await chat.joinChannel();

    // Assert
    expect(invoke).toHaveBeenCalledWith("youtube_set_channels", {
      channels: ["dQw4w9WgXcQ"],
    });

    // Act
    await chat.leaveChannel();

    // Assert
    expect(invoke).toHaveBeenLastCalledWith("youtube_set_channels", {
      channels: [],
    });
  });

  it("should batch incoming messages and deduplicate optimistic local messages", async () => {
    // Arrange
    const chat = useYoutubeChat("AbCdEf12345");
    await chat.joinChannel();

    chat.addLocalMessage({
      id: "local-yt-1",
      channel: "AbCdEf12345",
      username: "ilan",
      display_name: "ilan",
      message: "Salve chat!",
      timestamp_ms: 1000,
      badges: [],
      isPending: true,
      platform: "youtube",
    });

    const incoming: YouTubeChatMessage = {
      id: "yt-real-1",
      channel: "AbCdEf12345",
      username: "ilan",
      display_name: "ilan",
      message: "Salve chat!",
      timestamp_ms: 1005,
      badges: ["subscriber"],
      platform: "youtube",
    };

    // Act
    listeners.get("youtube-chat-message")?.({ payload: incoming });
    flushPendingYoutubeMessages();

    // Assert
    const msgs = chat.channelMessagesMap.value["AbCdEf12345"] || [];
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.id).toBe("yt-real-1");
    expect(msgs[0]?.isPending).toBeUndefined();
  });

  it("should rollback pending local message and return its text", async () => {
    // Arrange
    const chat = useYoutubeChat("XyZ98765432");
    await chat.joinChannel();

    chat.addLocalMessage({
      id: "local-yt-2",
      channel: "XyZ98765432",
      username: "ilan",
      display_name: "ilan",
      message: "Mensagem que falhou",
      timestamp_ms: 2000,
      badges: [],
      isPending: true,
      platform: "youtube",
    });

    // Act
    const restored = chat.removeLastLocalMessage("ilan");

    // Assert
    expect(restored).toBe("Mensagem que falhou");
    expect(chat.channelMessagesMap.value["XyZ98765432"]).toHaveLength(0);
  });

  it("should track chat restrictions and prune expired ticker items", async () => {
    // Arrange
    const chat = useYoutubeChat("dQw4w9WgXcQ");
    await chat.joinChannel();

    // Act
    listeners.get("youtube-chat-restriction")?.({
      payload: {
        channel: "dQw4w9WgXcQ",
        restricted: true,
        mode: "subscribers_only",
        detail: "Subscribers-only mode",
      },
    });
    listeners.get("youtube-ticker-item")?.({
      payload: {
        id: "sc-1",
        channel: "dQw4w9WgXcQ",
        kind: "superchat",
        author: "@fan",
        amount: "R$ 20,00",
        message: "Salve!",
        runs: [],
        durationSec: 120,
        fullDurationSec: 120,
        accentColor: "#FFB300",
        receivedAtMs: 1_000,
      },
    });

    // Assert
    expect(chat.restriction.value?.restricted).toBe(true);
    expect(chat.restriction.value?.mode).toBe("subscribers_only");
    expect(chat.tickerItems.value).toHaveLength(1);

    // Act
    chat.pruneExpiredTickerItems(1_000 + 121_000);

    // Assert
    expect(chat.tickerItems.value).toHaveLength(0);
  });
});

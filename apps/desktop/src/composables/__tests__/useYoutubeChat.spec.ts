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

const reconnect = vi.hoisted(() => ({ callback: undefined as (() => Promise<void>) | undefined }));
vi.mock("../useNetworkStatus", () => ({
  useNetworkStatus: () => ({
    onReconnect: (callback: () => Promise<void>) => {
      reconnect.callback = callback;
    },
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

  it("keeps the subscription after a failed IPC and drops it when the chat closes", async () => {
    // Arrange
    const channel = "AbCdEf12345";
    const chat = useYoutubeChat(channel);
    vi.mocked(invoke).mockRejectedValueOnce(new Error("IPC unavailable"));

    // Act
    await chat.joinChannel();
    await reconnect.callback?.();
    await chat.leaveChannel();
    await reconnect.callback?.();

    // Assert
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["youtube_set_channels", { channels: [channel] }],
      ["youtube_set_channels", { channels: [channel] }],
      ["youtube_set_channels", { channels: [] }],
    ]);
  });

  it.each([false, true])(
    "retries listener setup only while mounted (closed: %s)",
    async (closed) => {
      // Arrange
      vi.mocked(listen).mockRejectedValueOnce(new Error("registration failed"));
      const chat = useYoutubeChat("AbCdEf12345");

      // Act
      await chat.joinChannel();
      if (closed) await chat.leaveChannel();
      await vi.advanceTimersByTimeAsync(5000);

      // Assert
      expect(vi.mocked(invoke).mock.calls).toEqual(
        closed ? [] : [["youtube_set_channels", { channels: ["AbCdEf12345"] }]]
      );
    }
  );

  it.each([false, true])(
    "preserves ambiguous echoes across the batch timer (flushed: %s)",
    async (flushed) => {
      // Arrange
      const channel = "AbCdEf12345";
      const chat = useYoutubeChat(channel);
      await chat.joinChannel();
      const message = {
        channel,
        username: "ana",
        display_name: "Ana",
        message: "oi",
        timestamp_ms: 1,
        badges: [],
      };
      chat.addLocalMessage({ ...message, id: "pending", isPending: true });
      let finish!: () => void;
      vi.mocked(invoke).mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve({ message: null, channelName: "Ana" });
        })
      );

      // Act
      const sending = chat.sendMessage("pending", "oi");
      for (const id of ["one", "two"]) {
        listeners.get("youtube-chat-message")?.({ payload: { ...message, id } });
      }
      if (flushed) await vi.advanceTimersByTimeAsync(50);
      finish();
      await sending;

      // Assert
      const messages = chat.channelMessagesMap.value[channel];
      expect(messages?.map(({ id }) => id)).toEqual(["two", "one", "pending"]);
      expect(messages?.[2]?.isPending).toBe(false);
    }
  );

  it.each([1, 2])(
    "reconciles only a unique echo already flushed before the receipt (%s candidates)",
    async (count) => {
      // Arrange
      const channel = "AbCdEf12345";
      const chat = useYoutubeChat(channel);
      await chat.joinChannel();
      const pending: YouTubeChatMessage = {
        id: "pending",
        channel,
        username: "handle",
        display_name: "handle",
        message: "Olá!",
        timestamp_ms: 1000,
        badges: [],
        isPending: true,
      };
      chat.addLocalMessage(pending);
      let resolveReceipt!: (receipt: { message: null; channelName: string }) => void;
      vi.mocked(invoke).mockReturnValueOnce(
        new Promise((resolve) => {
          resolveReceipt = resolve;
        })
      );

      // Act
      const sending = chat.sendMessage(pending.id, pending.message);
      for (let i = 0; i < count; i++) {
        listeners.get("youtube-chat-message")?.({
          payload: { ...pending, id: `official-${i}`, username: "Nome do Canal", isPending: false },
        });
      }
      await vi.advanceTimersByTimeAsync(50);
      resolveReceipt({ message: null, channelName: "Nome do Canal" });
      await sending;

      // Assert
      expect(chat.channelMessagesMap.value[channel]?.map(({ id }) => id)).toEqual(
        count === 1 ? ["official-0"] : ["official-1", "official-0", "pending"]
      );
      expect(chat.channelMessagesMap.value[channel]?.some(({ isPending }) => isPending)).toBe(
        false
      );
    }
  );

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

  it("does not subscribe if the chat closes while listeners are being registered", async () => {
    // Arrange
    let releaseListeners = () => {};
    vi.mocked(listen).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseListeners = () => resolve(() => {});
        })
    );
    const chat = useYoutubeChat("XyZ98765432");

    // Act
    const joining = chat.joinChannel();
    await chat.leaveChannel();
    releaseListeners();
    await joining;

    // Assert
    expect(invoke).not.toHaveBeenCalledWith("youtube_set_channels", { channels: ["XyZ98765432"] });
    expect(chat.isJoining.value).toBe(false);
  });

  it.each([false, true])(
    "uses the canonical send response (poll arrives first: %s)",
    async (pollFirst) => {
      // Arrange
      const channel = "AbCdEf12345";
      const chat = useYoutubeChat(channel);
      await chat.joinChannel();
      const confirmed: YouTubeChatMessage = {
        id: "server-id",
        channel,
        username: "canal",
        display_name: "Canal",
        message: "Olá!",
        timestamp_ms: 1000,
        badges: ["moderator"],
        platform: "youtube",
      };
      chat.addLocalMessage({ ...confirmed, id: "pending", isPending: true, badges: [] });
      vi.mocked(invoke).mockResolvedValueOnce({ message: confirmed, channelName: "Canal" });

      // Act
      const sending = chat.sendMessage("pending", "Olá!");
      if (pollFirst) {
        listeners.get("youtube-chat-message")?.({ payload: confirmed });
        flushPendingYoutubeMessages();
      }
      await sending;
      const afterSend = chat.channelMessagesMap.value[channel];
      chat.addLocalMessage({ ...confirmed, id: "next-pending", isPending: true });
      listeners.get("youtube-chat-message")?.({ payload: confirmed });
      flushPendingYoutubeMessages();

      // Assert
      expect(afterSend).toEqual([confirmed]);
      expect(invoke).toHaveBeenCalledWith("youtube_send_message", {
        videoId: channel,
        message: "Olá!",
      });
      expect(chat.channelMessagesMap.value[channel]?.map(({ id }) => id)).toEqual([
        "next-pending",
        "server-id",
      ]);
    }
  );

  it.each([false, true])(
    "reconciles a receipt without a server item (echo queued first: %s)",
    async (queuedFirst) => {
      // Arrange
      const channel = "AbCdEf12345";
      const chat = useYoutubeChat(channel);
      await chat.joinChannel();
      const pending: YouTubeChatMessage = {
        id: "pending",
        channel,
        username: "handle",
        display_name: "handle",
        message: "Olá!",
        timestamp_ms: 1000,
        badges: [],
        isPending: true,
      };
      chat.addLocalMessage(pending);
      vi.mocked(invoke).mockResolvedValueOnce({ message: null, channelName: "Nome do Canal" });
      const echo = {
        ...pending,
        id: "server-id",
        username: "Nome do Canal",
        isPending: false,
        platform: "youtube" as const,
      };

      // Act
      const sending = chat.sendMessage(pending.id, pending.message);
      if (queuedFirst) listeners.get("youtube-chat-message")?.({ payload: echo });
      await sending;
      const afterSend = chat.channelMessagesMap.value[channel];
      if (!queuedFirst) {
        listeners.get("youtube-chat-message")?.({ payload: echo });
        flushPendingYoutubeMessages();
      }

      // Assert
      expect(afterSend).toEqual(
        queuedFirst
          ? [echo]
          : [{ ...pending, display_name: "Nome do Canal", isPending: false, awaitingEcho: true }]
      );
      expect(chat.channelMessagesMap.value[channel]).toEqual([echo]);
    }
  );

  it("rolls back only the failed attempt when the same sender has multiple pending messages", async () => {
    // Arrange
    const chat = useYoutubeChat("XyZ98765432");
    await chat.joinChannel();

    const failed: YouTubeChatMessage = {
      id: "failed",
      channel: "XyZ98765432",
      username: "ilan",
      display_name: "ilan",
      message: "Mensagem que falhou",
      timestamp_ms: 2000,
      badges: [],
      isPending: true,
      platform: "youtube",
    };
    chat.addLocalMessage(failed);
    chat.addLocalMessage({ ...failed, id: "other", message: "Outra mensagem" });

    // Act
    const restored = chat.removeLocalMessage(failed.id);
    const repeatedRollback = chat.removeLocalMessage(failed.id);

    // Assert
    expect(restored).toBe("Mensagem que falhou");
    expect(repeatedRollback).toBeNull();
    expect(chat.channelMessagesMap.value["XyZ98765432"]?.map(({ id }) => id)).toEqual(["other"]);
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

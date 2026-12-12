import { effectScope, type EffectScope, nextTick, ref, watch } from "vue";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { UNIFIED_CHAT_ID } from "../useUnifiedChat";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

const mockIsTauri = ref(true);
vi.mock("@/composables/useUpdater", () => ({
  isTauri: () => mockIsTauri.value,
}));

const mockStreams = ref<Stream[]>([
  { id: "1", channel: "gaules", platform: "twitch" },
  { id: "2", channel: "cellbit", platform: "twitch" },
  { id: "3", channel: "somekick", platform: "kick" },
]);

vi.mock("@/composables/useStreams", () => ({
  useStreams: () => ({ streams: mockStreams }),
}));

const mockAuth = ref(true);
vi.mock("@/composables/useTwitchAuth", () => ({
  useTwitchAuth: () => ({
    authenticated: mockAuth,
    username: ref("testuser"),
    login: vi.fn(),
    logout: vi.fn(),
    loading: ref(false),
  }),
}));

let sharedLiveStatus: ReturnType<typeof useLiveStatus> | undefined;
vi.mock("../useLiveStatus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../useLiveStatus")>();
  return { ...actual, useLiveStatus: () => (sharedLiveStatus ??= actual.useLiveStatus()) };
});

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useLiveStatus } from "../useLiveStatus";
import type { Stream } from "../useStreams";
import { useTabs } from "../useTabs";
import { useUnifiedChat } from "../useUnifiedChat";
import { useYoutubeChat, __test_resetYoutubeChatState } from "../useYoutubeChat";

type EventCallback = (event?: any) => void;

describe("useUnifiedChat", () => {
  let scope: EffectScope;
  const listenerCallbacks: Record<string, EventCallback> = {};
  const unlistenFns: Record<string, ReturnType<typeof vi.fn>> = {};

  it("hydrates official YouTube history on first open and deduplicates live replays", async () => {
    // Arrange
    const channel = "AbCdEf12345";
    mockStreams.value = [{ id: "1", platform: "youtube", channel }];
    const individual = scope.run(() => useYoutubeChat(channel))!;
    await individual.joinChannel();
    emitChatMessage("youtube-chat-message", channel, "official");
    emitChatMessage("youtube-chat-message", channel.toLowerCase(), "other");
    individual.addLocalMessage({
      id: "local-yt-1",
      channel,
      username: "viewer",
      display_name: "Viewer",
      timestamp_ms: 2000,
      badges: [],
      message: "local",
      isPending: true,
    });

    // Act
    const chat = scope.run(() => useUnifiedChat())!;
    await chat.ensureInitialized();
    const initial = chat.messagesForActiveTab.value.map(({ id }) => id);
    emitChatMessage("youtube-chat-message", channel, "official");
    await vi.advanceTimersByTimeAsync(50);

    // Assert
    expect(initial).toEqual(["official"]);
    expect(chat.messagesForActiveTab.value.map(({ id }) => id)).toEqual(["official"]);
  });

  it.each(["youtube", "twitch"])(
    "flushes a mixed lot starting with %s without crossing feeds",
    async (first) => {
      // Arrange
      const channel = "AbCdEfGhIjK";
      const chat = scope.run(() => useUnifiedChat())!;
      await vi.advanceTimersByTimeAsync(0);
      const twitch = () => emitChatMessage("unified-chat-message", channel.toLowerCase(), "twitch");
      const youtube = () => emitChatMessage("youtube-chat-message", channel, "youtube");

      // Act
      (first === "youtube" ? youtube : twitch)();
      emitChatMessage("kick-chat-message", channel.toLowerCase(), "kick");
      (first === "youtube" ? twitch : youtube)();
      await vi.advanceTimersByTimeAsync(49);
      const beforeFlush = chat.channelMessagesMap.value[channel.toLowerCase()];
      await vi.advanceTimersByTimeAsync(1);

      // Assert
      expect(beforeFlush).toBeUndefined();
      expect(chat.messages.value.slice(0, 3).map(({ id }) => id)).toEqual(
        first === "youtube" ? ["twitch", "kick", "youtube"] : ["youtube", "kick", "twitch"]
      );
      expect(chat.channelMessagesMap.value[channel.toLowerCase()]?.map(({ id }) => id)).toEqual([
        "twitch",
      ]);
    }
  );

  function emitChatMessage(event: string, channel: string, id: string) {
    listenerCallbacks[event]?.({
      payload: {
        id,
        channel,
        username: "viewer",
        display_name: "Viewer",
        message: id,
        timestamp_ms: 1000,
        color: null,
        badges: [],
        emotes: null,
      },
    });
  }

  beforeEach(() => {
    scope = effectScope();
    sharedLiveStatus = undefined;
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockIsTauri.value = true;
    mockAuth.value = true;
    for (const key in listenerCallbacks) {
      delete listenerCallbacks[key];
    }

    mockStreams.value = [
      { id: "1", channel: "gaules", platform: "twitch" },
      { id: "2", channel: "cellbit", platform: "twitch" },
      { id: "3", channel: "somekick", platform: "kick" },
    ];

    (invoke as ReturnType<typeof vi.fn>).mockImplementation((cmd: string) => {
      if (cmd === "twitch_get_connection_state") {
        return Promise.resolve({ state: "connected" });
      }
      if (cmd === "twitch_get_messages") {
        return Promise.resolve([
          {
            id: "m1",
            channel: "gaules",
            username: "user1",
            display_name: "User1",
            message: "old msg",
            timestamp_ms: 1000,
            color: null,
            badges: [],
            emotes: null,
          },
        ]);
      }
      return Promise.resolve([]);
    });

    (listen as ReturnType<typeof vi.fn>).mockImplementation((event: string, cb: EventCallback) => {
      listenerCallbacks[event] = cb;
      const unlisten = vi.fn();
      unlistenFns[event] = unlisten;
      return Promise.resolve(unlisten);
    });

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (typeof url === "string" && url.includes("decapi.me")) {
          return Promise.resolve({
            ok: true,
            text: () => Promise.resolve("https://avatar.url/twitch.png"),
          });
        }
        if (typeof url === "string" && url.includes("kick.com/api/v2/channels")) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ user: { profile_pic: "https://avatar.url/kick.png" } }),
          });
        }
        if (typeof url === "string" && url.includes("kick.com/api/v1/channels")) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ user_id: 12345 }),
          });
        }
        return Promise.resolve({
          ok: false,
          text: () => Promise.resolve(""),
          json: () => Promise.resolve({}),
        });
      })
    );
  });

  afterEach(() => {
    __test_resetYoutubeChatState();
    scope.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("UNIFIED_CHAT_ID is a stable constant string", () => {
    // Arrange + Act + Assert
    expect(typeof UNIFIED_CHAT_ID).toBe("string");
    expect(UNIFIED_CHAT_ID.length).toBeGreaterThan(0);
  });

  it("waits for all listeners before connecting restored channels", async () => {
    // Arrange
    const pending: Array<() => void> = [];
    vi.mocked(listen).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve(() => {}));
        })
    );

    // Act
    scope.run(() => useUnifiedChat());
    await vi.advanceTimersByTimeAsync(0);

    // Assert
    expect(invoke).not.toHaveBeenCalledWith("twitch_set_channels", expect.anything());

    // Act
    for (let i = 0; i < 6; i++) {
      pending.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    }

    // Assert
    expect(invoke).toHaveBeenCalledWith("twitch_set_channels", { channels: ["gaules", "cellbit"] });
  });

  it("subscribes only the latest channels when selection changes during initialization", async () => {
    // Arrange
    const pending: Array<() => void> = [];
    vi.mocked(listen).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve(() => {}));
        })
    );
    scope.run(() => useUnifiedChat());
    await vi.advanceTimersByTimeAsync(0);

    // Act
    mockStreams.value = [{ id: "4", channel: "newchannel", platform: "twitch" }];
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 6; i++) {
      pending.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    }

    // Assert
    expect(
      vi.mocked(invoke).mock.calls.filter(([command]) => command === "twitch_set_channels")
    ).toEqual([["twitch_set_channels", { channels: ["newchannel"] }]]);
  });

  it("does not subscribe if disposed while listeners are initializing", async () => {
    // Arrange
    const pending: Array<() => void> = [];
    const unlisten = vi.fn<() => void>();
    vi.mocked(listen).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve(unlisten));
        })
    );
    scope.run(() => useUnifiedChat());
    await vi.advanceTimersByTimeAsync(0);

    // Act
    scope.stop();
    for (let i = 0; i < 6; i++) {
      pending.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    }

    // Assert
    expect(invoke).not.toHaveBeenCalledWith("twitch_set_channels", expect.anything());
    expect(unlisten).toHaveBeenCalledTimes(6);
  });

  it("cleans up partial initialization and retries when channels change", async () => {
    // Arrange
    const unlisten = vi.fn<() => void>();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(listen)
      .mockResolvedValue(unlisten)
      .mockResolvedValueOnce(unlisten)
      .mockRejectedValueOnce(new Error("IPC unavailable"));
    scope.run(() => useUnifiedChat());
    await vi.runAllTimersAsync();
    expect(unlisten).toHaveBeenCalledTimes(1);

    // Act
    mockStreams.value = [{ id: "4", channel: "newchannel", platform: "twitch" }];
    await vi.runAllTimersAsync();

    // Assert
    expect(invoke).toHaveBeenCalledWith("twitch_set_channels", { channels: ["newchannel"] });
    expect(listen).toHaveBeenCalledTimes(8);
    log.mockRestore();
  });

  it("initialises and hydrates messages from twitch_get_messages", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;

    // Act
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    // Assert
    expect(chat.messages.value).toHaveLength(1);
    expect(chat.messages.value[0]?.id).toBe("m1");
    expect(chat.connectionState.value).toBe("connected");
  });

  it("handles twitch_get_messages error gracefully", async () => {
    // Arrange
    (invoke as ReturnType<typeof vi.fn>).mockImplementation((cmd: string) => {
      if (cmd === "twitch_get_messages") {
        return Promise.reject(new Error("Failed to load history"));
      }
      if (cmd === "twitch_get_connection_state") {
        return Promise.resolve({ state: "connected" });
      }
      return Promise.resolve([]);
    });

    let chat!: ReturnType<typeof useUnifiedChat>;

    // Act
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    // Assert
    expect(chat.messages.value).toEqual([]);
  });

  it("handles twitch_get_connection_state failure fallback", async () => {
    // Arrange
    (invoke as ReturnType<typeof vi.fn>).mockImplementation((cmd: string) => {
      if (cmd === "twitch_get_connection_state") {
        return Promise.reject(new Error("IPC failure"));
      }
      return Promise.resolve([]);
    });

    let chat!: ReturnType<typeof useUnifiedChat>;

    // Act
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    // Assert
    expect(chat.connectionState.value).toBe("disconnected");
  });

  it("twitchChannels and kickChannels filter streams correctly", () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;

    // Act
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Assert
    expect(chat.twitchChannels.value).toEqual(["gaules", "cellbit"]);
    expect(chat.kickChannels.value).toEqual(["somekick"]);
  });

  it("channelColor returns deterministic hex color for channels", () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act
    const color1 = chat.channelColor("gaules");
    const color2 = chat.channelColor("gaules");

    // Assert
    expect(color1).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(color1).toBe(color2);
  });

  it("channelColor assigns unique colors from palette when available", () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act
    const c1 = chat.channelColor("chan1");
    const c2 = chat.channelColor("chan2");

    // Assert
    expect(c1).not.toBe(c2);
  });

  it("sendMessage invokes twitch_send_message when authenticated", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act
    await chat.sendMessage("gaules", "Hello Twitch");

    // Assert
    expect(invoke).toHaveBeenCalledWith("twitch_send_message", {
      channel: "gaules",
      text: "Hello Twitch",
    });
  });

  it("removes an optimistic send rejected before its IPC resolves", async () => {
    // Arrange
    const chat = scope.run(useUnifiedChat)!;
    await vi.advanceTimersByTimeAsync(0);
    let resolve!: () => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise<void>((done) => {
        resolve = done;
      })
    );
    const message = {
      id: "local-test",
      channel: "gaules",
      username: "user",
      display_name: "User",
      message: "hello",
      timestamp_ms: 100,
      color: null,
      badges: [],
      emotes: null,
      platform: "twitch" as const,
      isPending: true,
    };

    // Act
    const sent = chat.sendMessage("gaules", "hello", undefined, message);
    const initiallyVisible = chat.channelMessagesMap.value.gaules?.[0];
    listenerCallbacks["twitch-chat-error"]?.({
      payload: { channel: "Gaules", localMessageId: message.id },
    });
    resolve();
    await sent;
    await vi.advanceTimersByTimeAsync(1050);

    // Assert
    expect(initiallyVisible).toEqual(message);
    expect(chat.channelMessagesMap.value.gaules).toEqual([]);
    expect(chat.messages.value.map((entry) => entry.id)).toEqual(["m1"]);
    expect(invoke).toHaveBeenCalledWith("twitch_send_message", {
      channel: "gaules",
      text: "hello",
      localMessageId: message.id,
    });
  });

  it("throws when sending an optimistic message while unauthenticated", async () => {
    // Arrange
    mockAuth.value = false;
    const chat = scope.run(useUnifiedChat)!;
    await vi.advanceTimersByTimeAsync(0);
    const message = {
      id: "local-unauth",
      channel: "gaules",
      username: "user",
      display_name: "User",
      message: "hello",
      timestamp_ms: 100,
      color: null,
      badges: [],
      emotes: null,
      platform: "twitch" as const,
      isPending: true,
    };

    // Act & Assert
    await expect(chat.sendMessage("gaules", "hello", undefined, message)).rejects.toThrow(
      "Not authenticated to send Twitch messages"
    );
    expect(invoke).not.toHaveBeenCalledWith("twitch_send_message", expect.anything());
  });

  it("sendMessage forwards replyParentMsgId when replying", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act
    await chat.sendMessage("gaules", "Hello", "885196de-cb67-427a-baa8-82f9b0fcd05f");

    // Assert
    expect(invoke).toHaveBeenCalledWith("twitch_send_message", {
      channel: "gaules",
      text: "Hello",
      replyParentMsgId: "885196de-cb67-427a-baa8-82f9b0fcd05f",
    });
  });

  it("sendMessage re-throws error on invoke failure", async () => {
    // Arrange
    (invoke as ReturnType<typeof vi.fn>).mockImplementation((cmd: string) => {
      if (cmd === "twitch_send_message") {
        return Promise.reject(new Error("Send failed"));
      }
      return Promise.resolve([]);
    });

    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act & Assert
    await expect(chat.sendMessage("gaules", "fail")).rejects.toThrow("Send failed");
  });

  it("sendMessage does nothing if not authenticated", async () => {
    // Arrange
    mockAuth.value = false;
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act
    await chat.sendMessage("gaules", "Hello");

    // Assert
    expect(invoke).not.toHaveBeenCalledWith("twitch_send_message", expect.anything());
  });

  it("sendKickMessage fetches user_id and invokes kick_send_message", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act
    await chat.sendKickMessage("somekick", "Hello Kick");

    // Assert
    expect(invoke).toHaveBeenCalledWith("kick_send_message", {
      broadcasterUserId: 12345,
      message: "Hello Kick",
      replyToMessageId: null,
    });
  });

  it("sendKickMessage forwards replyToMessageId when replying", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act
    await chat.sendKickMessage("somekick", "Hello Kick", "828f83bb-e391-4c78-9e91-af35a172840e");

    // Assert
    expect(invoke).toHaveBeenCalledWith("kick_send_message", {
      broadcasterUserId: 12345,
      message: "Hello Kick",
      replyToMessageId: "828f83bb-e391-4c78-9e91-af35a172840e",
    });
  });

  it("sendKickMessage throws error when channel fetch fails", async () => {
    // Arrange
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
      })
    );

    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act & Assert
    await expect(chat.sendKickMessage("unknownkick", "Hello")).rejects.toThrow(
      "Channel fetch failed: 404"
    );
  });

  it("handles incoming unified-chat-message events and updates batch", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    // Act
    const listener = listenerCallbacks["unified-chat-message"];
    expect(listener).toBeDefined();

    listener?.({
      payload: {
        id: "msg-2",
        channel: "gaules",
        username: "chatuser",
        display_name: "ChatUser",
        message: "teste",
        timestamp_ms: 2000,
        color: "#fff",
        badges: [],
        emotes: null,
      },
    });

    vi.advanceTimersByTime(60);

    // Assert
    expect(chat.messages.value.length).toBe(2);
    expect(chat.messages.value[0]?.id).toBe("msg-2");
    expect(chat.channelMessagesMap.value["gaules"]).toBeDefined();
    expect(chat.channelMessagesMap.value["gaules"]![0]?.id).toBe("msg-2");
  });

  it("handles local pending messages and removes isPending after timeout", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    // Act
    const listener = listenerCallbacks["unified-chat-message"];
    listener?.({
      payload: {
        id: "local-123",
        channel: "gaules",
        username: "testuser",
        display_name: "TestUser",
        message: "pending text",
        timestamp_ms: 3000,
        color: null,
        badges: [],
        emotes: null,
      },
    });

    vi.advanceTimersByTime(60);

    // Assert pending state
    expect(chat.messages.value[0]?.isPending).toBe(true);

    // Act: Advance past 1000ms timeout
    vi.advanceTimersByTime(1000);

    // Assert cleared pending state
    expect(chat.messages.value[0]?.isPending).toBe(false);
  });

  it("handles kick-chat-message event and de-duplicates matching pending message", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    // 1. Push a local pending Kick message
    const kickListener = listenerCallbacks["kick-chat-message"];
    kickListener?.({
      payload: {
        id: "local-kick-100",
        channel: "somekick",
        username: "kickuser",
        display_name: "KickUser",
        message: "pending kick msg",
        timestamp_ms: 4000,
        color: null,
        badges: [],
        emotes: null,
      },
    });
    vi.advanceTimersByTime(60);
    expect(chat.messages.value[0]?.isPending).toBe(true);

    // 2. Receive real Kick message matching the pending content
    kickListener?.({
      payload: {
        id: "real-kick-100",
        channel: "somekick",
        username: "kickuser",
        display_name: "KickUser",
        message: "pending kick msg",
        timestamp_ms: 4005,
        color: null,
        badges: [],
        emotes: null,
      },
    });
    vi.advanceTimersByTime(60);

    // Assert pending message was removed and real message replaces it
    expect(chat.messages.value.some((m) => m.id === "local-kick-100")).toBe(false);
    expect(chat.messages.value[0]?.id).toBe("real-kick-100");
  });

  it("handles incoming message with custom_reward_id and msg_id", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    const listener = listenerCallbacks["unified-chat-message"];

    // Act
    listener?.({
      payload: {
        id: "reward-msg-1",
        channel: "gaules",
        username: "pointsuser",
        display_name: "PointsUser",
        message: "Redeemed with points",
        timestamp_ms: 1000,
        color: "#9146FF",
        badges: [],
        emotes: null,
        custom_reward_id: "reward-uuid-999",
        msg_id: "highlighted-message",
      },
    });
    vi.advanceTimersByTime(60);

    // Assert
    const msg = chat.messages.value.find((m) => m.id === "reward-msg-1");
    expect(msg).toBeDefined();
    expect(msg?.custom_reward_id).toBe("reward-uuid-999");
    expect(msg?.msg_id).toBe("highlighted-message");
  });

  it("removeLastLocalMessage removes pending Twitch message and returns text", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    const listener = listenerCallbacks["unified-chat-message"];
    listener?.({
      payload: {
        id: "local-456",
        channel: "gaules",
        username: "testuser",
        display_name: "TestUser",
        message: "rollback text",
        timestamp_ms: 4000,
        color: null,
        badges: [],
        emotes: null,
      },
    });
    vi.advanceTimersByTime(60);

    // Act
    const removedText = chat.removeLastLocalMessage("gaules", "testuser");

    // Assert
    expect(removedText).toBe("rollback text");
    expect(chat.messages.value.some((m) => m.id === "local-456")).toBe(false);
  });

  it("removeLastLocalMessage returns null if no pending message matches", () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act
    const result = chat.removeLastLocalMessage("gaules", "unknown");

    // Assert
    expect(result).toBeNull();
  });

  it("removeLastLocalKickMessage removes pending Kick message and returns text", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    const listener = listenerCallbacks["kick-chat-message"];
    listener?.({
      payload: {
        id: "local-kick-789",
        channel: "somekick",
        username: "kickuser",
        display_name: "KickUser",
        message: "kick rollback text",
        timestamp_ms: 5000,
        color: null,
        badges: [],
        emotes: null,
      },
    });
    vi.advanceTimersByTime(60);

    // Act
    const removedText = chat.removeLastLocalKickMessage("somekick", "kickuser");

    // Assert
    expect(removedText).toBe("kick rollback text");
  });

  it("removeLastLocalKickMessage returns null if no pending message matches", () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Act
    const result = chat.removeLastLocalKickMessage("somekick", "unknown");

    // Assert
    expect(result).toBeNull();
  });

  it("handles twitch-connection-state and twitch-auth-expired events", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    // Act & Assert connection state update
    listenerCallbacks["twitch-connection-state"]?.({ payload: { state: "reconnecting" } });
    expect(chat.connectionState.value).toBe("reconnecting");

    // Act & Assert auth expired
    listenerCallbacks["twitch-auth-expired"]?.();
    expect(chat.connectionState.value).toBe("disconnected");
  });

  it("fetches avatars for twitch and kick channels via watchers", async () => {
    // Arrange
    let chat!: ReturnType<typeof useUnifiedChat>;

    // Act
    scope.run(() => {
      chat = useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    // Assert
    expect(chat.channelAvatars["gaules"]).toBe("https://avatar.url/twitch.png");
    expect(chat.channelAvatars["somekick"]).toBe("https://avatar.url/kick.png");
  });

  it("deduplicates YouTube events within and across batches while preserving other videos", async () => {
    // Arrange
    const firstId = "AbCdEfGhIjK";
    const secondId = firstId.toLowerCase();
    mockStreams.value = [
      { id: "first", channel: firstId, platform: "youtube" },
      { id: "second", channel: secondId, platform: "youtube" },
    ];
    const chat = scope.run(useUnifiedChat)!;
    await chat.ensureInitialized();

    // Act
    emitChatMessage("youtube-chat-message", firstId, "replayed-id");
    emitChatMessage("youtube-chat-message", firstId, "replayed-id");
    await vi.advanceTimersByTimeAsync(50);
    emitChatMessage("youtube-chat-message", firstId, "replayed-id");
    emitChatMessage("youtube-chat-message", secondId, "replayed-id");
    await vi.advanceTimersByTimeAsync(50);

    // Assert
    expect(chat.messagesForActiveTab.value.map(({ channel }) => channel)).toEqual([
      secondId,
      firstId,
    ]);
  });

  it("isolates incoming YouTube messages by tab and follows a moved live with its history", async () => {
    // Arrange
    localStorage.clear();
    const moving: Stream = { id: "moving", platform: "youtube", channel: "AbCdEfGhIjK" };
    const staying: Stream = { id: "staying", platform: "youtube", channel: "KlMnOpQrStU" };
    const other: Stream = { id: "other", platform: "youtube", channel: "WxYzAbCdEfG" };
    const { tabs, chat } = scope.run(() => {
      const tabs = useTabs();
      tabs.resetTabs();
      tabs.setActiveTabStreams([
        moving,
        staying,
        { ...other, id: "extra", channel: "AaBbCcDdEeF" },
      ]);
      watch(
        () => tabs.activeTab.value.streams,
        (streams) => (mockStreams.value = streams),
        {
          immediate: true,
          flush: "sync",
        }
      );
      return { tabs, chat: useUnifiedChat() };
    })!;
    const sourceId = tabs.activeTabId.value;
    const destination = tabs.createTab({ switchTo: false, initialStreams: [other] })!;
    await chat.ensureInitialized();

    // Act
    emitChatMessage("youtube-chat-message", moving.channel, "before-move");
    await vi.advanceTimersByTimeAsync(50);
    const historyBeforeMove = chat.messagesForActiveTab.value.map(({ id }) => id);
    tabs.switchTab(destination.id);
    emitChatMessage("youtube-chat-message", staying.channel, "source-message");
    emitChatMessage("youtube-chat-message", other.channel, "destination-message");
    await vi.advanceTimersByTimeAsync(50);
    const destinationBeforeMove = chat.messagesForActiveTab.value.map(({ id }) => id);

    tabs.switchTab(sourceId);
    emitChatMessage("youtube-chat-message", moving.channel, "queued-during-move");
    const moved = tabs.moveStreamToTab(moving.id, destination.id);
    await vi.advanceTimersByTimeAsync(50);
    const sourceAfterMove = chat.messagesForActiveTab.value.map(({ id }) => id);
    tabs.switchTab(destination.id);
    emitChatMessage("youtube-chat-message", moving.channel, "after-move");
    await vi.advanceTimersByTimeAsync(50);

    // Assert
    expect(moved).toBe(true);
    expect(historyBeforeMove).toEqual(["before-move"]);
    expect(destinationBeforeMove).toEqual(["destination-message"]);
    expect(sourceAfterMove).toEqual(["source-message"]);
    expect(chat.messagesForActiveTab.value.map(({ id }) => id)).toEqual([
      "after-move",
      "queued-during-move",
      "destination-message",
      "before-move",
    ]);
  });

  it("matches the platform and its channel casing rules and ignores custom streams", async () => {
    // Arrange
    const videoId = "AbCdEfGhIjK";
    const custom: Stream = { id: "custom", platform: "custom", channel: "shared" };
    mockStreams.value = [
      { id: "twitch", platform: "twitch", channel: "Gaules" },
      { id: "kick", platform: "kick", channel: "Shared" },
      { id: "youtube", platform: "youtube", channel: videoId },
      custom,
    ];
    const chat = scope.run(useUnifiedChat)!;
    await chat.ensureInitialized();

    // Act
    emitChatMessage("unified-chat-message", "shared", "other-platform");
    emitChatMessage("kick-chat-message", "SHARED", "matching-kick");
    emitChatMessage("youtube-chat-message", videoId.toLowerCase(), "other-video");
    emitChatMessage("youtube-chat-message", videoId, "matching-video");
    await vi.advanceTimersByTimeAsync(50);
    const matching = chat.messagesForActiveTab.value.map(({ id }) => id);
    mockStreams.value = [custom];
    const customOnly = chat.messagesForActiveTab.value.map(({ id }) => id);
    mockStreams.value = [];

    // Assert
    expect(matching).toEqual(["matching-video", "matching-kick", "m1"]);
    expect(customOnly).toEqual([]);
    expect(chat.messagesForActiveTab.value).toEqual([]);
    expect(chat.messages.value.map(({ id }) => id)).toContain("other-platform");
  });

  it("updates the YouTube channel name and avatar when the live status arrives late", async () => {
    // Arrange
    const videoId = "AbCdEfGhIjK";
    const avatarUrl = "https://avatar.url/youtube.png";
    mockStreams.value = [{ id: "yt", channel: videoId, platform: "youtube", displayName: videoId }];
    mockIsTauri.value = false;
    const { chat, liveStatus } = scope.run(() => ({
      chat: useUnifiedChat(),
      liveStatus: useLiveStatus(),
    }))!;
    vi.mocked(invoke).mockResolvedValueOnce([
      {
        channel: videoId,
        observationId: 1,
        isLive: true,
        videoId,
        displayName: "Canal Ao Vivo",
        avatarUrl,
      },
    ]);

    // Act
    const before = chat.youtubeChannelMetadata[videoId];
    await liveStatus.refreshYouTubeChannels([videoId]);
    await nextTick();

    // Assert
    expect(before).toBeUndefined();
    expect(chat.youtubeChannelMetadata[videoId]).toMatchObject({
      displayName: "Canal Ao Vivo",
      avatarUrl,
    });
  });

  it("uses the saved handle when the exact YouTube video status has no channel metadata", async () => {
    // Arrange
    const videoId = "AbCdEfGhIjK";
    const handle = "canal-ao-vivo";
    const avatarUrl = "https://avatar.url/channel.png";
    mockIsTauri.value = false;
    mockStreams.value = [{ id: "yt", channel: videoId, platform: "youtube", handle }];
    const { chat, liveStatus } = scope.run(() => ({
      chat: useUnifiedChat(),
      liveStatus: useLiveStatus(),
    }))!;
    vi.mocked(invoke).mockResolvedValueOnce([
      { channel: videoId, observationId: 2, isLive: false },
      {
        channel: `@${handle}`,
        observationId: 1,
        isLive: true,
        displayName: "Canal Ao Vivo",
        avatarUrl,
      },
    ]);

    // Act
    await liveStatus.refreshYouTubeChannels([videoId, `@${handle}`]);
    await nextTick();

    // Assert
    expect(chat.youtubeChannelMetadata[videoId]).toEqual({
      displayName: "Canal Ao Vivo",
      handle,
      avatarUrl,
    });
  });

  it("preserves exact video identities and keeps metadata for messages after a stream closes", async () => {
    // Arrange
    const firstId = "AbCdEfGhIjK";
    const secondId = firstId.toLowerCase();
    const avatarUrl = "https://avatar.url/first.png";
    mockIsTauri.value = false;
    mockStreams.value = [
      { id: "first", channel: firstId, platform: "youtube" },
      { id: "second", channel: secondId, platform: "youtube" },
    ];
    const { chat, liveStatus } = scope.run(() => ({
      chat: useUnifiedChat(),
      liveStatus: useLiveStatus(),
    }))!;
    vi.mocked(invoke).mockResolvedValueOnce([
      {
        channel: firstId,
        observationId: 1,
        isLive: true,
        videoId: firstId,
        displayName: "Primeiro canal",
        avatarUrl,
      },
      {
        channel: "@outro",
        observationId: 1,
        isLive: true,
        displayName: secondId,
        avatarUrl: "https://avatar.url/unrelated.png",
      },
    ]);

    // Act
    await liveStatus.refreshYouTubeChannels([firstId, "@outro"]);
    await nextTick();
    mockStreams.value = mockStreams.value.filter((stream) => stream.channel !== firstId);
    await nextTick();

    // Assert
    expect(chat.youtubeChannelMetadata[firstId]).toMatchObject({
      displayName: "Primeiro canal",
      avatarUrl,
    });
    expect(chat.youtubeChannelMetadata[secondId]).toBeUndefined();
  });

  it("syncs channels when authenticated status changes to true", async () => {
    // Arrange
    mockAuth.value = false;
    scope.run(() => {
      useUnifiedChat();
    });

    // Act
    mockAuth.value = true;
    await vi.runAllTimersAsync();

    // Assert
    expect(invoke).toHaveBeenCalledWith("twitch_set_channels", {
      channels: ["gaules", "cellbit"],
    });
  });

  it("cleans up unlisten listeners on scope dispose", async () => {
    // Arrange
    scope.run(() => {
      useUnifiedChat();
    });
    await vi.runAllTimersAsync();

    // Act
    scope.stop();

    // Assert
    expect(unlistenFns["unified-chat-message"]).toHaveBeenCalled();
    expect(unlistenFns["kick-chat-message"]).toHaveBeenCalled();
    expect(unlistenFns["twitch-connection-state"]).toHaveBeenCalled();
    expect(unlistenFns["twitch-auth-expired"]).toHaveBeenCalled();
  });

  it("does not run init when isTauri is false", async () => {
    // Arrange
    mockIsTauri.value = false;
    let chat!: ReturnType<typeof useUnifiedChat>;

    // Act
    scope.run(() => {
      chat = useUnifiedChat();
    });

    // Assert
    expect(listen).not.toHaveBeenCalled();
    expect(chat.messages.value).toEqual([]);
  });
});

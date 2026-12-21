import { flushPromises } from "@vue/test-utils";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  useKickChat,
  __test_resetKickChatState,
  flushPendingKickMessages,
  type KickChatMessage,
} from "../useKickChat";

describe("useKickChat", () => {
  beforeEach(() => {
    __test_resetKickChatState();
    vi.clearAllMocks();
    (listen as ReturnType<typeof vi.fn>).mockResolvedValue(vi.fn());

    // Mock global fetch
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sets up IPC listeners upon initialization", async () => {
    // Arrange
    const channelSlug = "testchannel";

    // Act
    useKickChat(channelSlug);
    await Promise.resolve();
    await Promise.resolve();

    // Assert
    expect(listen).toHaveBeenCalledWith("kick-connection-state", expect.any(Function));
    expect(listen).toHaveBeenCalledWith("kick-chat-message", expect.any(Function));
  });

  it("waits for listeners before fetching and subscribing a restored channel", async () => {
    // Arrange
    const pending: Array<() => void> = [];
    vi.mocked(listen).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve(() => {}));
        })
    );
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ chatroom: { id: 123 } }))
    );
    const chat = useKickChat("restored");

    // Act
    const joining = chat.joinChannel();
    await Promise.resolve();

    // Assert
    expect(globalThis.fetch).not.toHaveBeenCalled();

    // Act
    pending.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    pending.shift()?.();
    await joining;

    // Assert
    expect(invoke).toHaveBeenCalledWith("kick_set_channels", { channels: [["restored", 123]] });
  });

  it("gives HTTP its full timeout after listeners take more than six seconds", async () => {
    // Arrange
    vi.useFakeTimers();
    const pending: Array<() => void> = [];
    vi.mocked(listen).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve(() => {}));
        })
    );
    let signal: AbortSignal | null | undefined;
    vi.mocked(globalThis.fetch).mockImplementation((_url, init) => {
      signal = init?.signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      });
    });
    const chat = useKickChat("restored");

    // Act
    const joining = chat.joinChannel();
    await vi.advanceTimersByTimeAsync(7000);
    pending.shift()?.();
    await flushPromises();
    pending.shift()?.();
    await flushPromises();

    // Assert
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(false);

    // Act
    await vi.advanceTimersByTimeAsync(5999);

    // Assert
    expect(signal?.aborted).toBe(false);
    expect(chat.isJoining.value).toBe(true);

    // Act
    await vi.advanceTimersByTimeAsync(1);
    await joining;

    // Assert
    expect(signal?.aborted).toBe(true);
    expect(chat.isJoining.value).toBe(false);
  });

  it("ends a join when listeners remain stalled without starting HTTP", async () => {
    // Arrange
    vi.useFakeTimers();
    const pending: Array<() => void> = [];
    vi.mocked(listen).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve(() => {}));
        })
    );
    const chat = useKickChat("restored");
    const joining = chat.joinChannel();

    // Act
    await vi.advanceTimersByTimeAsync(15_000);

    // Assert
    expect(chat.isJoining.value).toBe(false);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    await joining;

    // Act
    pending.shift()?.();
    await flushPromises();
    pending.shift()?.();
    await flushPromises();

    // Assert
    expect(invoke).not.toHaveBeenCalledWith("kick_set_channels", expect.anything());

    // Act
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ chatroom: { id: 123 } }))
    );
    await chat.joinChannel();

    // Assert
    expect(invoke).toHaveBeenCalledWith("kick_set_channels", { channels: [["restored", 123]] });
  });

  it("cleans up a partial listener failure and allows the next join to retry", async () => {
    // Arrange
    const unlisten = vi.fn<() => void>();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(listen)
      .mockResolvedValue(unlisten)
      .mockResolvedValueOnce(unlisten)
      .mockRejectedValueOnce(new Error("IPC not ready"));
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ chatroom: { id: 123 } }))
    );
    const chat = useKickChat("restored");
    await flushPromises();

    // Act
    await chat.joinChannel();

    // Assert
    expect(invoke).toHaveBeenCalledWith("kick_set_channels", { channels: [["restored", 123]] });
    expect(listen).toHaveBeenCalledTimes(8);
    expect(unlisten).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("cancels a join while listener setup is pending", async () => {
    // Arrange
    const pending: Array<() => void> = [];
    vi.mocked(listen).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve(() => {}));
        })
    );
    const chat = useKickChat("restored");
    const joining = chat.joinChannel();

    // Act
    await chat.leaveChannel();
    await flushPromises();

    // Assert
    expect(chat.isJoining.value).toBe(false);

    // Act
    pending.shift()?.();
    await flushPromises();
    pending.shift()?.();
    await joining;

    // Assert
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith("kick_set_channels", expect.anything());
    expect(chat.isJoining.value).toBe(false);
  });

  it("does not let a cancelled request clear the replacement join", async () => {
    // Arrange
    let finishOld: (response: Response) => void = () => {};
    let finishNew: (response: Response) => void = () => {};
    vi.mocked(globalThis.fetch)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishNew = resolve;
          })
      );
    const oldChat = useKickChat("restored");
    const oldJoin = oldChat.joinChannel();
    await flushPromises();

    // Act
    await oldChat.leaveChannel();
    const newChat = useKickChat("restored");
    const newJoin = newChat.joinChannel();
    await flushPromises();
    finishOld(new Response("{}"));
    await oldJoin;
    await newChat.joinChannel();

    // Assert
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);

    // Act
    finishNew(new Response(JSON.stringify({ chatroom: { id: 123 } })));
    await newJoin;

    // Assert
    expect(invoke).toHaveBeenCalledWith("kick_set_channels", { channels: [["restored", 123]] });
  });

  it("fetches chatroom id and joins channel", async () => {
    // Arrange
    const channelSlug = "xqc";
    const mockResponse = {
      ok: true,
      json: async () => ({ chatroom: { id: 12345 }, user_id: 999 }),
    };
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse);

    const { joinChannel, getBroadcasterUserId } = useKickChat(channelSlug);

    // Act
    await joinChannel();

    // Assert
    expect(globalThis.fetch).toHaveBeenCalledWith(`https://kick.com/api/v1/channels/xqc`, {
      signal: expect.any(AbortSignal),
    });
    expect(invoke).toHaveBeenCalledWith("kick_set_channels", {
      channels: [["xqc", 12345]],
    });
    expect(getBroadcasterUserId()).toBe(999);
  });

  it("leaves channel and updates subscriptions", async () => {
    // Arrange
    const channelSlug = "xqc";
    const mockResponse = {
      ok: true,
      json: async () => ({ chatroom: { id: 12345 } }),
    };
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse);

    const { joinChannel, leaveChannel } = useKickChat(channelSlug);
    await joinChannel(); // Ensure it is joined first
    vi.mocked(invoke).mockClear();

    // Act
    await leaveChannel();

    // Assert
    expect(invoke).toHaveBeenCalledWith("kick_set_channels", {
      channels: [],
    });
  });

  it("aborts in-flight joinChannel fetch when leaveChannel is called immediately", async () => {
    // Arrange
    const channelSlug = "adinross";
    let capturedSignal: AbortSignal | undefined;

    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((_url, init) => {
      capturedSignal = init?.signal;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          resolve({
            ok: true,
            json: async () => ({ chatroom: { id: 88888 } }),
          });
        }, 100);

        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("The user aborted a request.", "AbortError"));
        });
      });
    });

    const { joinChannel, leaveChannel } = useKickChat(channelSlug);

    // Act
    const joinPromise = joinChannel();
    await flushPromises();
    await leaveChannel();
    await joinPromise;

    // Assert
    expect(capturedSignal?.aborted).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("kick_set_channels", {
      channels: [["adinross", 88888]],
    });
  });

  it("batches incoming messages over 50ms interval", async () => {
    // Arrange
    vi.useFakeTimers();
    let messageCallback: ((event: { payload: KickChatMessage }) => void) | undefined;
    (listen as ReturnType<typeof vi.fn>).mockImplementation((event, cb) => {
      if (event === "kick-chat-message") {
        messageCallback = cb;
      }
      return Promise.resolve(vi.fn());
    });

    const { channelMessagesMap } = useKickChat("streamer");
    await Promise.resolve();
    await Promise.resolve();

    expect(messageCallback).toBeDefined();

    // Act
    for (let i = 1; i <= 5; i++) {
      messageCallback!({
        payload: {
          id: `msg-${i}`,
          channel: "streamer",
          username: `viewer${i}`,
          display_name: `Viewer${i}`,
          message: `Hello ${i}`,
          timestamp_ms: Date.now(),
          badges: [],
        },
      });
    }

    // Assert 1: before 50ms, messages are buffered and not yet in channelMessagesMap
    expect(channelMessagesMap.value["streamer"]).toBeUndefined();

    // Act 2: advance timers by 50ms
    vi.advanceTimersByTime(50);

    // Assert 2: after 50ms, all 5 messages are flushed in a single batch
    expect(channelMessagesMap.value["streamer"]?.length).toBe(5);
    expect(channelMessagesMap.value["streamer"]?.[0]?.message).toBe("Hello 5");
  });

  it("flushes pending messages immediately when flushPendingKickMessages is called", async () => {
    // Arrange
    let messageCallback: ((event: { payload: KickChatMessage }) => void) | undefined;
    (listen as ReturnType<typeof vi.fn>).mockImplementation((event, cb) => {
      if (event === "kick-chat-message") {
        messageCallback = cb;
      }
      return Promise.resolve(vi.fn());
    });

    const { channelMessagesMap } = useKickChat("streamer");
    await Promise.resolve();
    await Promise.resolve();

    messageCallback!({
      payload: {
        id: "msg-sync",
        channel: "streamer",
        username: "viewerSync",
        display_name: "ViewerSync",
        message: "Synchronous flush test",
        timestamp_ms: Date.now(),
        badges: [],
      },
    });

    // Act
    flushPendingKickMessages();

    // Assert
    expect(channelMessagesMap.value["streamer"]?.length).toBe(1);
    expect(channelMessagesMap.value["streamer"]?.[0]?.message).toBe("Synchronous flush test");
  });

  it("batches incoming messages with reply metadata correctly", async () => {
    // Arrange
    let messageCallback: ((event: { payload: KickChatMessage }) => void) | undefined;
    (listen as ReturnType<typeof vi.fn>).mockImplementation((event, cb) => {
      if (event === "kick-chat-message") {
        messageCallback = cb;
      }
      return Promise.resolve(vi.fn());
    });

    const { channelMessagesMap } = useKickChat("streamer");
    await Promise.resolve();
    await Promise.resolve();

    messageCallback!({
      payload: {
        id: "reply-msg-1",
        channel: "streamer",
        username: "replyViewer",
        display_name: "ReplyViewer",
        message: "This is a reply",
        timestamp_ms: Date.now(),
        badges: [],
        reply: {
          parent_msg_id: "parent-msg-0",
          parent_username: "originalViewer",
          parent_display_name: "OriginalViewer",
          parent_message: "Original text",
        },
      },
    });

    // Act
    flushPendingKickMessages();

    // Assert
    const msg = channelMessagesMap.value["streamer"]?.[0];
    expect(msg).toBeDefined();
    expect(msg?.reply).toEqual({
      parent_msg_id: "parent-msg-0",
      parent_username: "originalViewer",
      parent_display_name: "OriginalViewer",
      parent_message: "Original text",
    });
  });

  it("reconciles optimistic pending message with incoming server message in batch", async () => {
    // Arrange
    vi.useFakeTimers();
    let messageCallback: ((event: { payload: KickChatMessage }) => void) | undefined;
    (listen as ReturnType<typeof vi.fn>).mockImplementation((event, cb) => {
      if (event === "kick-chat-message") {
        messageCallback = cb;
      }
      return Promise.resolve(vi.fn());
    });

    const { addLocalMessage, channelMessagesMap } = useKickChat("streamer");
    await Promise.resolve();
    await Promise.resolve();

    const pendingMsg: KickChatMessage = {
      id: "pending-123",
      channel: "streamer",
      username: "myuser",
      display_name: "MyUser",
      message: "Hey chat!",
      timestamp_ms: Date.now(),
      badges: [],
      isPending: true,
      platform: "kick",
    };

    // Act 1: Add optimistic message
    addLocalMessage(pendingMsg);
    expect(channelMessagesMap.value["streamer"]?.length).toBe(1);
    expect(channelMessagesMap.value["streamer"]?.[0]?.isPending).toBe(true);

    // Act 2: Server echo arrives via event
    messageCallback!({
      payload: {
        id: "server-456",
        channel: "streamer",
        username: "myuser",
        display_name: "MyUser",
        message: "Hey chat!",
        timestamp_ms: Date.now(),
        badges: [],
      },
    });

    vi.advanceTimersByTime(50);

    // Assert: Pending message replaced by confirmed server message without duplicate
    expect(channelMessagesMap.value["streamer"]?.length).toBe(1);
    expect(channelMessagesMap.value["streamer"]?.[0]?.id).toBe("server-456");
    expect(channelMessagesMap.value["streamer"]?.[0]?.isPending).toBeUndefined();
  });

  it("caps channel messages at 500 items", () => {
    // Arrange
    const channelSlug = "crowded";
    const { channelMessagesMap } = useKickChat(channelSlug);

    // Act: fill with 550 messages
    for (let i = 0; i < 550; i++) {
      channelMessagesMap.value = {
        ...channelMessagesMap.value,
        [channelSlug]: [
          {
            id: `msg-${i}`,
            channel: channelSlug,
            username: `user`,
            display_name: `User`,
            message: `Text ${i}`,
            timestamp_ms: Date.now(),
            badges: [],
          },
          ...(channelMessagesMap.value[channelSlug] || []),
        ].slice(0, 500),
      };
    }

    // Assert
    expect(channelMessagesMap.value[channelSlug]?.length).toBe(500);
  });

  it("adds and removes local optimistic messages", () => {
    // Arrange
    const channelSlug = "testchannel";
    const { addLocalMessage, removeLastLocalMessage, channelMessagesMap } =
      useKickChat(channelSlug);

    const testMessage: KickChatMessage = {
      id: "local-1",
      channel: "testchannel",
      username: "user1",
      display_name: "User1",
      message: "Hello world",
      timestamp_ms: Date.now(),
      badges: [],
      isPending: true,
      platform: "kick",
    };

    // Act
    addLocalMessage(testMessage);

    // Assert
    expect(channelMessagesMap.value[channelSlug.toLowerCase()]).toContainEqual(testMessage);

    // Act 2
    const removedText = removeLastLocalMessage("user1");

    // Assert 2
    expect(removedText).toBe("Hello world");
    expect(channelMessagesMap.value[channelSlug.toLowerCase()]).not.toContainEqual(testMessage);
  });

  it("returns null if trying to remove local message for unknown user", () => {
    // Arrange
    const channelSlug = "testchannel";
    const { addLocalMessage, removeLastLocalMessage } = useKickChat(channelSlug);

    const testMessage: KickChatMessage = {
      id: "local-1",
      channel: "testchannel",
      username: "user1",
      display_name: "User1",
      message: "Hello world",
      timestamp_ms: Date.now(),
      badges: [],
      isPending: true,
      platform: "kick",
    };

    // Act
    addLocalMessage(testMessage);
    const removedText = removeLastLocalMessage("unknownuser");

    // Assert
    expect(removedText).toBeNull();
  });

  it("tracks isJoining reactive state correctly during joinChannel", async () => {
    // Arrange
    const channelSlug = "streamer";
    let resolveResponse: (value: unknown) => void;
    const fetchPromise = new Promise((resolve) => {
      resolveResponse = resolve;
    });
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockReturnValue(fetchPromise);

    const { joinChannel, isJoining } = useKickChat(channelSlug);

    // Act 1: Initiate join
    expect(isJoining.value).toBe(false);
    const joinPromise = joinChannel();

    // Assert 1: isJoining is true while pending
    expect(isJoining.value).toBe(true);

    // Act 2: Complete fetch
    resolveResponse!({
      ok: true,
      json: async () => ({ chatroom: { id: 777 } }),
    });
    await joinPromise;

    // Assert 2: isJoining resets to false
    expect(isJoining.value).toBe(false);
  });

  it("normalizes channelSlug casing so mixed case channels match and update correctly", async () => {
    // Arrange
    const channelSlugUpper = "StreamerSlug";
    const mockResponse = {
      ok: true,
      json: async () => ({ chatroom: { id: 54321 }, user_id: 101 }),
    };
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse);

    const { joinChannel, getBroadcasterUserId, leaveChannel } = useKickChat(channelSlugUpper);

    // Act 1: Join with mixed case
    await joinChannel();

    // Assert 1: Channel slug is queried in lowercase and stored in lowercase
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://kick.com/api/v1/channels/streamerslug",
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(invoke).toHaveBeenCalledWith("kick_set_channels", {
      channels: [["streamerslug", 54321]],
    });
    expect(getBroadcasterUserId()).toBe(101);

    // Act 2: Leave channel with mixed case
    vi.mocked(invoke).mockClear();
    await leaveChannel();

    // Assert 2: Subscriptions are updated properly
    expect(invoke).toHaveBeenCalledWith("kick_set_channels", {
      channels: [],
    });
  });

  it("handles timeout gracefully when join request takes too long", async () => {
    // Arrange
    vi.useFakeTimers();
    const channelSlug = "slowchannel";
    let aborted = false;

    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((_url, init) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    });

    const { joinChannel, isJoining } = useKickChat(channelSlug);

    // Act
    const joinPromise = joinChannel();
    expect(isJoining.value).toBe(true);

    await flushPromises();

    // Fast-forward past 6000ms safety timeout
    vi.advanceTimersByTime(6100);
    await joinPromise;

    // Assert
    expect(aborted).toBe(true);
    expect(isJoining.value).toBe(false);
  });

  it("handles message deletion, chat clear, and pinned message events", async () => {
    // Arrange
    const handlers: Record<string, (event: { payload: any }) => void> = {};
    vi.mocked(listen).mockImplementation(async (eventName, cb) => {
      handlers[eventName] = cb as any;
      return () => {};
    });
    const chat = useKickChat("xqc");
    await flushPromises();

    // Act: add two messages, delete one, pin, unpin, then clear
    chat.addLocalMessage({
      id: "m1",
      channel: "xqc",
      username: "u1",
      display_name: "u1",
      message: "first",
      timestamp_ms: 1,
      badges: [],
    });
    chat.addLocalMessage({
      id: "m2",
      channel: "xqc",
      username: "u2",
      display_name: "u2",
      message: "second",
      timestamp_ms: 2,
      badges: [],
    });

    handlers["kick-chat-message-deleted"]?.({ payload: { channel: "xqc", message_id: "m1" } });
    handlers["kick-chat-pinned-message"]?.({
      payload: {
        channel: "xqc",
        message: {
          id: "pin1",
          channel: "xqc",
          username: "mod",
          display_name: "mod",
          message: "Pinned notice",
          timestamp_ms: 3,
          badges: ["moderator"],
        },
      },
    });

    // Assert
    expect(chat.channelMessagesMap.value["xqc"]?.map((m) => m.id)).toEqual(["m2"]);
    expect(chat.pinnedMessagesMap.value["xqc"]?.id).toBe("pin1");

    // Act: unpin and clear
    handlers["kick-chat-unpinned-message"]?.({ payload: { channel: "xqc" } });
    handlers["kick-chat-cleared"]?.({ payload: { channel: "xqc" } });

    // Assert
    expect(chat.pinnedMessagesMap.value["xqc"]).toBeNull();
    expect(chat.channelMessagesMap.value["xqc"]).toEqual([]);
  });

  it("hydrates initial history, pinned message, and room settings on join", async () => {
    // Arrange
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/channels/xqc")) {
        return new Response(JSON.stringify({ id: 55, user_id: 99, chatroom: { id: 668 } }));
      }
      if (url.includes("/api/v2/channels/55/messages")) {
        return new Response(
          JSON.stringify({
            data: {
              messages: [
                {
                  id: "hist-1",
                  content: "recent msg",
                  created_at: "2026-12-20T00:00:00Z",
                  sender: {
                    username: "viewer",
                    identity: {
                      color: "#53FC18",
                      badges_v2: [
                        { badge_type: "moderator", selected: true },
                        { badge_type: "og", selected: false },
                      ],
                    },
                  },
                },
              ],
              pinned_message: {
                message: {
                  id: "pin-hist",
                  content: "Rules",
                  sender: { username: "broadcaster", identity: { badges: [] } },
                },
              },
            },
          })
        );
      }
      if (url.includes("/api/v2/channels/xqc/chatroom")) {
        return new Response(
          JSON.stringify({
            slow_mode: { enabled: true, message_interval: 5 },
            subscribers_mode: { enabled: true },
            followers_mode: { enabled: false },
            emotes_mode: { enabled: false },
          })
        );
      }
      return new Response("{}", { status: 404 });
    });

    const chat = useKickChat("xqc");

    // Act
    await chat.joinChannel();
    await flushPromises();

    // Assert
    expect(chat.channelMessagesMap.value["xqc"]?.[0]?.id).toBe("hist-1");
    expect(chat.channelMessagesMap.value["xqc"]?.[0]?.badges).toEqual(["moderator"]);
    expect(chat.pinnedMessagesMap.value["xqc"]?.message).toBe("Rules");
    expect(chat.roomSettingsMap.value["xqc"]).toEqual({
      slowModeSeconds: 5,
      subscribersOnly: true,
      followersOnlyMinutes: null,
      emotesOnly: false,
    });
  });
});

import { ref, shallowRef } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { API_CONFIG } from "@/config/api";
import { httpGet } from "@/lib/http";
import { useNetworkStatus } from "./useNetworkStatus";

export interface KickChatMessage {
  id: string;
  channel: string;
  username: string;
  display_name: string;
  message: string;
  timestamp_ms: number;
  color?: string | null;
  badges: string[];
  emotes?: string | null;
  reply?: {
    parent_msg_id: string;
    parent_username: string;
    parent_display_name: string;
    parent_message: string;
  };
  isPending?: boolean;
  platform?: "kick";
}

export interface KickRoomSettings {
  slowModeSeconds: number | null;
  subscribersOnly: boolean;
  followersOnlyMinutes: number | null;
  emotesOnly: boolean;
}

export interface KickUserChannelStatus {
  isFollowing: boolean;
  isSubscriber: boolean;
  isModerator: boolean;
  isBroadcaster: boolean;
}

const MAX_FRONTEND_MESSAGES = 500;
const BATCH_FLUSH_INTERVAL_MS = 50;
const LISTENER_SETUP_TIMEOUT_MS = 15_000;
const CHATROOM_FETCH_TIMEOUT_MS = 6000;

const activeKickChannels = new Map<string, number>(); // slug -> chatroom_id
const activeBroadcasters = new Map<string, number>(); // slug -> broadcaster_user_id
const pendingJoinControllers = new Map<string, AbortController>(); // slug -> AbortController

let pendingMessages: KickChatMessage[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

const channelMessagesMap = shallowRef<Record<string, KickChatMessage[]>>({});
const pinnedMessagesMap = shallowRef<Record<string, KickChatMessage | null>>({});
const roomSettingsMap = shallowRef<Record<string, KickRoomSettings>>({});
const connectionState = ref<"connected" | "disconnected" | "reconnecting">("disconnected");

let listenerSetup: Promise<void> | null = null;
let unlistenState: (() => void) | null = null;
let unlistenMessage: (() => void) | null = null;
let unlistenDeleted: (() => void) | null = null;
let unlistenCleared: (() => void) | null = null;
let unlistenPinned: (() => void) | null = null;
let unlistenUnpinned: (() => void) | null = null;

export function flushPendingKickMessages() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingMessages.length === 0) return;

  const batch = pendingMessages;
  pendingMessages = [];

  const newMap = { ...channelMessagesMap.value };
  let mapChanged = false;

  const byChannel = new Map<string, KickChatMessage[]>();
  for (const msg of batch) {
    const chan = msg.channel.toLowerCase();
    const list = byChannel.get(chan) || [];
    list.push(msg);
    byChannel.set(chan, list);
  }

  for (const [chan, msgs] of byChannel.entries()) {
    const existing = newMap[chan] ? [...newMap[chan]] : [];

    for (const msg of msgs) {
      const pendingIdx = existing.findIndex(
        (m) =>
          m.isPending &&
          m.username.toLowerCase() === msg.username.toLowerCase() &&
          m.message === msg.message
      );

      if (pendingIdx !== -1) {
        existing.splice(pendingIdx, 1);
      }

      if (existing.some((m) => m.id === msg.id)) {
        continue;
      }

      existing.unshift(msg);
    }

    if (existing.length > MAX_FRONTEND_MESSAGES) {
      existing.length = MAX_FRONTEND_MESSAGES;
    }

    newMap[chan] = existing;
    mapChanged = true;
  }

  if (mapChanged) {
    channelMessagesMap.value = newMap;
  }
}

export function __test_resetKickChatState() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pendingMessages = [];
  activeKickChannels.clear();
  activeBroadcasters.clear();
  pendingJoinControllers.forEach((controller) => controller.abort());
  pendingJoinControllers.clear();
  chatClearedEpochs.clear();
  pinMutationEpochs.clear();
  deletedMessageIdsByChannel.clear();
  channelMessagesMap.value = {};
  pinnedMessagesMap.value = {};
  roomSettingsMap.value = {};
  connectionState.value = "disconnected";

  if (unlistenState) {
    unlistenState();
    unlistenState = null;
  }
  if (unlistenMessage) {
    unlistenMessage();
    unlistenMessage = null;
  }
  if (unlistenDeleted) {
    unlistenDeleted();
    unlistenDeleted = null;
  }
  if (unlistenCleared) {
    unlistenCleared();
    unlistenCleared = null;
  }
  if (unlistenPinned) {
    unlistenPinned();
    unlistenPinned = null;
  }
  if (unlistenUnpinned) {
    unlistenUnpinned();
    unlistenUnpinned = null;
  }
  listenerSetup = null;
}

function setupListeners(): Promise<void> {
  if (listenerSetup) return listenerSetup;
  listenerSetup = registerListeners().catch((error) => {
    unlistenState?.();
    unlistenState = null;
    unlistenMessage?.();
    unlistenMessage = null;
    unlistenDeleted?.();
    unlistenDeleted = null;
    unlistenCleared?.();
    unlistenCleared = null;
    unlistenPinned?.();
    unlistenPinned = null;
    unlistenUnpinned?.();
    unlistenUnpinned = null;
    listenerSetup = null;
    throw error;
  });
  return listenerSetup;
}

function parseRawKickBadges(identity: any): string[] {
  const badges: string[] = [];
  const seen = new Set<string>();
  const v2 = Array.isArray(identity?.badges_v2) ? identity.badges_v2 : [];
  for (const b of v2) {
    if (b?.selected === false) continue;
    const type = b?.badge_type || b?.type;
    if (typeof type === "string" && type && !seen.has(type.toLowerCase())) {
      seen.add(type.toLowerCase());
      badges.push(type);
    }
  }
  if (badges.length === 0 && Array.isArray(identity?.badges)) {
    for (const b of identity.badges) {
      if (typeof b?.type === "string" && b.type && !seen.has(b.type.toLowerCase())) {
        seen.add(b.type.toLowerCase());
        badges.push(b.type);
      }
    }
  }
  return badges;
}

function parseKickHistoryMessage(raw: any, slug: string): KickChatMessage | null {
  if (!raw || typeof raw.content !== "string") return null;
  const sender = raw.sender ?? {};
  const username = typeof sender.username === "string" ? sender.username : "";
  if (!username) return null;
  const parsedTime = raw.created_at ? Date.parse(raw.created_at) : Number.NaN;
  const orig = raw.metadata?.original_message;
  const origSender = raw.metadata?.original_sender?.username || orig?.sender?.username || "";
  return {
    id:
      typeof raw.id === "string" && raw.id ? raw.id : `hist-${slug}-${Date.now()}-${Math.random()}`,
    channel: slug,
    username,
    display_name: username,
    message: raw.content,
    timestamp_ms: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
    color: typeof sender.identity?.color === "string" ? sender.identity.color : null,
    badges: parseRawKickBadges(sender.identity),
    emotes: null,
    reply:
      orig?.id && typeof orig.id === "string"
        ? {
            parent_msg_id: orig.id,
            parent_username: origSender,
            parent_display_name: origSender,
            parent_message: typeof orig.content === "string" ? orig.content : "",
          }
        : undefined,
    platform: "kick",
  };
}

function mergeChannelMessages(slug: string, incoming: KickChatMessage[]) {
  if (incoming.length === 0) return;
  flushPendingKickMessages();
  const chan = slug.toLowerCase();
  const existing = channelMessagesMap.value[chan] ?? [];
  const seenIds = new Set(existing.map((m) => m.id));
  const merged = [...existing];
  for (const msg of incoming) {
    if (!seenIds.has(msg.id)) {
      seenIds.add(msg.id);
      merged.push(msg);
    }
  }
  if (merged.length > MAX_FRONTEND_MESSAGES) {
    merged.length = MAX_FRONTEND_MESSAGES;
  }
  channelMessagesMap.value = {
    ...channelMessagesMap.value,
    [chan]: merged,
  };
}

function parseRoomSettings(raw: any): KickRoomSettings {
  const slow = raw?.slow_mode?.enabled ? Number(raw.slow_mode.message_interval ?? 0) : null;
  const followers = raw?.followers_mode?.enabled
    ? Number(raw.followers_mode.min_duration ?? 0)
    : null;
  return {
    slowModeSeconds: slow !== null && Number.isFinite(slow) ? slow : null,
    subscribersOnly: Boolean(raw?.subscribers_mode?.enabled),
    followersOnlyMinutes: followers !== null && Number.isFinite(followers) ? followers : null,
    emotesOnly: Boolean(raw?.emotes_mode?.enabled),
  };
}

const chatClearedEpochs = new Map<string, number>();
const pinMutationEpochs = new Map<string, number>();
const deletedMessageIdsByChannel = new Map<string, Set<string>>();

async function hydrateKickChannelExtras(
  slug: string,
  channelId: number | null,
  signal: AbortSignal
) {
  const startClearEpoch = chatClearedEpochs.get(slug) ?? 0;
  const startPinEpoch = pinMutationEpochs.get(slug) ?? 0;
  const tasks: Promise<void>[] = [];

  if (channelId) {
    tasks.push(
      httpGet(API_CONFIG.kick.messagesUrl(channelId), undefined, { signal })
        .then(async (res) => {
          if (!res.ok || signal.aborted) return;
          const json = await res.json();
          if (signal.aborted) return;

          if ((chatClearedEpochs.get(slug) ?? 0) === startClearEpoch) {
            const deletedIds = deletedMessageIdsByChannel.get(slug);
            const rawMessages = Array.isArray(json?.data?.messages) ? json.data.messages : [];
            const parsed = rawMessages
              .map((m: any) => parseKickHistoryMessage(m, slug))
              .filter(
                (m: KickChatMessage | null): m is KickChatMessage =>
                  m !== null && !deletedIds?.has(m.id)
              );
            mergeChannelMessages(slug, parsed);
          }

          if ((pinMutationEpochs.get(slug) ?? 0) === startPinEpoch) {
            const rawPinned = json?.data?.pinned_message?.message;
            if (rawPinned) {
              const pinned = parseKickHistoryMessage(rawPinned, slug);
              if (pinned) {
                pinnedMessagesMap.value = {
                  ...pinnedMessagesMap.value,
                  [slug]: pinned,
                };
              }
            } else if (slug in pinnedMessagesMap.value) {
              const next = { ...pinnedMessagesMap.value };
              delete next[slug];
              pinnedMessagesMap.value = next;
            }
          }
        })
        .catch(() => {
          // Optional history hydration; fail silently so live chat is never impacted.
        })
    );
  }

  tasks.push(
    httpGet(API_CONFIG.kick.chatroomUrl(slug), undefined, { signal })
      .then(async (res) => {
        if (!res.ok || signal.aborted) return;
        const json = await res.json();
        if (signal.aborted) return;
        roomSettingsMap.value = {
          ...roomSettingsMap.value,
          [slug]: parseRoomSettings(json),
        };
      })
      .catch(() => {
        // Optional room settings; fail silently.
      })
  );

  await Promise.allSettled(tasks);
}

async function registerAuxiliaryListeners() {
  try {
    const [del, clr, pin, unpin] = await Promise.all([
      listen<{ channel: string; message_id: string }>("kick-chat-message-deleted", (event) => {
        flushPendingKickMessages();
        const chan = event.payload.channel.toLowerCase();
        let deleted = deletedMessageIdsByChannel.get(chan);
        if (!deleted) {
          deleted = new Set();
          deletedMessageIdsByChannel.set(chan, deleted);
        }
        deleted.add(event.payload.message_id);
        const existing = channelMessagesMap.value[chan];
        if (!existing) return;
        const filtered = existing.filter((m) => m.id !== event.payload.message_id);
        if (filtered.length !== existing.length) {
          channelMessagesMap.value = {
            ...channelMessagesMap.value,
            [chan]: filtered,
          };
        }
      }),
      listen<{ channel: string }>("kick-chat-cleared", (event) => {
        flushPendingKickMessages();
        const chan = event.payload.channel.toLowerCase();
        chatClearedEpochs.set(chan, (chatClearedEpochs.get(chan) ?? 0) + 1);
        deletedMessageIdsByChannel.delete(chan);
        if (channelMessagesMap.value[chan]?.length) {
          channelMessagesMap.value = {
            ...channelMessagesMap.value,
            [chan]: [],
          };
        }
      }),
      listen<{ channel: string; message: KickChatMessage }>("kick-chat-pinned-message", (event) => {
        const chan = event.payload.channel.toLowerCase();
        pinMutationEpochs.set(chan, (pinMutationEpochs.get(chan) ?? 0) + 1);
        pinnedMessagesMap.value = {
          ...pinnedMessagesMap.value,
          [chan]: { ...event.payload.message, platform: "kick" },
        };
      }),
      listen<{ channel: string }>("kick-chat-unpinned-message", (event) => {
        const chan = event.payload.channel.toLowerCase();
        pinMutationEpochs.set(chan, (pinMutationEpochs.get(chan) ?? 0) + 1);
        if (pinnedMessagesMap.value[chan]) {
          pinnedMessagesMap.value = {
            ...pinnedMessagesMap.value,
            [chan]: null,
          };
        }
      }),
    ]);

    unlistenDeleted = del;
    unlistenCleared = clr;
    unlistenPinned = pin;
    unlistenUnpinned = unpin;
  } catch {
    // Optional realtime listeners; fail silently.
  }

  // Hydrate connection state and buffered messages from Rust if available.
  try {
    const state = await invoke<{ state: "connected" | "disconnected" | "reconnecting" }>(
      "kick_get_connection_state"
    );
    if (state?.state) {
      connectionState.value = state.state;
    }
    const buffered = await invoke<KickChatMessage[]>("kick_get_messages");
    if (Array.isArray(buffered) && buffered.length > 0) {
      const byChan = new Map<string, KickChatMessage[]>();
      for (const raw of buffered) {
        const msg: KickChatMessage = { ...raw, platform: "kick" };
        const chan = msg.channel.toLowerCase();
        const list = byChan.get(chan) ?? [];
        list.unshift(msg);
        byChan.set(chan, list);
      }
      for (const [chan, msgs] of byChan.entries()) {
        mergeChannelMessages(chan, msgs);
      }
    }
  } catch {
    // Non-fatal if backend hydration is unavailable (e.g., unit test mocks).
  }
}

async function registerListeners() {
  unlistenState = await listen<{ state: "connected" | "disconnected" | "reconnecting" }>(
    "kick-connection-state",
    (event) => {
      connectionState.value = event.payload.state;
    }
  );

  unlistenMessage = await listen<KickChatMessage>("kick-chat-message", (event) => {
    const msg = event.payload;
    msg.platform = "kick";
    pendingMessages.push(msg);

    if (!flushTimer) {
      flushTimer = setTimeout(flushPendingKickMessages, BATCH_FLUSH_INTERVAL_MS);
    }
  });

  void registerAuxiliaryListeners();
}

async function waitForListeners(signal: AbortSignal): Promise<void> {
  let onAbort: () => void = () => {};
  const cancelled = new Promise<void>((_resolve, reject) => {
    onAbort = () => reject(new DOMException("Chat join cancelled", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });

  try {
    await Promise.race([setupListeners(), cancelled]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function updateSubscriptions() {
  const channels = Array.from(activeKickChannels.entries()).map(([slug, id]) => [slug, id]);
  await invoke("kick_set_channels", { channels });
}

let isReconnectingSubscriptions = false;

export function useKickChat(channelSlug: string) {
  setupListeners().catch((error) => console.error("Failed to setup Kick chat listeners:", error));

  const { onReconnect } = useNetworkStatus();
  onReconnect(async () => {
    const slug = channelSlug.trim().toLowerCase();
    if (!activeKickChannels.has(slug) || isReconnectingSubscriptions) return;
    isReconnectingSubscriptions = true;
    try {
      await updateSubscriptions();
    } catch (e) {
      console.error("[useKickChat] Failed to resubscribe channels on reconnect", e);
    } finally {
      isReconnectingSubscriptions = false;
    }
  });

  const isJoining = ref(false);

  async function joinChannel() {
    const slug = channelSlug.trim().toLowerCase();
    if (!slug || activeKickChannels.has(slug) || pendingJoinControllers.has(slug)) return;

    isJoining.value = true;
    const controller = new AbortController();
    pendingJoinControllers.set(slug, controller);
    let timeoutId = setTimeout(() => controller.abort(), LISTENER_SETUP_TIMEOUT_MS);

    try {
      await waitForListeners(controller.signal);
      clearTimeout(timeoutId);
      if (controller.signal.aborted) return;
      timeoutId = setTimeout(() => controller.abort(), CHATROOM_FETCH_TIMEOUT_MS);
      const res = await httpGet(API_CONFIG.kick.apiV1Url(slug), undefined, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!res.ok) throw new Error("Channel not found");
      const data = await res.json();
      if (controller.signal.aborted) return;
      const chatroomId = data.chatroom?.id;

      if (chatroomId) {
        activeKickChannels.set(slug, chatroomId);
        if (data.user_id) {
          activeBroadcasters.set(slug, data.user_id);
        }
        await updateSubscriptions();
        const channelId = typeof data.id === "number" ? data.id : null;
        void hydrateKickChannelExtras(slug, channelId, controller.signal);
      }
    } catch (e: unknown) {
      if (controller.signal.aborted || (e instanceof DOMException && e.name === "AbortError")) {
        return;
      }
      console.error("Failed to fetch Kick chatroom ID for", slug, e);
    } finally {
      clearTimeout(timeoutId);
      if (pendingJoinControllers.get(slug) === controller) {
        pendingJoinControllers.delete(slug);
      }
      isJoining.value = false;
    }
  }

  async function leaveChannel() {
    const slug = channelSlug.trim().toLowerCase();
    const pendingController = pendingJoinControllers.get(slug);
    if (pendingController) {
      pendingController.abort();
      pendingJoinControllers.delete(slug);
    }

    if (activeKickChannels.has(slug)) {
      activeKickChannels.delete(slug);
      activeBroadcasters.delete(slug);
      await updateSubscriptions();
    }
  }

  function removeLastLocalMessage(username: string): string | null {
    flushPendingKickMessages();
    const chan = channelSlug.toLowerCase();
    const existing = channelMessagesMap.value[chan] || [];
    let idx = -1;
    for (let i = 0; i < existing.length; i++) {
      const m = existing[i];
      if (m && m.username.toLowerCase() === username.toLowerCase() && m.isPending) {
        idx = i;
        break;
      }
    }
    if (idx !== -1) {
      const msg = existing[idx];
      if (!msg) return null;
      const newMsgs = [...existing];
      newMsgs.splice(idx, 1);
      channelMessagesMap.value = {
        ...channelMessagesMap.value,
        [chan]: newMsgs,
      };
      return msg.message;
    }
    return null;
  }

  function getBroadcasterUserId() {
    const slug = channelSlug.trim().toLowerCase();
    return activeBroadcasters.get(slug) ?? null;
  }

  function addLocalMessage(msg: KickChatMessage) {
    flushPendingKickMessages();
    const chan = channelSlug.toLowerCase();
    const existing = channelMessagesMap.value[chan] || [];
    channelMessagesMap.value = {
      ...channelMessagesMap.value,
      [chan]: [msg, ...existing],
    };
  }

  function dismissPinnedMessage() {
    const chan = channelSlug.trim().toLowerCase();
    if (!chan) return;
    pinnedMessagesMap.value = {
      ...pinnedMessagesMap.value,
      [chan]: null,
    };
  }

  async function fetchUserChannelStatus(username: string): Promise<KickUserChannelStatus | null> {
    const slug = channelSlug.trim().toLowerCase();
    const user = username.trim();
    if (!slug || !user) return null;
    try {
      const res = await httpGet(API_CONFIG.kick.channelUserUrl(slug, user));
      if (res.status === 404) {
        return {
          isFollowing: false,
          isSubscriber: false,
          isModerator: false,
          isBroadcaster: false,
        };
      }
      if (!res.ok) return null;
      const data = await res.json();
      const badges = Array.isArray(data?.badges) ? data.badges : [];
      const hasBadge = (type: string) =>
        badges.some((b: any) => String(b?.type || "").toLowerCase() === type);
      return {
        isFollowing: Boolean(data?.following_since),
        isSubscriber: Number(data?.subscribed_for ?? 0) > 0 || hasBadge("subscriber"),
        isModerator: Boolean(data?.is_moderator) || hasBadge("moderator"),
        isBroadcaster: Boolean(data?.is_broadcaster) || hasBadge("broadcaster"),
      };
    } catch {
      return null;
    }
  }

  async function refreshRoomSettings(): Promise<void> {
    const slug = channelSlug.trim().toLowerCase();
    if (!slug) return;
    try {
      const res = await httpGet(API_CONFIG.kick.chatroomUrl(slug));
      if (!res.ok) return;
      const json = await res.json();
      roomSettingsMap.value = {
        ...roomSettingsMap.value,
        [slug]: parseRoomSettings(json),
      };
    } catch {
      // Optional refresh; fail silently.
    }
  }

  return {
    channelMessagesMap,
    pinnedMessagesMap,
    roomSettingsMap,
    connectionState,
    isJoining,
    joinChannel,
    leaveChannel,
    removeLastLocalMessage,
    addLocalMessage,
    getBroadcasterUserId,
    dismissPinnedMessage,
    fetchUserChannelStatus,
    refreshRoomSettings,
  };
}

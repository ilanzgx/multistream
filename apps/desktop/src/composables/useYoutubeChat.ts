import { ref, shallowRef, computed } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useNetworkStatus } from "./useNetworkStatus";
import type { EmoteData } from "./useEmotes";

export interface YouTubeEmotePayload {
  code: string;
  emojiId: string;
  url: string;
  isChannel: boolean;
}

export type YouTubeMessageRun =
  | { type: "text"; content: string }
  | { type: "emote"; code: string; url: string };

export interface YouTubeMessageMeta {
  kind: "superchat" | "membership" | "supersticker" | string;
  amount?: string;
  header?: string;
}

export interface YouTubeChatMessage {
  id: string;
  channel: string;
  username: string;
  display_name: string;
  message: string;
  timestamp_ms: number;
  color?: string | null;
  badges: string[];
  emotes?: string | null;
  runs?: YouTubeMessageRun[];
  youtube_meta?: YouTubeMessageMeta;
  isPending?: boolean;
  platform?: "youtube";
}

export type YouTubeConnectionState = "connected" | "disconnected" | "reconnecting" | "disabled";

export interface YouTubeChatRestriction {
  channel: string;
  restricted: boolean;
  mode?: "subscribers_only" | "members_only" | "restricted" | string;
  detail?: string;
}

export interface YouTubeTickerItem {
  id: string;
  channel: string;
  kind: "superchat" | "supersticker" | "membership" | string;
  author: string;
  avatarUrl?: string;
  amount: string;
  message: string;
  runs: YouTubeMessageRun[];
  durationSec: number;
  fullDurationSec: number;
  accentColor: string;
  receivedAtMs: number;
}

const MAX_FRONTEND_MESSAGES = 500;
const BATCH_FLUSH_INTERVAL_MS = 50;

const activeYoutubeChannels = new Set<string>();
let pendingMessages: YouTubeChatMessage[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

const channelMessagesMap = shallowRef<Record<string, YouTubeChatMessage[]>>({});
const connectionStateMap = ref<Record<string, YouTubeConnectionState>>({});
const restrictionMap = ref<Record<string, YouTubeChatRestriction>>({});
const tickerItemsMap = ref<Record<string, YouTubeTickerItem[]>>({});
const emotesMap = shallowRef<Record<string, Map<string, EmoteData>>>({});

let listenerSetup: Promise<void> | null = null;
let unlistenState: (() => void) | null = null;
let unlistenMessage: (() => void) | null = null;
let unlistenRestriction: (() => void) | null = null;
let unlistenTicker: (() => void) | null = null;
let unlistenEmotes: (() => void) | null = null;

export function flushPendingYoutubeMessages() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingMessages.length === 0) return;

  const batch = pendingMessages;
  pendingMessages = [];

  const newMap = { ...channelMessagesMap.value };
  let mapChanged = false;

  const byChannel = new Map<string, YouTubeChatMessage[]>();
  for (const msg of batch) {
    const chan = msg.channel;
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

      if (!existing.some((m) => m.id === msg.id)) {
        existing.unshift(msg);
      }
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

export function __test_resetYoutubeChatState() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pendingMessages = [];
  activeYoutubeChannels.clear();
  channelMessagesMap.value = {};
  connectionStateMap.value = {};
  restrictionMap.value = {};
  tickerItemsMap.value = {};
  emotesMap.value = {};

  unlistenState?.();
  unlistenState = null;
  unlistenMessage?.();
  unlistenMessage = null;
  unlistenRestriction?.();
  unlistenRestriction = null;
  unlistenTicker?.();
  unlistenTicker = null;
  unlistenEmotes?.();
  unlistenEmotes = null;
  listenerSetup = null;
}

function setupListeners(): Promise<void> {
  if (listenerSetup) return listenerSetup;
  listenerSetup = registerListeners().catch((error) => {
    unlistenState?.();
    unlistenState = null;
    unlistenMessage?.();
    unlistenMessage = null;
    unlistenRestriction?.();
    unlistenRestriction = null;
    unlistenTicker?.();
    unlistenTicker = null;
    unlistenEmotes?.();
    unlistenEmotes = null;
    listenerSetup = null;
    throw error;
  });
  return listenerSetup;
}

async function registerListeners() {
  unlistenState = await listen<{ channel: string; state: YouTubeConnectionState }>(
    "youtube-connection-state",
    (event) => {
      connectionStateMap.value = {
        ...connectionStateMap.value,
        [event.payload.channel]: event.payload.state,
      };
    }
  );

  unlistenMessage = await listen<YouTubeChatMessage>("youtube-chat-message", (event) => {
    const msg = event.payload;
    msg.platform = "youtube";
    pendingMessages.push(msg);

    if (!flushTimer) {
      flushTimer = setTimeout(flushPendingYoutubeMessages, BATCH_FLUSH_INTERVAL_MS);
    }
  });

  unlistenRestriction = await listen<YouTubeChatRestriction>(
    "youtube-chat-restriction",
    (event) => {
      restrictionMap.value = {
        ...restrictionMap.value,
        [event.payload.channel]: event.payload,
      };
    }
  );

  unlistenTicker = await listen<YouTubeTickerItem>("youtube-ticker-item", (event) => {
    const item = event.payload;
    const existing = tickerItemsMap.value[item.channel] || [];
    if (existing.some((t) => t.id === item.id)) return;
    tickerItemsMap.value = {
      ...tickerItemsMap.value,
      [item.channel]: [item, ...existing].slice(0, 20),
    };
  });

  unlistenEmotes = await listen<{ channel: string; emotes: YouTubeEmotePayload[] }>(
    "youtube-emotes",
    (event) => {
      const dict = new Map<string, EmoteData>();
      for (const emote of event.payload.emotes) {
        dict.set(emote.code, {
          url: emote.url,
          provider: emote.isChannel ? "channel" : "global",
        });
      }
      emotesMap.value = {
        ...emotesMap.value,
        [event.payload.channel]: dict,
      };
    }
  );
}

let subscriptionSyncPromise: Promise<void> = Promise.resolve();

async function updateSubscriptions() {
  const snapshot = Array.from(activeYoutubeChannels);
  subscriptionSyncPromise = subscriptionSyncPromise
    .catch(() => {})
    .then(() => invoke<void>("youtube_set_channels", { channels: snapshot }));
  await subscriptionSyncPromise;
}

let isReconnectingSubscriptions = false;

export function useYoutubeChat(videoId: string) {
  const cleanVideoId = videoId.trim();

  setupListeners().catch((error) =>
    console.error("Failed to setup YouTube chat listeners:", error)
  );

  const { onReconnect } = useNetworkStatus();
  onReconnect(async () => {
    if (!activeYoutubeChannels.has(cleanVideoId) || isReconnectingSubscriptions) return;
    isReconnectingSubscriptions = true;
    try {
      await updateSubscriptions();
    } catch (e) {
      console.error("[useYoutubeChat] Failed to resubscribe channels on reconnect", e);
    } finally {
      isReconnectingSubscriptions = false;
    }
  });

  const isJoining = ref(false);
  const connectionState = computed<YouTubeConnectionState>(
    () => connectionStateMap.value[cleanVideoId] ?? "disconnected"
  );
  const restriction = computed<YouTubeChatRestriction | null>(
    () => restrictionMap.value[cleanVideoId] ?? null
  );
  const tickerItems = computed<YouTubeTickerItem[]>(() => tickerItemsMap.value[cleanVideoId] ?? []);
  const channelEmotes = computed<Map<string, EmoteData>>(
    () => emotesMap.value[cleanVideoId] ?? new Map()
  );

  function pruneExpiredTickerItems(nowMs = Date.now()) {
    const existing = tickerItemsMap.value[cleanVideoId];
    if (!existing || existing.length === 0) return;
    const active = existing.filter((item) => item.receivedAtMs + item.durationSec * 1000 > nowMs);
    if (active.length !== existing.length) {
      tickerItemsMap.value = {
        ...tickerItemsMap.value,
        [cleanVideoId]: active,
      };
    }
  }

  async function joinChannel() {
    if (!cleanVideoId || activeYoutubeChannels.has(cleanVideoId)) return;

    isJoining.value = true;
    try {
      await setupListeners();
      activeYoutubeChannels.add(cleanVideoId);
      await updateSubscriptions();
    } catch (e) {
      activeYoutubeChannels.delete(cleanVideoId);
      console.error("Failed to join YouTube chat for", cleanVideoId, e);
    } finally {
      isJoining.value = false;
    }
  }

  async function leaveChannel() {
    if (activeYoutubeChannels.has(cleanVideoId)) {
      activeYoutubeChannels.delete(cleanVideoId);
      await updateSubscriptions();
    }
  }

  function addLocalMessage(msg: YouTubeChatMessage) {
    flushPendingYoutubeMessages();
    const existing = channelMessagesMap.value[cleanVideoId] || [];
    channelMessagesMap.value = {
      ...channelMessagesMap.value,
      [cleanVideoId]: [msg, ...existing],
    };
  }

  function removeLastLocalMessage(username: string): string | null {
    flushPendingYoutubeMessages();
    const existing = channelMessagesMap.value[cleanVideoId] || [];
    const idx = existing.findIndex(
      (m) => m && m.username.toLowerCase() === username.toLowerCase() && m.isPending
    );
    if (idx !== -1) {
      const msg = existing[idx];
      if (!msg) return null;
      const newMsgs = [...existing];
      newMsgs.splice(idx, 1);
      channelMessagesMap.value = {
        ...channelMessagesMap.value,
        [cleanVideoId]: newMsgs,
      };
      return msg.message;
    }
    return null;
  }

  return {
    channelMessagesMap,
    connectionState,
    restriction,
    tickerItems,
    channelEmotes,
    isJoining,
    joinChannel,
    leaveChannel,
    addLocalMessage,
    removeLastLocalMessage,
    pruneExpiredTickerItems,
  };
}

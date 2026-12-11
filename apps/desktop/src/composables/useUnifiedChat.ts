import { ref, shallowRef, computed, watch, watchEffect, onScopeDispose, reactive } from "vue";
import { createSharedComposable } from "@vueuse/core";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn, type Event } from "@tauri-apps/api/event";
import { isTauri } from "./useUpdater";
import { useStreams, type Platform } from "./useStreams";
import { useTwitchAuth } from "./useTwitchAuth";
import { useLiveStatus } from "./useLiveStatus";
import type { YouTubeMessageMeta, YouTubeMessageRun } from "./useYoutubeChat";
import { API_CONFIG } from "@/config/api";
import { isYouTubeVideoId, youtubeStatusKey } from "@/lib/youtubeStatus";

export const UNIFIED_CHAT_ID = "__unified_twitch__";
const MAX_FRONTEND_MESSAGES = 1_000;

export interface UnifiedChatMessage {
  id: string;
  channel: string;
  username: string;
  display_name: string;
  message: string;
  timestamp_ms: number;
  color: string | null;
  badges: string[];
  emotes: string | null;
  reply?: {
    parent_msg_id: string;
    parent_username: string;
    parent_display_name: string;
    parent_message: string;
  };
  custom_reward_id?: string;
  msg_id?: string;
  platform?: "twitch" | "kick" | "youtube";
  runs?: YouTubeMessageRun[];
  youtube_meta?: YouTubeMessageMeta;
  isPending?: boolean;
}

export type ConnectionState = "connected" | "reconnecting" | "disconnected";

function chatChannelKey(platform: Platform, channel: string): string {
  return `${platform}:${platform === "youtube" ? channel : channel.toLowerCase()}`;
}

interface ConnectionStateEvent {
  state: ConnectionState;
}

interface YouTubeChannelMetadata {
  displayName?: string;
  handle?: string;
  avatarUrl?: string;
}

const CHANNEL_PALETTE = [
  "#FF0055", // Neon Pink
  "#00FFCC", // Cyan
  "#FF9900", // Bright Orange
  "#CCFF00", // Lime Yellow
  "#0066FF", // Electric Blue
  "#FF33FF", // Magenta
  "#33FF00", // Neon Green
  "#FF3300", // Bright Red
  "#B366FF", // Bright Purple
  "#00E5FF", // Cyan variant
  "#FFD700", // Gold
  "#FF0099", // Hot Pink
  "#00FFAA", // Mint Green
  "#FF6600", // Vivid Orange
  "#7B61FF", // Blurple
] as const;

const _useUnifiedChat = () => {
  const messages = shallowRef<UnifiedChatMessage[]>([]);
  const channelMessagesMap = shallowRef<Record<string, UnifiedChatMessage[]>>({});
  const connectionState = ref<ConnectionState>("disconnected");
  const channelAvatars = reactive<Record<string, string>>({});
  const youtubeChannelMetadata = reactive<Record<string, YouTubeChannelMetadata>>({});
  const { streams } = useStreams();
  const { authenticated } = useTwitchAuth();
  const { statuses, getStatus } = useLiveStatus();

  const activeChatChannels = computed(
    () =>
      new Set(
        streams.value
          .filter(({ platform }) => platform !== "custom")
          .map(({ platform, channel }) => chatChannelKey(platform, channel))
      )
  );
  const messagesForActiveTab = computed(() => {
    const channels = activeChatChannels.value;
    return messages.value.filter(({ platform, channel }) =>
      channels.has(chatChannelKey(platform ?? "twitch", channel))
    );
  });

  const assignedColors = new Map<string, string>();

  function channelColor(channel: string): string {
    const lowerChannel = channel.toLowerCase();
    if (assignedColors.has(lowerChannel)) {
      return assignedColors.get(lowerChannel)!;
    }

    const usedColors = new Set(assignedColors.values());
    const available = CHANNEL_PALETTE.filter((c) => !usedColors.has(c));

    let hash = 0;
    for (let i = 0; i < lowerChannel.length; i++) {
      hash = lowerChannel.charCodeAt(i) + ((hash << 5) - hash);
    }
    hash ^= hash >>> 16;
    hash ^= hash >>> 8;
    hash ^= hash >>> 3;
    const absHash = Math.abs(hash);

    let chosenColor: string;
    if (available.length > 0) {
      chosenColor = available[absHash % available.length]!;
    } else {
      chosenColor = CHANNEL_PALETTE[absHash % CHANNEL_PALETTE.length]!;
    }

    assignedColors.set(lowerChannel, chosenColor);
    return chosenColor;
  }

  const twitchChannels = computed(() =>
    streams.value.filter((s) => s.platform === "twitch").map((s) => s.channel.toLowerCase())
  );

  const kickChannels = computed(() =>
    streams.value.filter((s) => s.platform === "kick").map((s) => s.channel.toLowerCase())
  );

  let disposed = false;
  const optimisticTimers = new Set<ReturnType<typeof setTimeout>>();
  let unlistenTwitchError: UnlistenFn | null = null;
  let unlistenMessage: UnlistenFn | null = null;
  let unlistenKickMessage: UnlistenFn | null = null;
  let unlistenYoutubeMessage: UnlistenFn | null = null;
  let unlistenState: UnlistenFn | null = null;
  let unlistenAuthExpired: UnlistenFn | null = null;

  async function hydrateMessages() {
    if (!isTauri()) return;
    try {
      const existing = await invoke<UnifiedChatMessage[]>("twitch_get_messages");
      existing.forEach((m) => (m.platform = "twitch"));
      messages.value = existing.slice(-MAX_FRONTEND_MESSAGES).toReversed();
    } catch {
      messages.value = [];
    }
  }

  let subscriptionGeneration = 0;
  let initialization: Promise<void> | null = null;

  function ensureInitialized(): Promise<void> {
    if (!initialization) {
      initialization = init().catch((error) => {
        initialization = null;
        throw error;
      });
    }
    return initialization;
  }

  async function syncChannels(channels: string[]) {
    const generation = ++subscriptionGeneration;
    if (!isTauri() || !authenticated.value) return;
    try {
      await ensureInitialized();
      if (disposed || !authenticated.value || generation !== subscriptionGeneration) return;
      await invoke("twitch_set_channels", { channels });
    } catch (e) {
      console.error("[useUnifiedChat] failed to sync channels", e);
    }
  }

  function removeLocalMessage(id: string, channel: string) {
    messages.value = messages.value.filter((message) => message.id !== id);
    const key = channel.toLowerCase();
    channelMessagesMap.value = {
      ...channelMessagesMap.value,
      [key]: (channelMessagesMap.value[key] || []).filter((message) => message.id !== id),
    };
  }

  async function sendMessage(
    channel: string,
    text: string,
    replyParentMsgId?: string,
    optimistic?: UnifiedChatMessage
  ) {
    if (!isTauri() || !authenticated.value) {
      if (optimistic) throw new Error("Not authenticated to send Twitch messages");
      return;
    }
    try {
      if (optimistic) {
        const key = channel.toLowerCase();
        messages.value = [optimistic, ...messages.value].slice(0, MAX_FRONTEND_MESSAGES);
        channelMessagesMap.value = {
          ...channelMessagesMap.value,
          [key]: [optimistic, ...(channelMessagesMap.value[key] || [])].slice(
            0,
            MAX_FRONTEND_MESSAGES
          ),
        };
      }
      await invoke("twitch_send_message", {
        channel,
        text,
        replyParentMsgId,
        ...(optimistic && { localMessageId: optimistic.id }),
      });
      if (optimistic && !disposed) {
        const timer = setTimeout(() => {
          optimisticTimers.delete(timer);
          const settle = (message: UnifiedChatMessage) =>
            message.id === optimistic.id ? { ...message, isPending: false } : message;
          messages.value = messages.value.map(settle);
          const key = channel.toLowerCase();
          channelMessagesMap.value = {
            ...channelMessagesMap.value,
            [key]: (channelMessagesMap.value[key] || []).map(settle),
          };
        }, 1000);
        optimisticTimers.add(timer);
      }
    } catch (e) {
      if (optimistic) removeLocalMessage(optimistic.id, channel);
      console.error("[useUnifiedChat] failed to send Twitch message", e);
      throw e;
    }
  }

  async function sendKickMessage(channelSlug: string, text: string, replyToMessageId?: string) {
    if (!isTauri()) return;
    try {
      const res = await fetch(API_CONFIG.kick.apiV1Url(channelSlug));
      if (!res.ok) throw new Error(`Channel fetch failed: ${res.status}`);
      const data = await res.json();
      const userId = data.user_id;

      await invoke("kick_send_message", {
        broadcasterUserId: userId,
        message: text,
        replyToMessageId: replyToMessageId ?? null,
      });
    } catch (e) {
      console.error("[useUnifiedChat] failed to send Kick message", e);
      throw e;
    }
  }

  async function init() {
    if (!isTauri()) return;

    const registered: UnlistenFn[] = [];
    let completed = false;
    async function register<T>(name: string, callback: (event: Event<T>) => void) {
      const unlisten = await listen<T>(name, callback);
      registered.push(unlisten);
      return unlisten;
    }

    try {
      let pendingMessages: UnifiedChatMessage[] = [];
      let flushTimer: any = null;

      const state = await invoke<{ state: ConnectionState }>("twitch_get_connection_state").catch(
        () => ({ state: "disconnected" as ConnectionState })
      );
      connectionState.value = state.state;

      await hydrateMessages();

      const localUnlistenMessage = await register<UnifiedChatMessage>(
        "unified-chat-message",
        (event) => {
          const msg = event.payload;
          msg.platform = "twitch";

          if (msg.id.startsWith("local-")) {
            msg.isPending = true;
            setTimeout(() => {
              const idx = messages.value.findIndex((m) => m && m.id === msg.id);
              if (idx !== -1) {
                const newMsgs = [...messages.value];
                newMsgs[idx] = { ...newMsgs[idx], isPending: false } as UnifiedChatMessage;
                messages.value = newMsgs;
              }

              const chan = msg.channel.toLowerCase();
              const cArr = channelMessagesMap.value[chan];
              if (cArr) {
                const cIdx = cArr.findIndex((m) => m && m.id === msg.id);
                if (cIdx !== -1) {
                  const newMap = { ...channelMessagesMap.value };
                  const newArr = [...cArr];
                  newArr[cIdx] = { ...newArr[cIdx], isPending: false } as UnifiedChatMessage;
                  newMap[chan] = newArr;
                  channelMessagesMap.value = newMap;
                }
              }
            }, 1000);
          }

          pendingMessages.push(msg);
          if (!flushTimer) {
            flushTimer = setTimeout(() => {
              if (pendingMessages.length > 0) {
                const reversedPending = pendingMessages.toReversed();
                const newMsgs = [...reversedPending, ...messages.value];
                if (newMsgs.length > MAX_FRONTEND_MESSAGES) {
                  newMsgs.length = MAX_FRONTEND_MESSAGES;
                }
                messages.value = newMsgs;

                const newMap = { ...channelMessagesMap.value };
                let mapChanged = false;
                const byChannel = pendingMessages.reduce(
                  (acc, msg) => {
                    const chan = msg.channel.toLowerCase();
                    if (!acc[chan]) acc[chan] = [];
                    acc[chan].push(msg);
                    return acc;
                  },
                  {} as Record<string, UnifiedChatMessage[]>
                );

                for (const [chan, msgs] of Object.entries(byChannel)) {
                  const updated = [...msgs.toReversed(), ...(newMap[chan] || [])];
                  if (updated.length > MAX_FRONTEND_MESSAGES) {
                    updated.length = MAX_FRONTEND_MESSAGES;
                  }
                  newMap[chan] = updated;
                  mapChanged = true;
                }

                if (mapChanged) {
                  channelMessagesMap.value = newMap;
                }

                pendingMessages = [];
              }
              flushTimer = null;
            }, 50);
          }
        }
      );

      const localUnlistenKickMessage = await register<UnifiedChatMessage>(
        "kick-chat-message",
        (event) => {
          const msg = event.payload;
          msg.platform = "kick";

          if (msg.id.startsWith("local-")) {
            msg.isPending = true;
            setTimeout(() => {
              const idx = messages.value.findIndex((m) => m && m.id === msg.id);
              if (idx !== -1) {
                const newMsgs = [...messages.value];
                newMsgs[idx] = { ...newMsgs[idx], isPending: false } as UnifiedChatMessage;
                messages.value = newMsgs;
              }

              const chan = msg.channel.toLowerCase();
              const cArr = channelMessagesMap.value[chan];
              if (cArr) {
                const cIdx = cArr.findIndex((m) => m && m.id === msg.id);
                if (cIdx !== -1) {
                  const newMap = { ...channelMessagesMap.value };
                  const newArr = [...cArr];
                  newArr[cIdx] = { ...newArr[cIdx], isPending: false } as UnifiedChatMessage;
                  newMap[chan] = newArr;
                  channelMessagesMap.value = newMap;
                }
              }
            }, 1000);
          } else {
            const pendingIdx = messages.value.findIndex(
              (m) =>
                m.isPending &&
                m.platform === "kick" &&
                m.channel === msg.channel &&
                m.username.toLowerCase() === msg.username.toLowerCase() &&
                m.message === msg.message
            );
            if (pendingIdx !== -1) {
              const newMsgs = [...messages.value];
              newMsgs.splice(pendingIdx, 1);
              messages.value = newMsgs;
            }

            const chan = msg.channel.toLowerCase();
            const cArr = channelMessagesMap.value[chan];
            if (cArr) {
              const pendingCIdx = cArr.findIndex(
                (m) =>
                  m.isPending &&
                  m.platform === "kick" &&
                  m.username.toLowerCase() === msg.username.toLowerCase() &&
                  m.message === msg.message
              );
              if (pendingCIdx !== -1) {
                const newMap = { ...channelMessagesMap.value };
                const newArr = [...cArr];
                newArr.splice(pendingCIdx, 1);
                newMap[chan] = newArr;
                channelMessagesMap.value = newMap;
              }
            }
          }

          pendingMessages.push(msg);
          if (!flushTimer) {
            flushTimer = setTimeout(() => {
              if (pendingMessages.length > 0) {
                const reversedPending = pendingMessages.toReversed();
                const newMsgs = [...reversedPending, ...messages.value];
                if (newMsgs.length > MAX_FRONTEND_MESSAGES) {
                  newMsgs.length = MAX_FRONTEND_MESSAGES;
                }
                messages.value = newMsgs;

                const newMap = { ...channelMessagesMap.value };
                let mapChanged = false;
                const byChannel = pendingMessages.reduce(
                  (acc, msg) => {
                    const chan = msg.channel.toLowerCase();
                    if (!acc[chan]) acc[chan] = [];
                    acc[chan].push(msg);
                    return acc;
                  },
                  {} as Record<string, UnifiedChatMessage[]>
                );

                for (const [chan, msgs] of Object.entries(byChannel)) {
                  const updated = [...msgs.toReversed(), ...(newMap[chan] || [])];
                  if (updated.length > MAX_FRONTEND_MESSAGES) {
                    updated.length = MAX_FRONTEND_MESSAGES;
                  }
                  newMap[chan] = updated;
                  mapChanged = true;
                }

                if (mapChanged) {
                  channelMessagesMap.value = newMap;
                }

                pendingMessages = [];
              }
              flushTimer = null;
            }, 50);
          }
        }
      );

      const localUnlistenYoutubeMessage = await register<UnifiedChatMessage>(
        "youtube-chat-message",
        (event) => {
          const msg = event.payload;
          msg.platform = "youtube";
          const isSameMessage = (message: UnifiedChatMessage) =>
            message.platform === "youtube" &&
            message.channel === msg.channel &&
            message.id === msg.id;
          if (pendingMessages.some(isSameMessage) || messages.value.some(isSameMessage)) return;
          pendingMessages.push(msg);

          if (!flushTimer) {
            flushTimer = setTimeout(() => {
              if (pendingMessages.length > 0) {
                const reversedPending = pendingMessages.toReversed();
                const newMsgs = [...reversedPending, ...messages.value];
                if (newMsgs.length > MAX_FRONTEND_MESSAGES) {
                  newMsgs.length = MAX_FRONTEND_MESSAGES;
                }
                messages.value = newMsgs;
                pendingMessages = [];
              }
              flushTimer = null;
            }, 50);
          }
        }
      );

      const localUnlistenState = await register<ConnectionStateEvent>(
        "twitch-connection-state",
        (event) => {
          connectionState.value = event.payload.state;
        }
      );

      const localUnlistenAuthExpired = await register("twitch-auth-expired", () => {
        connectionState.value = "disconnected";
      });

      const localUnlistenTwitchError = await register<{
        channel: string;
        localMessageId?: string | null;
      }>("twitch-chat-error", ({ payload }) => {
        if (payload.localMessageId) removeLocalMessage(payload.localMessageId, payload.channel);
      });

      if (disposed) {
        localUnlistenTwitchError();
        localUnlistenMessage();
        localUnlistenKickMessage();
        localUnlistenYoutubeMessage();
        localUnlistenState();
        localUnlistenAuthExpired();
      } else {
        unlistenTwitchError = localUnlistenTwitchError;
        unlistenMessage = localUnlistenMessage;
        unlistenKickMessage = localUnlistenKickMessage;
        unlistenYoutubeMessage = localUnlistenYoutubeMessage;
        unlistenState = localUnlistenState;
        unlistenAuthExpired = localUnlistenAuthExpired;
      }
      completed = true;
    } finally {
      if (!completed) registered.forEach((unlisten) => unlisten());
    }
  }

  if (isTauri()) ensureInitialized().catch(console.error);

  watch(
    twitchChannels,
    (channels) => {
      syncChannels(channels);
      channels.forEach(async (channel) => {
        if (!channelAvatars[channel]) {
          try {
            const res = await fetch(API_CONFIG.decapi.twitchAvatarUrl(channel));
            if (res.ok) {
              const url = await res.text();
              if (url.startsWith("http")) {
                channelAvatars[channel] = url.trim();
              }
            }
          } catch (e) {
            console.error(`[useUnifiedChat] Failed to fetch avatar for ${channel}`, e);
          }
        }
      });
    },
    { deep: true, immediate: true }
  );

  watch(
    kickChannels,
    (channels) => {
      channels.forEach(async (channel) => {
        if (!channelAvatars[channel]) {
          try {
            const res = await fetch(API_CONFIG.kick.apiV2Url(channel));
            if (res.ok) {
              const data = await res.json();
              if (data?.user?.profile_pic) {
                channelAvatars[channel] = data.user.profile_pic;
              }
            }
          } catch (e) {
            console.error(`[useUnifiedChat] Failed to fetch avatar for Kick channel ${channel}`, e);
          }
        }
      });
    },
    { deep: true, immediate: true }
  );

  watchEffect(() => {
    for (const stream of streams.value) {
      if (stream.platform !== "youtube") continue;

      const { channel } = stream;
      const previous = youtubeChannelMetadata[channel];
      const isVideoId = isYouTubeVideoId(channel);
      const status = isVideoId
        ? statuses.value[youtubeStatusKey(channel)]
        : getStatus(channel, "youtube");
      const handle =
        status?.handle || stream.handle || previous?.handle || (isVideoId ? undefined : channel);
      const channelStatus =
        isVideoId && handle ? getStatus(`@${handle.replace(/^@+/, "")}`, "youtube") : null;
      const displayName = [
        status?.displayName,
        channelStatus?.displayName,
        previous?.displayName,
        stream.displayName,
      ].find((name) => name && (!isVideoId || name !== channel));
      const avatarUrl = status?.avatarUrl || channelStatus?.avatarUrl || previous?.avatarUrl;

      if (
        displayName !== previous?.displayName ||
        handle !== previous?.handle ||
        avatarUrl !== previous?.avatarUrl
      ) {
        youtubeChannelMetadata[channel] = { displayName, handle, avatarUrl };
      }
    }
  });

  onScopeDispose(() => {
    disposed = true;
    optimisticTimers.forEach((timer) => clearTimeout(timer));
    optimisticTimers.clear();
    unlistenTwitchError?.();
    unlistenMessage?.();
    unlistenKickMessage?.();
    unlistenYoutubeMessage?.();
    unlistenState?.();
    unlistenAuthExpired?.();
  });

  watch(authenticated, () => {
    syncChannels(twitchChannels.value);
  });

  function removeLastLocalMessage(channel: string, currentUsername: string): string | null {
    let lastIdx = -1;
    for (let i = 0; i < messages.value.length; i++) {
      const m = messages.value[i];
      if (
        m &&
        m.channel === channel &&
        m.username.toLowerCase() === currentUsername.toLowerCase() &&
        m.isPending === true &&
        m.platform === "twitch"
      ) {
        lastIdx = i;
        break;
      }
    }

    if (lastIdx !== -1) {
      const newMsgs = [...messages.value];
      const removed = newMsgs.splice(lastIdx, 1)[0];
      if (removed) {
        messages.value = newMsgs;

        const chan = channel.toLowerCase();
        const cArr = channelMessagesMap.value[chan];
        if (cArr) {
          const cIdx = cArr.findIndex((m) => m && m.id === removed.id);
          if (cIdx !== -1) {
            const newMap = { ...channelMessagesMap.value };
            const newArr = [...cArr];
            newArr.splice(cIdx, 1);
            newMap[chan] = newArr;
            channelMessagesMap.value = newMap;
          }
        }

        return removed.message;
      }
    }
    return null;
  }

  function removeLastLocalKickMessage(channel: string, currentUsername: string): string | null {
    let lastIdx = -1;
    for (let i = 0; i < messages.value.length; i++) {
      const m = messages.value[i];
      if (
        m &&
        m.channel.toLowerCase() === channel.toLowerCase() &&
        m.username.toLowerCase() === currentUsername.toLowerCase() &&
        m.isPending === true &&
        m.platform === "kick"
      ) {
        lastIdx = i;
        break;
      }
    }

    if (lastIdx !== -1) {
      const newMsgs = [...messages.value];
      const removed = newMsgs.splice(lastIdx, 1)[0];
      if (removed) {
        messages.value = newMsgs;

        const chan = channel.toLowerCase();
        const cArr = channelMessagesMap.value[chan];
        if (cArr) {
          const cIdx = cArr.findIndex((m) => m && m.id === removed.id);
          if (cIdx !== -1) {
            const newMap = { ...channelMessagesMap.value };
            const newArr = [...cArr];
            newArr.splice(cIdx, 1);
            newMap[chan] = newArr;
            channelMessagesMap.value = newMap;
          }
        }

        return removed.message;
      }
    }
    return null;
  }

  return {
    messages,
    messagesForActiveTab,
    channelMessagesMap,
    connectionState,
    channelColor,
    channelAvatars,
    youtubeChannelMetadata,
    twitchChannels,
    kickChannels,
    ensureInitialized,
    sendMessage,
    sendKickMessage,
    removeLastLocalMessage,
    removeLastLocalKickMessage,
  };
};

export const useUnifiedChat = createSharedComposable(_useUnifiedChat);

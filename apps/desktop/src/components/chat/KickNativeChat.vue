<script lang="ts" setup>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from "vue";
import { Send, WifiOff, RefreshCw, ArrowDown, CornerDownRight, X, Pin, Lock } from "@lucide/vue";
import {
  useKickChat,
  type KickChatMessage,
  type KickUserChannelStatus,
} from "@/composables/useKickChat";
import { useEmotes } from "@/composables/useEmotes";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import ChatRichInput from "./ChatRichInput.vue";
import UnifiedChatMessage from "./UnifiedChatMessage.vue";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "@/composables/useToast";
import { useKickAuth } from "@/composables/useKickAuth";
import { useI18n, I18nT } from "vue-i18n";
import { KickIcon } from "@/components/icons";
import { useNetworkStatus } from "@/composables/useNetworkStatus";
import LoginPrompt from "./LoginPrompt.vue";
import { API_CONFIG } from "@/config/api";
import { httpGet } from "@/lib/http";

const props = defineProps<{ channel: string }>();

const {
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
} = useKickChat(props.channel);
const { username, authenticated, loading: authLoading } = useKickAuth();
const { encodeKickMessage, getEmoteDictionary, loadChannelEmotes } = useEmotes();
const { t } = useI18n();
const { isOnline } = useNetworkStatus();

function openAuthModal() {
  window.dispatchEvent(new CustomEvent("multistream-show-dialog", { detail: "kick-auth" }));
}

const channelMessages = computed(() => channelMessagesMap.value[props.channel.toLowerCase()] || []);
const pinnedMessage = computed(() => pinnedMessagesMap.value[props.channel.toLowerCase()] || null);
const roomSettings = computed(() => roomSettingsMap.value[props.channel.toLowerCase()] || null);
const userChannelStatus = ref<KickUserChannelStatus | null>(null);
const isRefreshingRestriction = ref(false);

async function refreshRestriction() {
  const user = username.value;
  if (!authenticated.value || !user || isRefreshingRestriction.value) return;
  isRefreshingRestriction.value = true;
  try {
    const [, status] = await Promise.all([refreshRoomSettings(), fetchUserChannelStatus(user)]);
    if (username.value === user) {
      userChannelStatus.value = status;
    }
  } finally {
    isRefreshingRestriction.value = false;
  }
}

watch(
  [authenticated, username],
  async ([isAuth, user]) => {
    if (!isAuth || !user) {
      userChannelStatus.value = null;
      return;
    }
    const status = await fetchUserChannelStatus(user);
    if (username.value === user) {
      userChannelStatus.value = status;
    }
  },
  { immediate: true }
);

const chatRestriction = computed<{ title: string; hint: string } | null>(() => {
  const s = roomSettings.value;
  const u = userChannelStatus.value;
  if (!s || !u || u.isModerator || u.isBroadcaster) return null;
  if (s.subscribersOnly && !u.isSubscriber) {
    return {
      title: t("chat.kick.roomModes.subscribersOnlyTitle"),
      hint: t("chat.kick.roomModes.subscribersOnlyHint"),
    };
  }
  if (s.followersOnlyMinutes !== null && !u.isFollowing) {
    return {
      title: t("chat.kick.roomModes.followersOnlyTitle"),
      hint: t("chat.kick.roomModes.followersOnlyHint"),
    };
  }
  return null;
});

const channelEmotes = computed(() => getEmoteDictionary(props.channel, "kick"));

const activeReply = ref<KickChatMessage | null>(null);

function startReply(msg: any) {
  activeReply.value = msg as KickChatMessage;
  nextTick(() => {
    inputRef.value?.focus();
  });
}

function cancelReply() {
  activeReply.value = null;
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === "Escape" && activeReply.value) {
    cancelReply();
  }
}

async function sendKickMessage(channel: string, message: string, replyTo?: KickChatMessage) {
  const pendingId = `pending-${Date.now()}`;
  const encodedMessage = encodeKickMessage(message, channel);

  addLocalMessage({
    id: pendingId,
    channel,
    username: username.value || t("chat.you"),
    display_name: username.value || t("chat.you"),
    message: encodedMessage,
    timestamp_ms: Date.now(),
    badges: [],
    reply: replyTo
      ? {
          parent_msg_id: replyTo.id,
          parent_username: replyTo.username,
          parent_display_name: replyTo.display_name,
          parent_message: replyTo.message,
        }
      : undefined,
    isPending: true,
    platform: "kick",
  });

  try {
    let broadcaster_user_id = getBroadcasterUserId();
    if (!broadcaster_user_id) {
      const res = await httpGet(API_CONFIG.kick.apiV1Url(channel.trim().toLowerCase()));
      if (!res.ok) throw new Error("Channel not found");
      const data = await res.json();
      broadcaster_user_id = data.user_id;
    }

    await invoke("kick_send_message", {
      broadcasterUserId: broadcaster_user_id,
      message: encodedMessage,
      replyToMessageId: replyTo?.id ?? null,
    });
  } catch (error) {
    removeLastLocalMessage(username.value || t("chat.you"));
    throw error;
  }
}

const newMessage = ref("");
const isSending = ref(false);
const inputRef = ref<InstanceType<typeof ChatRichInput> | null>(null);
let draftRevision = 0;

watch(
  [newMessage, activeReply],
  () => {
    draftRevision++;
  },
  { flush: "sync" }
);

function handleMention(username: string) {
  const tag = `@${username} `;
  if (!newMessage.value.includes(`@${username}`)) {
    if (!newMessage.value) {
      newMessage.value = tag;
    } else if (newMessage.value.endsWith(" ")) {
      newMessage.value += tag;
    } else {
      newMessage.value += " " + tag;
    }
  }
  nextTick(() => {
    inputRef.value?.focus();
  });
}

const scrollContainer = ref<HTMLElement | null>(null);
const isScrolledUp = ref(false);

function handleScroll() {
  if (scrollContainer.value) {
    isScrolledUp.value = Math.abs(scrollContainer.value.scrollTop) > 50;
  }
}

function scrollToBottom() {
  if (scrollContainer.value) {
    scrollContainer.value.scrollTop = 0;
    isScrolledUp.value = false;
  }
}

async function handleSend() {
  const text = newMessage.value.trim();
  if (!text || isSending.value) return;

  const reply = activeReply.value;
  const draftText = newMessage.value;
  newMessage.value = "";
  activeReply.value = null;
  const sentRevision = draftRevision;

  isSending.value = true;
  try {
    await sendKickMessage(props.channel, text, reply ?? undefined);
  } catch (error) {
    console.error("Failed to send message", error);
    if (draftRevision === sentRevision) {
      newMessage.value = draftText;
      activeReply.value = reply;
    }
    toast.error(typeof error === "string" ? error : t("chat.sendError"), {
      position: "bottom-right",
    });
  } finally {
    isSending.value = false;
  }
}

onMounted(() => {
  joinChannel().catch((e) => console.error("Failed to join Kick channel", e));
  loadChannelEmotes(props.channel).catch((e) =>
    console.error("Failed to load Kick channel emotes", e)
  );
});

onUnmounted(() => {
  leaveChannel().catch(console.error);
});
</script>

<template>
  <div class="flex flex-col h-full bg-[#0f1115] relative">
    <Transition name="fade">
      <div
        v-if="isJoining && channelMessages.length === 0"
        class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-[#0f1115] p-6"
      >
        <KickIcon :size="48" :style="{ color: '#53FC18' }" class="opacity-30" />
        <div class="flex flex-col gap-2 w-full">
          <Skeleton class="h-2.5 w-3/4 mx-auto bg-white/5 rounded" />
          <Skeleton class="h-2.5 w-1/2 mx-auto bg-white/5 rounded" />
          <Skeleton class="h-2.5 w-2/3 mx-auto bg-white/5 rounded" />
        </div>
      </div>
    </Transition>

    <div
      v-if="!isOnline"
      role="status"
      class="flex items-center gap-2 px-3 py-1.5 bg-[#14161a] border-b border-[#2a2d33] text-zinc-400 text-[11px] font-medium shrink-0"
    >
      <WifiOff class="w-3 h-3 text-zinc-500" />
      <span>{{ t("network.offline") }}</span>
    </div>

    <div
      v-else-if="connectionState === 'reconnecting'"
      class="flex items-center gap-2 px-3 py-1.5 bg-yellow-500/10 border-b border-yellow-500/20 text-yellow-400 text-[11px] font-medium shrink-0"
    >
      <RefreshCw class="w-3 h-3 animate-spin" />
      {{ t("chat.unified.reconnecting") }}
    </div>

    <!-- Pinned message banner -->
    <div
      v-if="pinnedMessage"
      data-testid="kick-pinned-banner"
      class="flex items-center gap-2 px-3 py-1.5 bg-[#14161a] border-b border-[#2a2d33] text-[11px] text-gray-300 shrink-0 min-w-0"
    >
      <Pin class="w-3 h-3 text-[#53fc18] shrink-0" aria-hidden="true" />
      <span class="font-medium text-white shrink-0">{{ pinnedMessage.display_name }}:</span>
      <span class="truncate text-gray-400 min-w-0 flex-1" :title="pinnedMessage.message">
        {{ pinnedMessage.message }}
      </span>
      <button
        type="button"
        class="shrink-0 text-gray-500 hover:text-gray-200 transition-colors cursor-pointer"
        :aria-label="t('common.close')"
        @click="dismissPinnedMessage"
      >
        <X class="w-3 h-3" aria-hidden="true" />
      </button>
    </div>

    <div
      v-if="!isJoining && connectionState === 'disconnected' && channelMessages.length === 0"
      class="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <WifiOff class="w-8 h-8 text-gray-600" />
      <p class="text-sm text-gray-400">{{ t("chat.unified.disconnected") }}</p>
    </div>

    <div v-else class="flex-1 relative min-h-0">
      <div
        ref="scrollContainer"
        class="absolute inset-0 overflow-y-auto overflow-x-hidden custom-scrollbar py-1 flex flex-col-reverse"
        @scroll="handleScroll"
      >
        <UnifiedChatMessage
          v-for="msg in channelMessages"
          :key="msg.id"
          :message="msg"
          :is-pending="msg.isPending"
          :channel-color="'#53fc18'"
          :current-username="username"
          compact
          can-reply
          can-mention
          @reply="startReply"
          @mention="handleMention"
        />
      </div>

      <Transition name="fade">
        <div v-if="isScrolledUp" class="absolute bottom-4 left-1/2 -translate-x-1/2 z-20">
          <Button
            variant="secondary"
            size="sm"
            class="bg-[#1f232b]/95 hover:bg-[#2a2d33] text-gray-200 border border-white/10 shadow-lg rounded-full px-4 flex items-center gap-2 font-medium backdrop-blur-sm"
            @click="scrollToBottom"
          >
            {{ t("chat.resume") }}
            <ArrowDown class="w-4 h-4" />
          </Button>
        </div>
      </Transition>
    </div>

    <!-- Message Input Area, Restriction Prompt, or Login Prompt -->
    <LoginPrompt
      v-if="!authenticated"
      platform="kick"
      :loading="authLoading"
      @connect="openAuthModal"
    />

    <div
      v-else-if="chatRestriction"
      role="status"
      data-testid="kick-room-modes"
      class="bg-[#14161a] border-t border-[#2a2d33] p-3 flex items-center justify-between gap-2.5 shrink-0"
    >
      <div class="flex items-center gap-2.5 overflow-hidden min-w-0">
        <div
          class="w-8 h-8 rounded-lg bg-[#1e2127] border border-[#2a2d33] flex items-center justify-center shrink-0"
        >
          <Lock class="w-3.5 h-3.5 text-gray-400" aria-hidden="true" />
        </div>
        <div class="flex flex-col overflow-hidden leading-tight min-w-0">
          <span class="font-medium text-gray-200 text-xs truncate">
            {{ chatRestriction.title }}
          </span>
          <span class="text-gray-400 text-[10px] leading-snug mt-0.5" :title="chatRestriction.hint">
            {{ chatRestriction.hint }}
          </span>
        </div>
      </div>
      <button
        type="button"
        :disabled="isRefreshingRestriction"
        :aria-label="t('common.refresh')"
        :title="t('common.refresh')"
        class="w-7 h-7 rounded-md bg-[#1e2127] hover:bg-[#2a2d33] border border-[#2a2d33] text-gray-400 hover:text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50"
        @click="refreshRestriction"
      >
        <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': isRefreshingRestriction }" />
      </button>
    </div>

    <div v-else class="p-3 border-t border-[#2a2d33] bg-[#0f1115] shrink-0">
      <!-- Active Reply Preview Bar -->
      <div
        v-if="activeReply"
        class="flex items-center gap-2 mb-2 px-2 py-1 rounded bg-[#14161a] border border-[#2a2d33] text-[11px] text-gray-400 min-w-0"
        data-testid="chat-reply-bar"
      >
        <CornerDownRight class="w-3 h-3 shrink-0" />
        <I18nT keypath="chat.replyingTo" tag="span" class="shrink-0">
          <template #name>
            <span class="text-white font-medium">{{ activeReply.display_name }}</span>
          </template>
        </I18nT>
        <span class="truncate text-gray-500">{{ activeReply.message }}</span>
        <button
          type="button"
          class="ml-auto shrink-0 text-gray-500 hover:text-gray-200 transition-colors"
          :aria-label="t('chat.cancelReply')"
          :title="t('chat.cancelReply')"
          data-testid="chat-reply-cancel"
          @click="cancelReply"
        >
          <X class="w-3.5 h-3.5" />
        </button>
      </div>

      <form class="flex items-end gap-2" @submit.prevent="handleSend" @keydown="handleKeydown">
        <ChatRichInput
          ref="inputRef"
          v-model="newMessage"
          :emotes="channelEmotes"
          :placeholder="!isOnline ? t('network.offline') : t('chat.sendPlaceholder')"
          :disabled="!isOnline || connectionState !== 'connected' || isSending"
          class="focus:ring-[#53fc18]"
          @submit="handleSend"
        />
        <Button
          type="submit"
          size="icon"
          :aria-label="t('chat.sendPlaceholder')"
          class="shrink-0 h-9.5 w-9.5 bg-[#53fc18] hover:bg-[#6afc35] text-[#0f1115] disabled:opacity-50"
          :disabled="
            !isOnline || !newMessage.trim() || connectionState !== 'connected' || isSending
          "
        >
          <Send class="w-4 h-4" />
        </Button>
      </form>
    </div>
  </div>
</template>

<style scoped>
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: #2a2d33;
  border-radius: 4px;
}
.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: #3a3f4b;
}
.fade-leave-active {
  transition: opacity 0.4s ease;
}
.fade-leave-to {
  opacity: 0;
}
</style>

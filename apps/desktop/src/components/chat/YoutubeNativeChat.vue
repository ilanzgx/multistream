<script lang="ts" setup>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from "vue";
import {
  canPublish,
  handleWriteThrottle,
  reserveSend,
  writesBlocked,
} from "@/lib/youtubeSendGuard";
import { Send, WifiOff, RefreshCw, ArrowDown, MessageSquareOff, Lock } from "@lucide/vue";
import { useYoutubeChat } from "@/composables/useYoutubeChat";
import { useYoutubeAuth } from "@/composables/useYoutubeAuth";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import UnifiedChatMessage from "./UnifiedChatMessage.vue";
import ChatRichInput from "./ChatRichInput.vue";
import LoginPrompt from "./LoginPrompt.vue";
import YoutubeSuperChatTicker from "./YoutubeSuperChatTicker.vue";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "@/composables/useToast";
import { useI18n } from "vue-i18n";
import { YoutubeIcon } from "@/components/icons";
import { useNetworkStatus } from "@/composables/useNetworkStatus";

const MAX_YOUTUBE_MESSAGE_LENGTH = 200;

const props = defineProps<{ channel: string }>();
const videoId = props.channel.trim();

const {
  channelMessagesMap,
  connectionState,
  restriction,
  tickerItems,
  channelEmotes,
  isJoining,
  joinChannel,
  leaveChannel,
  removeLocalMessage,
  addLocalMessage,
  sendMessage,
  pruneExpiredTickerItems,
} = useYoutubeChat(videoId);

const isSubscribing = ref(false);
const hasSubscribedJustNow = ref(false);

const restrictionTitle = computed(() => {
  const mode = restriction.value?.mode;
  if (mode === "subscribers_only") return t("chat.youtube.subscribersOnlyTitle");
  if (mode === "members_only") return t("chat.youtube.membersOnlyTitle");
  return t("chat.youtube.restrictedTitle");
});

const restrictionHint = computed(() => {
  if (hasSubscribedJustNow.value && restriction.value?.mode === "subscribers_only") {
    return t("chat.youtube.subscribedWaitHint");
  }
  if (restriction.value?.detail) return restriction.value.detail;
  const mode = restriction.value?.mode;
  if (mode === "subscribers_only") return t("chat.youtube.subscribersOnlyHint");
  if (mode === "members_only") return t("chat.youtube.membersOnlyHint");
  return t("chat.youtube.restrictedHint");
});

async function handleSubscribe() {
  if (
    writesBlocked.value ||
    !authenticated.value ||
    !isOnline.value ||
    isSubscribing.value ||
    hasSubscribedJustNow.value
  )
    return;
  const subscriptionRevision = revision.value;
  isSubscribing.value = true;
  try {
    await invoke("youtube_subscribe_channel", { videoId });
    if (revision.value !== subscriptionRevision) return;
    hasSubscribedJustNow.value = true;
    toast.success(t("chat.youtube.subscribedSuccess"), { position: "bottom-right" });
  } catch (error) {
    if (handleWriteThrottle(error) || revision.value !== subscriptionRevision) return;
    console.error("Failed to subscribe to YouTube channel", error);
    toast.error(typeof error === "string" ? error : t("chat.sendError"), {
      position: "bottom-right",
    });
  } finally {
    if (revision.value === subscriptionRevision) isSubscribing.value = false;
  }
}
const { username, authenticated, revision, loading: authLoading } = useYoutubeAuth();
watch(
  revision,
  () => {
    isSubscribing.value = false;
    hasSubscribedJustNow.value = false;
  },
  { flush: "sync" }
);
const { t } = useI18n();
const { isOnline } = useNetworkStatus();

function openAuthModal() {
  window.dispatchEvent(new CustomEvent("multistream-show-dialog", { detail: "youtube-auth" }));
}

const channelMessages = computed(() => channelMessagesMap.value[videoId] || []);

const newMessage = ref("");
const isSending = ref(false);
const inputRef = ref<InstanceType<typeof ChatRichInput> | null>(null);

const draft = computed(() => newMessage.value.trim());
const charCount = computed(() => Array.from(draft.value).length);
const isOverLimit = computed(() => charCount.value > MAX_YOUTUBE_MESSAGE_LENGTH);

const canType = computed(
  () =>
    authenticated.value &&
    isOnline.value &&
    connectionState.value === "connected" &&
    !restriction.value?.restricted &&
    !isSending.value
);
const canSend = computed(
  () =>
    canType.value && Boolean(draft.value) && !isOverLimit.value && canPublish(videoId, draft.value)
);

function handleMention(targetUsername: string) {
  const tag = `@${targetUsername} `;
  if (!newMessage.value.includes(`@${targetUsername}`)) {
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
  if (!canSend.value || !reserveSend(videoId, draft.value)) return;
  const text = draft.value;

  const sender = username.value || t("chat.you");
  const pendingId = `local-yt-${Date.now()}`;

  addLocalMessage({
    id: pendingId,
    channel: videoId,
    username: sender,
    display_name: sender,
    message: text,
    timestamp_ms: Date.now(),
    badges: [],
    runs: [{ type: "text", content: text }],
    isPending: true,
    platform: "youtube",
  });

  newMessage.value = "";
  isSending.value = true;

  try {
    await sendMessage(pendingId, text);
  } catch (error) {
    const restored = removeLocalMessage(pendingId);
    if (restored && !newMessage.value) {
      newMessage.value = restored;
    }
    if (handleWriteThrottle(error)) return;
    console.error("Failed to send YouTube message", error);
    toast.error(typeof error === "string" ? error : t("chat.sendError"), {
      position: "bottom-right",
    });
  } finally {
    isSending.value = false;
  }
}

onMounted(() => {
  joinChannel().catch((e) => console.error("Failed to join YouTube channel", e));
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
        <YoutubeIcon :size="48" :style="{ color: '#FF0000' }" class="opacity-30" />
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
      <WifiOff class="w-3 h-3 text-zinc-500" aria-hidden="true" />
      <span>{{ t("network.offline") }}</span>
    </div>

    <div
      v-else-if="connectionState === 'reconnecting'"
      class="flex items-center gap-2 px-3 py-1.5 bg-yellow-500/10 border-b border-yellow-500/20 text-yellow-400 text-[11px] font-medium shrink-0"
    >
      <RefreshCw class="w-3 h-3 animate-spin" aria-hidden="true" />
      {{ t("chat.unified.reconnecting") }}
    </div>

    <YoutubeSuperChatTicker
      v-if="tickerItems.length > 0 && connectionState !== 'disabled'"
      :items="tickerItems"
      @prune="pruneExpiredTickerItems"
    />

    <div
      v-if="connectionState === 'disabled'"
      class="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <MessageSquareOff class="w-8 h-8 text-gray-600" aria-hidden="true" />
      <p class="text-sm text-gray-400">{{ t("chat.youtube.disabled") }}</p>
    </div>

    <div
      v-else-if="!isJoining && connectionState === 'disconnected' && channelMessages.length === 0"
      class="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <WifiOff class="w-8 h-8 text-gray-600" aria-hidden="true" />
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
          :channel-color="'#FF0000'"
          :current-username="username"
          compact
          can-mention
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
            <ArrowDown class="w-4 h-4" aria-hidden="true" />
          </Button>
        </div>
      </Transition>
    </div>

    <template v-if="connectionState !== 'disabled'">
      <LoginPrompt
        v-if="!authenticated"
        platform="youtube"
        :loading="authLoading"
        @connect="openAuthModal"
      />

      <div
        v-else-if="restriction?.restricted"
        role="status"
        class="bg-[#14161a] border-t border-[#2a2d33] p-3 flex items-center justify-between gap-2.5 shrink-0"
      >
        <div class="flex items-center gap-2.5 overflow-hidden min-w-0">
          <div
            class="w-8 h-8 rounded-lg bg-[#1e2127] border border-[#2a2d33] flex items-center justify-center shrink-0"
          >
            <Lock class="w-4 h-4 text-gray-400" aria-hidden="true" />
          </div>
          <div class="flex flex-col overflow-hidden leading-tight min-w-0">
            <span class="font-medium text-gray-200 text-xs truncate">
              {{ restrictionTitle }}
            </span>
            <span class="text-gray-400 text-[10px] leading-snug mt-0.5" :title="restrictionHint">
              {{ restrictionHint }}
            </span>
          </div>
        </div>
        <button
          v-if="restriction.mode === 'subscribers_only' && !hasSubscribedJustNow"
          type="button"
          class="h-7 px-3 rounded-full bg-[#f1f1f1] hover:bg-[#d9d9d9] active:scale-[0.98] text-[#0f0f0f] text-[11px] font-medium shrink-0 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          :disabled="!isOnline || isSubscribing || writesBlocked"
          @click="handleSubscribe"
        >
          {{ t("chat.youtube.subscribeButton") }}
        </button>
      </div>

      <div v-else class="p-3 border-t border-[#2a2d33] bg-[#0f1115] shrink-0">
        <form class="flex items-end gap-2" @submit.prevent="handleSend">
          <ChatRichInput
            ref="inputRef"
            v-model="newMessage"
            :emotes="channelEmotes"
            channel-emotes-only
            :placeholder="!isOnline ? t('network.offline') : t('chat.sendPlaceholder')"
            :disabled="!canType"
            class="focus:ring-[#FF0000]"
            @submit="handleSend"
          />
          <Button
            type="submit"
            size="icon"
            :aria-label="t('chat.sendPlaceholder')"
            class="shrink-0 h-9.5 w-9.5 bg-[#FF0000] hover:bg-[#e60000] text-white disabled:opacity-50"
            :disabled="!canSend"
          >
            <Send class="w-4 h-4" aria-hidden="true" />
          </Button>
        </form>
        <div
          v-if="charCount >= 160"
          class="text-right text-[10px] tabular-nums mt-1 select-none"
          :class="isOverLimit ? 'text-red-400 font-medium' : 'text-gray-500'"
        >
          {{ t("chat.youtube.charLimit", { count: charCount, max: MAX_YOUTUBE_MESSAGE_LENGTH }) }}
        </div>
      </div>
    </template>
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

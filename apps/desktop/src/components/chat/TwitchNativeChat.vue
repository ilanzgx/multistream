<script lang="ts" setup>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from "vue";
import { Send, WifiOff, RefreshCw, ArrowDown, X, CornerDownRight } from "@lucide/vue";
import {
  useUnifiedChat,
  type UnifiedChatMessage as ChatMessage,
} from "@/composables/useUnifiedChat";
import { useEmotes } from "@/composables/useEmotes";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import ChatRichInput from "./ChatRichInput.vue";
import UnifiedChatMessage from "./UnifiedChatMessage.vue";
import { isTauri } from "@/composables/useUpdater";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { toast } from "@/composables/useToast";
import { useTwitchAuth } from "@/composables/useTwitchAuth";
import { useI18n, I18nT } from "vue-i18n";
import { TwitchIcon } from "@/components/icons";
import { useNetworkStatus } from "@/composables/useNetworkStatus";

const props = defineProps<{ channel: string }>();

const {
  channelMessagesMap,
  connectionState,
  channelColor,
  channelAvatars,
  ensureInitialized,
  sendMessage,
} = useUnifiedChat();
const { authenticated, username } = useTwitchAuth();
const { t } = useI18n();
const { getEmoteDictionary, loadChannelEmotes } = useEmotes();
const { isOnline } = useNetworkStatus();

const channelMessages = computed(() => channelMessagesMap.value[props.channel.toLowerCase()] || []);

const channelEmotes = computed(() => getEmoteDictionary(props.channel, "twitch"));

const newMessage = ref("");
const isSending = ref(false);
const isListeningForErrors = ref(false);
const canSend = computed(
  () =>
    authenticated.value &&
    isOnline.value &&
    connectionState.value === "connected" &&
    !isSending.value &&
    isListeningForErrors.value
);
const activeReply = ref<ChatMessage | null>(null);
let draftRevision = 0;
let pendingDraft: { id: string; text: string; reply: ChatMessage | null; revision: number } | null =
  null;

watch(
  [newMessage, activeReply],
  () => {
    draftRevision++;
  },
  { flush: "sync" }
);

function restoreDraft(id: string) {
  const draft = pendingDraft;
  if (draft?.id !== id) return;
  pendingDraft = null;
  if (draft.revision === draftRevision) {
    newMessage.value = draft.text;
    activeReply.value = draft.reply;
  }
}
const isInitializing = ref(true);
const inputRef = ref<InstanceType<typeof ChatRichInput> | null>(null);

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
  const author = username.value;
  if (!text || !author || !canSend.value) return;

  const id = `local-${crypto.randomUUID()}`;
  const reply = activeReply.value;
  const draft = { id, text: newMessage.value, reply, revision: draftRevision };
  newMessage.value = "";
  activeReply.value = null;
  draft.revision = draftRevision;
  pendingDraft = draft;
  isSending.value = true;

  try {
    await sendMessage(props.channel, text, reply?.id, {
      id,
      channel: props.channel,
      username: author,
      display_name: author,
      message: text,
      timestamp_ms: Date.now(),
      color: null,
      badges: [],
      emotes: null,
      platform: "twitch",
      isPending: true,
      reply: reply
        ? {
            parent_msg_id: reply.id,
            parent_username: reply.username,
            parent_display_name: reply.display_name,
            parent_message: reply.message,
          }
        : undefined,
    });
  } catch {
    restoreDraft(id);
    toast.error(t("chat.sendError"), { position: "bottom-right" });
  } finally {
    isSending.value = false;
  }
}

function startReply(msg: any) {
  activeReply.value = msg as ChatMessage;
  nextTick(() => {
    inputRef.value?.focus();
  });
}

function cancelReply() {
  activeReply.value = null;
}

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

let isDisposed = false;
let unlistenError: UnlistenFn | null = null;
let initTimer: ReturnType<typeof setTimeout> | null = null;
let listenerRetry: ReturnType<typeof setTimeout> | undefined;

async function registerErrorListener() {
  if (!isTauri()) return;
  try {
    await ensureInitialized();
    if (isDisposed) return;
    const unlisten = await listen<{
      channel: string;
      message: string;
      localMessageId?: string | null;
    }>("twitch-chat-error", ({ payload }) => {
      if (payload.channel.toLowerCase() === props.channel.toLowerCase()) {
        if (payload.localMessageId) restoreDraft(payload.localMessageId);
        toast.error(payload.message, { position: "bottom-right" });
      }
    });

    if (isDisposed) {
      unlisten();
    } else {
      unlistenError = unlisten;
      isListeningForErrors.value = true;
    }
  } catch (e) {
    if (isDisposed) return;
    console.error("Failed to setup twitch-chat-error listener", e);
    listenerRetry = setTimeout(registerErrorListener, 1000);
  }
}

onMounted(() => {
  void loadChannelEmotes(props.channel).catch((error) => {
    console.error("Failed to load Twitch channel emotes", error);
  });
  void registerErrorListener();
  initTimer = setTimeout(() => {
    isInitializing.value = false;
  }, 800);
});

onUnmounted(() => {
  isDisposed = true;
  clearTimeout(listenerRetry);
  pendingDraft = null;
  if (initTimer) {
    clearTimeout(initTimer);
    initTimer = null;
  }
  if (unlistenError) {
    unlistenError();
    unlistenError = null;
  }
});
</script>

<template>
  <div class="flex flex-col h-full bg-[#0f1115] relative">
    <Transition name="fade">
      <div
        v-if="isInitializing"
        class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-[#0f1115] p-6"
      >
        <TwitchIcon :size="48" :style="{ color: '#9146FF' }" class="opacity-30" />
        <div class="flex flex-col gap-2 w-full">
          <Skeleton class="h-2.5 w-3/4 mx-auto bg-white/5 rounded" />
          <Skeleton class="h-2.5 w-1/2 mx-auto bg-white/5 rounded" />
          <Skeleton class="h-2.5 w-2/3 mx-auto bg-white/5 rounded" />
        </div>
      </div>
    </Transition>

    <div
      v-if="!isOnline"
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

    <div
      v-if="connectionState === 'disconnected' && channelMessages.length === 0"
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
          :channel-color="channelColor(msg.channel)"
          :channel-avatar="channelAvatars[msg.channel]"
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

    <!-- Message Input Area -->
    <div class="p-3 border-t border-[#2a2d33] bg-[#0f1115] shrink-0">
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
      <form class="flex items-end gap-2" @submit.prevent="handleSend" @keydown.esc="cancelReply">
        <ChatRichInput
          ref="inputRef"
          v-model="newMessage"
          :emotes="channelEmotes"
          :placeholder="!isOnline ? t('network.offline') : t('chat.sendPlaceholder')"
          :disabled="!canSend"
          class="focus:ring-[#9146FF]"
          @submit="handleSend"
        />
        <Button
          type="submit"
          size="icon"
          :aria-label="t('chat.sendPlaceholder')"
          class="shrink-0 h-9.5 w-9.5 bg-[#9146FF] hover:bg-[#a970ff] text-white disabled:opacity-50"
          :disabled="!canSend || !newMessage.trim()"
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

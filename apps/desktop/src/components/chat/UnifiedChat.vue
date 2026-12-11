<script lang="ts" setup>
import { watch, computed, ref, onMounted } from "vue";
import { WifiOff, RefreshCw, ArrowDown } from "@lucide/vue";
import { useUnifiedChatState } from "@/composables/useUnifiedChatState";
import { useUnifiedChat } from "@/composables/useUnifiedChat";
import { useTwitchAuth } from "@/composables/useTwitchAuth";
import { useEmotes } from "@/composables/useEmotes";
import { useStreams } from "@/composables/useStreams";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import UnifiedChatMessage from "./UnifiedChatMessage.vue";
import { useI18n } from "vue-i18n";
import { TwitchIcon, KickIcon, YoutubeIcon } from "../icons";
import LoginPrompt from "./LoginPrompt.vue";
import { useNetworkStatus } from "@/composables/useNetworkStatus";

const {
  messagesForActiveTab,
  connectionState,
  channelColor,
  channelAvatars,
  youtubeChannelMetadata,
  twitchChannels,
} = useUnifiedChat();
const { streams } = useStreams();
const { loading: authLoading } = useTwitchAuth();
const { t } = useI18n();
const { loadChannelEmotes } = useEmotes();
const { unifiedChatState } = useUnifiedChatState();
const { isOnline } = useNetworkStatus();

function openAuthModal() {
  window.dispatchEvent(new CustomEvent("multistream-show-dialog", { detail: "twitch-auth" }));
}

const isInitializing = ref(true);

const hasTwitch = computed(() => streams.value.some((s) => s.platform === "twitch"));
const hasKick = computed(() => streams.value.some((s) => s.platform === "kick"));
const hasYoutube = computed(() => streams.value.some((s) => s.platform === "youtube"));

const skeletonIcons = computed(() => {
  const icons = [];
  if (hasTwitch.value) icons.push({ key: "twitch", component: TwitchIcon, color: "#9146FF" });
  if (hasKick.value) icons.push({ key: "kick", component: KickIcon, color: "#53FC18" });
  if (hasYoutube.value) icons.push({ key: "youtube", component: YoutubeIcon, color: "#FF0000" });
  if (icons.length >= 2) return icons;
  if (icons.length === 1) {
    const only = icons[0]!;
    return [
      { ...only, key: `${only.key}-1` },
      { ...only, key: `${only.key}-2` },
    ];
  }
  return [
    { key: "twitch-1", component: TwitchIcon, color: "#9146FF" },
    { key: "twitch-2", component: TwitchIcon, color: "#9146FF" },
  ];
});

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

watch(
  twitchChannels,
  (channels) => {
    channels.forEach((channel) => loadChannelEmotes(channel));
  },
  { immediate: true, deep: true }
);

onMounted(() => {
  setTimeout(() => {
    isInitializing.value = false;
  }, 800);
});
</script>

<template>
  <div class="flex flex-col h-full bg-[#0f1115] relative">
    <Transition name="fade">
      <div
        v-if="isInitializing"
        class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-[#0f1115] p-6"
      >
        <div class="flex items-center justify-center gap-2.5">
          <component
            :is="icon.component"
            v-for="icon in skeletonIcons"
            :key="icon.key"
            :size="36"
            :style="{ color: icon.color }"
            class="opacity-30"
          />
        </div>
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

    <template v-if="unifiedChatState.warningType === 'full'">
      <div class="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
        <div class="flex items-center justify-center w-12 h-12 rounded-xl">
          <TwitchIcon :size="36" :style="{ color: '#9146FF' }" />
        </div>
        <div class="text-center space-y-1">
          <p class="font-medium text-gray-200">{{ $t("chat.unified.connectTitle") }}</p>
          <p class="text-sm text-gray-400">{{ $t(unifiedChatState.warningMessage) }}</p>
        </div>
        <div class="pt-2">
          <Button
            variant="outline"
            class="border-[#2a2d33] text-[#bf94ff] hover:bg-[#2a2d33] hover:text-white transition-all bg-transparent"
            :disabled="authLoading"
            @click="openAuthModal"
          >
            <TwitchIcon class="w-4 h-4 mr-2" />
            {{ t("chat.unified.connectButton") }}
          </Button>
        </div>
      </div>
    </template>

    <template
      v-else-if="
        connectionState === 'disconnected' &&
        messagesForActiveTab.length === 0 &&
        unifiedChatState.activePlatforms.length === 0
      "
    >
      <div class="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
        <WifiOff class="w-8 h-8 text-gray-600" />
        <p class="text-sm text-gray-400">{{ t("chat.unified.disconnected") }}</p>
      </div>
    </template>

    <template v-else>
      <div class="flex-1 relative min-h-0 flex flex-col">
        <LoginPrompt
          v-if="unifiedChatState.warningType === 'banner'"
          platform="twitch"
          position="top"
          :subtitle-key="unifiedChatState.warningMessage"
          :loading="authLoading"
          class="shrink-0 z-10 shadow-sm"
          @connect="openAuthModal"
        />

        <div class="flex-1 relative min-h-0">
          <div
            ref="scrollContainer"
            class="absolute inset-0 overflow-y-auto overflow-x-hidden custom-scrollbar pt-1 flex flex-col-reverse"
            @scroll="handleScroll"
          >
            <UnifiedChatMessage
              v-for="msg in messagesForActiveTab"
              :key="[msg.platform ?? 'twitch', msg.channel, msg.id].join(':')"
              :message="msg"
              :is-pending="msg.isPending"
              :channel-color="channelColor(msg.channel)"
              :channel-avatar="
                msg.platform === 'youtube'
                  ? youtubeChannelMetadata[msg.channel]?.avatarUrl
                  : channelAvatars[msg.channel]
              "
              :channel-name="
                msg.platform === 'youtube'
                  ? youtubeChannelMetadata[msg.channel]?.displayName ||
                    youtubeChannelMetadata[msg.channel]?.handle
                  : undefined
              "
              :show-platform-icon="true"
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

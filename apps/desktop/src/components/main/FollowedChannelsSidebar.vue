<script setup lang="ts">
import { computed } from "vue";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/ui/tooltip";
import { Skeleton } from "../../components/ui/skeleton";
import { Radio, ChevronLeft, ChevronRight, RefreshCw, WifiOff } from "@lucide/vue";
import TwitchIcon from "../../components/icons/TwitchIcon.vue";
import KickIcon from "../../components/icons/KickIcon.vue";
import YoutubeIcon from "../../components/icons/YoutubeIcon.vue";
import LoginPrompt from "../../components/chat/LoginPrompt.vue";
import { useI18n } from "vue-i18n";
import { useFollowedChannels, type FollowedChannel } from "../../composables/useFollowedChannels";
import { useTwitchAuth } from "../../composables/useTwitchAuth";
import { useStreams } from "../../composables/useStreams";
import { usePreferences } from "../../composables/usePreferences";
import { useNetworkStatus } from "../../composables/useNetworkStatus";
import { useImmersiveMode } from "@/composables/useImmersiveMode";
import { CDN_CONFIG } from "@/config/cdn";

const { channels, isLoading, isInitialLoading, platformFilter, refresh } = useFollowedChannels();
const { isOnline } = useNetworkStatus();
const { addStream } = useStreams();
const { t, locale } = useI18n();
const { authenticated: isTwitchAuth, isReady: isTwitchAuthReady } = useTwitchAuth();
const { followedSidebarOpen: isOpen, toggleFollowedSidebar } = usePreferences();
const { immersiveModeEnabled, isLeftPanelRevealed, revealLeftPanel, scheduleHideLeftPanel } =
  useImmersiveMode();

const onPanelMouseEnter = () => {
  if (immersiveModeEnabled.value) {
    revealLeftPanel();
  }
};

const onPanelMouseLeave = () => {
  if (immersiveModeEnabled.value) {
    scheduleHideLeftPanel();
  }
};

const liveChannels = computed(() => channels.value.filter((c) => c.isLive));

const openTwitchAuthDialog = () => {
  window.dispatchEvent(new CustomEvent("multistream-show-dialog", { detail: "twitch-auth" }));
};

const toggleSidebar = () => {
  toggleFollowedSidebar();
  if (isOpen.value) {
    refresh();
  }
};

const onAddClick = (channel: FollowedChannel) => {
  if (channel.platform === "youtube") {
    addStream(
      channel.videoId || channel.id,
      channel.platform,
      undefined,
      channel.displayName,
      channel.handle || channel.id.replace(/^@+/, "")
    );
  } else {
    addStream(channel.id, channel.platform);
  }
};

const formatViewers = (count: number) => {
  return new Intl.NumberFormat(locale.value, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(count);
};

const getThumbnailUrl = (url?: string, platform?: FollowedChannel["platform"]) => {
  if (!url) return "";
  // Kick's web thumbnail endpoint rejects unknown query parameters (400) and already sets max-age=60.
  if (platform === "kick") return url;
  const separator = url.includes("?") ? "&" : "?";
  const cacheBuster = Math.floor(Date.now() / 300000); // 5 min cache
  return `${url}${separator}t=${cacheBuster}`;
};

const handleAvatarError = (event: Event, displayName: string) => {
  const target = event.target as HTMLImageElement | null;
  if (target) {
    target.src = CDN_CONFIG.avatarFallback(displayName);
  }
};
</script>

<template>
  <div
    :inert="immersiveModeEnabled && !isLeftPanelRevealed"
    :class="[
      immersiveModeEnabled
        ? [
            'fixed inset-y-0 left-0 z-50 flex flex-col bg-[#14161a] border-r border-[#2a2d33] shadow-2xl shadow-black/80 transition-transform duration-250 ease-out',
            isOpen ? 'w-56' : 'w-14',
            isLeftPanelRevealed ? 'translate-x-0' : '-translate-x-full pointer-events-none',
          ]
        : [
            'shrink-0 ease-in-out border-r border-[#2a2d33] bg-[#14161a] h-full flex flex-col z-20 relative transition-all duration-300',
            isOpen ? 'w-56' : 'w-14',
          ],
    ]"
    @mouseenter="onPanelMouseEnter"
    @mouseleave="onPanelMouseLeave"
  >
    <div
      class="h-12 flex items-center px-2 border-b border-[#1f2227] shrink-0"
      :class="isOpen ? 'justify-between' : 'justify-center'"
    >
      <div v-if="isOpen" class="flex items-center gap-2 min-w-0">
        <Radio class="w-3.5 h-3.5 text-gray-400 shrink-0" />
        <span class="text-[10px] font-semibold tracking-widest uppercase text-gray-400 truncate">{{
          t("sidebar.followedChannels")
        }}</span>
        <TooltipProvider v-if="!isOnline" :delay-duration="0">
          <Tooltip>
            <TooltipTrigger as-child>
              <span
                data-testid="sidebar-offline-indicator"
                class="flex items-center text-zinc-500 hover:text-zinc-400 cursor-help shrink-0 ml-auto"
                :aria-label="t('network.offlineTooltip')"
                :title="t('network.offlineTooltip')"
              >
                <WifiOff aria-hidden="true" class="w-3.5 h-3.5" />
              </span>
            </TooltipTrigger>
            <TooltipContent
              side="bottom"
              class="bg-[#1f2227] text-gray-200 border-[#2a2d33] text-xs"
            >
              {{ t("network.offlineTooltip") }}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <TooltipProvider v-if="!isOpen && !isOnline" :delay-duration="0">
        <Tooltip>
          <TooltipTrigger as-child>
            <span
              data-testid="sidebar-offline-indicator"
              class="absolute top-1.5 right-1.5 flex items-center text-zinc-500 cursor-help"
              :aria-label="t('network.offlineTooltip')"
              :title="t('network.offlineTooltip')"
            >
              <WifiOff aria-hidden="true" class="w-3 h-3" />
            </span>
          </TooltipTrigger>
          <TooltipContent side="right" class="bg-[#1f2227] text-gray-200 border-[#2a2d33] text-xs">
            {{ t("network.offlineTooltip") }}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <button
        class="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-[#1f2227] transition-colors"
        @click="toggleSidebar"
      >
        <ChevronLeft v-if="isOpen" class="w-4 h-4" />
        <ChevronRight v-else class="w-4 h-4" />
      </button>
    </div>

    <div
      v-if="isOpen"
      class="px-2 py-1.5 border-b border-[#1f2227] flex items-center justify-between"
    >
      <div class="flex items-center gap-1">
        <button
          class="px-1.5 py-1 rounded text-[10px] font-bold tracking-wider uppercase transition-colors"
          :class="
            platformFilter === 'all'
              ? 'text-white bg-[#1f2227]'
              : 'text-gray-500 hover:text-gray-300'
          "
          :title="t('sidebar.all')"
          @click="platformFilter = 'all'"
        >
          {{ t("sidebar.all") }}
        </button>
        <button
          class="p-1 rounded transition-colors"
          :class="
            platformFilter === 'twitch'
              ? 'text-[#9146FF] bg-[#9146ff]/10'
              : 'text-gray-500 hover:text-gray-300'
          "
          title="Twitch"
          @click="platformFilter = 'twitch'"
        >
          <TwitchIcon class="w-3.5 h-3.5" />
        </button>
        <button
          class="p-1 rounded transition-colors"
          :class="
            platformFilter === 'kick'
              ? 'text-[#53FC18] bg-[#53fc18]/10'
              : 'text-gray-500 hover:text-gray-300'
          "
          title="Kick"
          @click="platformFilter = 'kick'"
        >
          <KickIcon class="w-3.5 h-3.5" />
        </button>
        <button
          class="p-1 rounded transition-colors"
          :class="
            platformFilter === 'youtube'
              ? 'text-[#FF0000] bg-[#FF0000]/10'
              : 'text-gray-500 hover:text-gray-300'
          "
          title="YouTube"
          @click="platformFilter = 'youtube'"
        >
          <YoutubeIcon class="w-3.5 h-3.5" />
        </button>
      </div>
      <button
        class="text-gray-500 hover:text-gray-300 transition-colors p-1 -mr-1 rounded-md"
        :class="{ 'pointer-events-none opacity-40': isLoading || !isOnline }"
        data-testid="refresh-followed-channels"
        :disabled="isLoading || !isOnline"
        :title="!isOnline ? t('network.offlineTooltip') : undefined"
        @click="refresh"
      >
        <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin text-gray-400': isLoading }" />
      </button>
    </div>

    <TooltipProvider :delay-duration="0" :disable-hoverable-content="true">
      <div class="flex-1 overflow-y-auto py-1 flex flex-col gap-0.5 px-1.5 custom-scrollbar">
        <template v-if="isInitialLoading">
          <div class="px-2 py-2">
            <div v-for="i in 15" :key="i" class="flex items-center gap-2 mb-3">
              <div class="relative shrink-0">
                <Skeleton class="w-7 h-7 rounded-full border border-[#2a2d33] bg-[#1f2227]" />
                <div
                  class="absolute -bottom-1 -right-1 w-4 h-4 rounded-full border border-[#14161a] flex items-center justify-center bg-[#0f1115]"
                >
                  <Skeleton class="w-2.5 h-2.5 rounded-full bg-[#2a2d33]" />
                </div>
              </div>
              <div v-if="isOpen" class="flex-1 min-w-0">
                <div class="flex items-center justify-between mb-1">
                  <Skeleton class="h-3.5 w-20 bg-[#1f2227]" />
                  <div class="flex items-center gap-1 shrink-0">
                    <Skeleton class="w-1.5 h-1.5 rounded-full bg-[#1f2227]" />
                    <Skeleton class="h-3 w-5 bg-[#1f2227]" />
                  </div>
                </div>
                <Skeleton class="h-3 w-28 bg-[#1f2227] mt-1" />
              </div>
            </div>
          </div>
        </template>

        <template v-else-if="liveChannels.length > 0">
          <Tooltip v-for="channel in liveChannels" :key="channel.platform + '-' + channel.id">
            <TooltipTrigger as-child>
              <div
                class="flex items-center gap-2 p-1 rounded-md cursor-pointer group transition-colors"
                :data-testid="`followed-${channel.platform}-${channel.id}`"
                @click.stop="onAddClick(channel)"
              >
                <div class="relative shrink-0">
                  <div class="avatar-border rounded-full" :class="{ followed: channel.isFollowed }">
                    <img
                      loading="lazy"
                      :src="channel.avatarUrl || CDN_CONFIG.avatarFallback(channel.displayName)"
                      class="w-7 h-7 rounded-full block object-cover"
                      @error="handleAvatarError($event, channel.displayName)"
                    />
                  </div>
                  <div
                    class="absolute -bottom-1 -right-1 w-4 h-4 rounded-full border border-[#14161a] flex items-center justify-center bg-[#0f1115]"
                  >
                    <TwitchIcon
                      v-if="channel.platform === 'twitch'"
                      class="w-2.5 h-2.5 text-[#9146FF]"
                    />
                    <KickIcon
                      v-if="channel.platform === 'kick'"
                      class="w-2.5 h-2.5 text-[#53FC18]"
                    />
                    <YoutubeIcon
                      v-if="channel.platform === 'youtube'"
                      class="w-2.5 h-2.5 text-[#FF0000]"
                    />
                  </div>
                </div>

                <div v-if="isOpen" class="flex-1 min-w-0 flex flex-col justify-center">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-sm font-medium text-gray-200 truncate">{{
                      channel.displayName
                    }}</span>
                    <div class="flex items-center gap-1 text-rose-400 shrink-0">
                      <div class="w-1.5 h-1.5 rounded-full bg-rose-500"></div>
                      <span class="text-xs font-semibold">{{
                        formatViewers(channel.viewerCount || 0)
                      }}</span>
                    </div>
                  </div>
                  <span
                    v-if="channel.game || channel.title"
                    class="text-xs text-gray-400 truncate"
                    >{{ channel.game || channel.title }}</span
                  >
                </div>
              </div>
            </TooltipTrigger>

            <TooltipContent
              side="right"
              :side-offset="10"
              class="w-64 p-0 bg-[#0f1115] border-[#2a2d33] rounded-lg shadow-xl shadow-black/50 overflow-hidden"
              hide-arrow
            >
              <img
                v-if="channel.thumbnailUrl"
                loading="lazy"
                :src="getThumbnailUrl(channel.thumbnailUrl, channel.platform)"
                referrerpolicy="no-referrer"
                class="w-full aspect-video object-cover"
                @error="(e: any) => ((e.target as HTMLImageElement).style.display = 'none')"
              />
              <div v-else class="w-full aspect-video bg-[#14161a] border-b border-[#2a2d33]"></div>
              <div class="p-2">
                <h4 class="text-sm font-medium text-white line-clamp-1">{{ channel.title }}</h4>
                <p class="text-xs text-gray-400 mt-0.5 truncate">{{ channel.game }}</p>
              </div>
            </TooltipContent>
          </Tooltip>
        </template>

        <div
          v-else
          class="flex-1 flex flex-col items-center justify-center p-4 text-center select-none"
        >
          <template v-if="isOpen">
            <span class="text-xs font-semibold text-gray-400 leading-snug">
              {{ t("sidebar.noChannels") }}
            </span>
            <span class="text-[11px] text-gray-500 mt-1 leading-normal max-w-[180px]">
              {{ t("sidebar.noChannelsSubtitle") }}
            </span>
          </template>
          <Tooltip v-else>
            <TooltipTrigger as-child>
              <div class="p-2 text-gray-600">
                <Radio class="w-4 h-4 opacity-50" />
              </div>
            </TooltipTrigger>
            <TooltipContent side="right" :side-offset="10">
              <p class="text-xs font-medium">{{ t("sidebar.noChannels") }}</p>
              <p class="text-[10px] text-gray-400 mt-0.5">{{ t("sidebar.noChannelsSubtitle") }}</p>
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </TooltipProvider>

    <Transition name="fade">
      <LoginPrompt
        v-if="isOpen && isTwitchAuthReady && !isTwitchAuth"
        platform="twitch"
        position="top"
        title-key="sidebar.loginTitle"
        subtitle-key="sidebar.loginSubtitle"
        compact
        @connect="openTwitchAuthDialog"
      />
    </Transition>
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
.custom-scrollbar:hover::-webkit-scrollbar-thumb {
  background: #3a3f4b;
}

.avatar-border {
  padding: 1.5px;
  background: #2a2d33;
}

.avatar-border.followed {
  background: #9146ff;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>

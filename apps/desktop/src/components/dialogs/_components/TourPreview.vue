<script setup lang="ts">
import { computed, shallowRef } from "vue";
import { Check, Folder, Mic, Plus, ShieldCheck, Video } from "@lucide/vue";
import { TwitchIcon, KickIcon, YoutubeIcon, CustomIcon } from "@/components/icons";
import TourLandscape from "./TourLandscape.vue";

const props = defineProps<{ step: number | "Workspaces"; desktop: boolean }>();

const channels = [
  { name: "gaules", icon: TwitchIcon, color: "#ad80ff", count: "42.8k", scene: "courtyard" },
  { name: "ninja", icon: KickIcon, color: "#53fc18", count: "19.4k", scene: "harbor" },
  { name: "lolesports", icon: YoutubeIcon, color: "#ff4949", count: "12.1k", scene: "lane" },
] as const;
const workspaces = [
  { name: "CS2", streams: [channels[0], channels[1]] },
  { name: "League of Legends", streams: [channels[2]] },
];
const workspace = shallowRef(workspaces[0]);
const accounts = [
  {
    name: "Twitch",
    icon: TwitchIcon,
    color: "#ad80ff",
    features: ["feature1", "badgeEmotes", "feature3"],
  },
  { name: "Kick", icon: KickIcon, color: "#53fc18", features: ["feature1", "badgeEmotes"] },
  { name: "YouTube", icon: YoutubeIcon, color: "#ff4949", features: ["feature1", "channelEmotes"] },
];
const availableAccounts = computed(() =>
  accounts.filter((account) => props.desktop || account.icon !== YoutubeIcon)
);
const shortcuts = [
  { key: "D", action: "add" },
  { key: "F", action: "focus" },
  { key: "S", action: "screenshot" },
  { key: "1–9", action: "chat" },
  { key: "F11", action: "fullscreen" },
  { key: "Esc", action: "esc" },
  {
    key: navigator.platform.startsWith("Mac") ? "⌘ + ⇧ + T" : "Ctrl + Shift + T",
    action: "restoreTab",
  },
];
</script>

<template>
  <div class="preview" :aria-hidden="step === 1 || step === 2 || step === 4">
    <div v-if="step === 1" class="grid grid-cols-3 grid-rows-[112px_52px] gap-2">
      <div
        v-for="(channel, index) in channels.slice(0, 2)"
        :key="channel.name"
        class="scene"
        :class="{ 'col-span-2 row-span-2': index === 0 }"
      >
        <TourLandscape :scene="channel.scene" />
        <div
          class="absolute inset-x-0 top-0 flex flex-wrap justify-between gap-1 p-3 bg-linear-to-b from-black/65 to-transparent"
        >
          <span class="flex items-center gap-2 font-semibold"
            ><component :is="channel.icon" class="size-4" :style="{ color: channel.color }" />{{
              channel.name
            }}</span
          >
          <span class="badge"><i />{{ channel.count }}</span>
        </div>
        <div
          v-if="!index"
          class="absolute bottom-2 inset-x-3 flex justify-between items-center text-xs"
        >
          1080p60<kbd>F</kbd>
        </div>
      </div>
      <div
        class="flex items-center justify-center gap-2 border border-dashed border-gray-600 rounded-lg text-gray-300"
      >
        <Plus class="size-4" /><kbd>D</kbd>
      </div>
      <div
        class="col-span-3 flex flex-wrap justify-center gap-x-6 gap-y-1 text-gray-300 pt-1 text-xs"
      >
        <span v-for="platform in accounts" :key="platform.name" class="flex items-center gap-2"
          ><component :is="platform.icon" class="size-3.5" :style="{ color: platform.color }" />{{
            platform.name
          }}</span
        >
        <span class="flex items-center gap-2"
          ><CustomIcon class="size-4 text-indigo-400" />{{
            $t("onboarding.step1.customPlatform")
          }}</span
        >
      </div>
    </div>

    <div v-else-if="step === 'Workspaces'">
      <div class="flex gap-1 mb-3 overflow-x-auto">
        <button
          v-for="item in workspaces"
          :key="item.name"
          type="button"
          :aria-pressed="workspace?.name === item.name"
          class="flex items-center justify-center gap-2 px-3 min-h-9 min-w-30 rounded-md text-xs whitespace-nowrap cursor-pointer text-gray-400 hover:text-white hover:bg-[#1c1f24] aria-pressed:text-white aria-pressed:bg-[#2a2d33] focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-white/50"
          @click="workspace = item"
        >
          <component
            :is="stream.icon"
            v-for="stream in item.streams"
            :key="stream.name"
            aria-hidden="true"
            class="size-3.5"
            :style="{ color: stream.color }"
          />
          {{ item.name }}
        </button>
      </div>
      <div class="flex gap-2">
        <div v-for="stream in workspace?.streams" :key="stream.name" class="scene flex-1 h-36">
          <TourLandscape :scene="stream.scene" />
          <span class="badge absolute top-2 left-2">
            <component
              :is="stream.icon"
              aria-hidden="true"
              class="size-4"
              :style="{ color: stream.color }"
            />
            {{ stream.name }}
          </span>
        </div>
      </div>
    </div>

    <div v-else-if="step === 2" class="grid sm:grid-cols-2 gap-3">
      <div class="panel">
        <strong>{{ $t("chat.unified.selectorLabel") }}</strong>
        <div
          v-for="(channel, i) in channels"
          :key="channel.name"
          class="flex items-center gap-2 h-10 px-1"
        >
          <component :is="channel.icon" class="size-4" :style="{ color: channel.color }" />
          {{ channel.name }}
          <span class="h-1.5 rounded-full bg-white/15" :style="{ width: 45 - i * 9 + '%' }" />
          <span class="h-1.5 rounded-full bg-white/10 w-5" />
        </div>
      </div>
      <div class="panel">
        <strong>{{ $t("onboarding.step2.chatActive") }}</strong>
        <div
          v-for="(channel, i) in channels"
          :key="channel.name"
          class="flex items-center gap-3 px-2 h-10 rounded-md"
          :class="i === 1 ? 'bg-[#30343c]' : 'text-gray-400'"
        >
          <kbd>{{ i + 1 }}</kbd
          >{{ channel.name
          }}<component
            :is="channel.icon"
            class="ml-auto size-4"
            :style="{ color: channel.color }"
          />
        </div>
      </div>
    </div>

    <div
      v-else-if="step === 3"
      class="grid gap-3"
      :class="desktop ? 'sm:grid-cols-3' : 'sm:grid-cols-2'"
    >
      <div v-for="platform in availableAccounts" :key="platform.name" class="panel">
        <strong class="flex items-center gap-3 text-base"
          ><component
            :is="platform.icon"
            aria-hidden="true"
            class="size-6"
            :style="{ color: platform.color }"
          />{{ platform.name }}</strong
        >
        <div
          v-for="feature in platform.features"
          :key="feature"
          class="flex items-center gap-3 py-2 text-gray-200"
        >
          <Check class="size-4 shrink-0" :style="{ color: platform.color }" />{{
            $t("onboarding.step3." + feature)
          }}
        </div>
      </div>
    </div>

    <div v-else-if="step === 4">
      <div class="flex flex-wrap items-center gap-2 mb-3 text-xs text-gray-300">
        <span
          v-for="(category, i) in [$t('add.categoryAll'), 'Valorant', 'CS2', 'League of Legends']"
          :key="category"
          class="px-3 py-1.5 rounded-full"
          :class="i === 0 ? 'bg-white text-[#14161a] font-semibold' : 'bg-[#25282e]'"
          >{{ category }}</span
        >
      </div>
      <div class="grid grid-cols-3 gap-2">
        <div
          v-for="channel in channels"
          :key="channel.name"
          class="overflow-hidden rounded-lg bg-[#1f2227]"
        >
          <div class="scene h-28">
            <TourLandscape :scene="channel.scene" />
            <span class="badge absolute left-2 top-2"><i />{{ $t("nativePlayer.live") }}</span>
            <span class="badge absolute bottom-2 right-2">{{ channel.count }}</span>
          </div>
          <div class="flex items-center gap-2 px-3 py-2">
            <component
              :is="channel.icon"
              class="size-4 shrink-0"
              :style="{ color: channel.color }"
            /><span class="truncate">{{ channel.name }}</span>
          </div>
        </div>
      </div>
    </div>

    <div v-else-if="step === 5 || step === 6">
      <div class="scene flex flex-col min-h-43 p-3 gap-5">
        <TourLandscape hide-hud :scene="step === 5 ? 'lane' : 'harbor'" />
        <div class="relative flex flex-wrap justify-between items-center gap-2">
          <template v-if="step === 5">
            <span class="badge"
              ><Mic class="size-4" />{{ $t("onboarding.step5.badgeWhisper") }}</span
            >
            <span class="badge"
              ><ShieldCheck class="size-4" />{{ $t("onboarding.step5.badgeLocal") }}</span
            >
          </template>
          <template v-else>
            <span class="badge"><Video class="size-4" />1080p60</span>
            <span class="badge tabular-nums"
              ><i />{{ $t("onboarding.step6.badgeRec") }} <span class="ml-1">00:14:22</span></span
            >
          </template>
        </div>
        <div
          v-if="step === 5"
          class="relative mt-auto flex flex-col items-center gap-1 text-center"
        >
          <span class="bg-black/70 px-3 py-1 rounded text-gray-200">{{
            $t("onboarding.step5.captionOriginal")
          }}</span>
          <span class="bg-black/80 px-3 py-1 rounded text-base font-semibold">{{
            $t("onboarding.step5.captionTranslation")
          }}</span>
        </div>
      </div>
      <div v-if="step === 6" class="flex flex-wrap items-center gap-2 mt-3 text-xs text-gray-300">
        <Folder class="size-4" /><span class="font-mono break-all"
          >Videos/Multistream/stream_1080p60.mp4</span
        >
        <span class="ml-auto">{{ $t("onboarding.step6.badgeFormat") }}</span>
      </div>
    </div>

    <dl v-else class="grid sm:grid-cols-2 gap-x-6 gap-y-1">
      <div
        v-for="item in shortcuts"
        :key="item.key"
        class="flex gap-3 items-center py-1.5"
        :class="{ 'sm:col-span-2 border-t border-white/10 pt-3': item.action === 'restoreTab' }"
      >
        <dt>
          <kbd>{{ item.key }}</kbd>
        </dt>
        <dd class="text-gray-200">{{ $t("onboarding.step7." + item.action, { keys: "1–9" }) }}</dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
@reference "../../../style.css";
.preview {
  @apply bg-[#0f1115] border border-[#2a2d33] rounded-xl p-4 text-sm text-white select-none;
}
.scene {
  @apply relative overflow-hidden rounded-lg;
}
.panel {
  @apply bg-[#191b20] rounded-lg p-4;
}
strong {
  @apply pb-3 mb-2 border-b border-white/10 font-semibold;
}
strong:not(.flex) {
  display: block;
}
.badge {
  @apply inline-flex gap-1.5 items-center px-2 py-1 rounded-md bg-black/65 text-xs font-medium;
}
i {
  @apply size-1.5 rounded-full bg-rose-500;
}
kbd {
  @apply inline-flex items-center justify-center min-w-9 px-2 h-7 text-xs font-semibold text-white bg-[#262930] border border-[#41454d] rounded-md whitespace-nowrap;
}
</style>

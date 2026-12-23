<script setup lang="ts">
import { useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Eye } from "@lucide/vue";
import { PLATFORMS } from "@/config/platforms";
import type { ChannelSearchResult } from "@/composables/useChannelSearch";

const { locale } = useI18n();

const props = defineProps<{
  results: ChannelSearchResult[];
  isLoading: boolean;
  activeIndex: number;
}>();

const list = useTemplateRef<HTMLDivElement>("list");
watch(
  () => props.activeIndex,
  (index) => {
    if (index >= 0) list.value?.children[index]?.scrollIntoView({ block: "nearest" });
  },
  { flush: "post" }
);

const emit = defineEmits<{
  (e: "select", result: ChannelSearchResult): void;
  (e: "highlight", index: number): void;
}>();
</script>

<template>
  <Transition
    enter-active-class="transition-all duration-150 ease-out"
    enter-from-class="opacity-0 -translate-y-1 scale-[0.98]"
    enter-to-class="opacity-100 translate-y-0 scale-100"
    leave-active-class="transition-all duration-100 ease-in"
    leave-from-class="opacity-100 translate-y-0 scale-100"
    leave-to-class="opacity-0 -translate-y-1 scale-[0.98]"
  >
    <div
      v-if="isLoading || results.length > 0"
      ref="list"
      class="absolute left-0 right-0 top-[calc(100%+4px)] z-50 rounded-lg border border-[#262930] bg-[#14161a] shadow-xl overflow-y-auto max-h-[40vh]"
      role="listbox"
    >
      <!-- Loading skeletons -->
      <template v-if="isLoading">
        <div
          v-for="i in 3"
          :key="i"
          class="flex items-center gap-3 px-3 py-2.5 border-b border-[#262930]/40 last:border-0 opacity-50"
        >
          <div class="size-8 rounded-full bg-[#262930] shrink-0" />
          <div class="h-3 flex-1 rounded bg-[#262930]" />
          <div class="h-3 w-16 rounded bg-[#262930]" />
        </div>
      </template>

      <!-- Results -->
      <template v-else>
        <div
          v-for="(result, index) in results"
          :key="`${result.platform}:${result.handle || result.channel}`"
          role="option"
          tabindex="-1"
          :aria-selected="index === activeIndex"
          class="w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors duration-100 cursor-pointer border-b border-[#262930]/40 last:border-0 focus:outline-none"
          :class="[
            index === activeIndex
              ? 'bg-[#242830] text-white'
              : 'text-gray-300 hover:bg-[#242830] hover:text-white',
          ]"
          @mousedown.prevent
          @click="emit('select', result)"
          @mouseenter="emit('highlight', index)"
        >
          <div class="relative size-8 shrink-0 grid place-items-center rounded-full bg-[#242830]">
            <component
              :is="PLATFORMS[result.platform]?.icon"
              :size="15"
              :style="{ color: PLATFORMS[result.platform]?.color }"
              aria-hidden="true"
            />
            <img
              v-if="result.avatarUrl"
              :key="result.avatarUrl"
              :src="result.avatarUrl"
              alt=""
              class="absolute inset-0 size-full rounded-full object-cover"
              referrerpolicy="no-referrer"
              decoding="async"
              @error="($event.currentTarget as HTMLImageElement).hidden = true"
            />
          </div>
          <div class="min-w-0 flex-1">
            <div class="truncate text-sm font-medium text-white">{{ result.channel }}</div>
            <div class="truncate text-xs text-gray-400">
              <span v-if="result.handle">@{{ result.handle }}</span>
              <span
                v-if="result.category && (result.isLive || result.platform === 'youtube')"
                :class="{ 'ml-2': result.handle }"
                >{{ result.category }}</span
              >
            </div>
          </div>
          <template v-if="result.isLive">
            <span
              v-if="result.viewerCount"
              class="hidden sm:flex items-center gap-1 text-xs tabular-nums text-gray-300"
            >
              <Eye class="size-3.5" aria-hidden="true" />{{
                result.viewerCount.toLocaleString(locale)
              }}
            </span>
            <span
              class="inline-flex items-center gap-1.5 rounded-md bg-rose-500/15 text-rose-300 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide"
            >
              <span class="size-1.5 rounded-full bg-rose-400" />{{ $t("nativePlayer.live") }}
            </span>
          </template>
          <span v-else class="text-xs text-gray-400 shrink-0">{{
            result.checking
              ? $t("add.checkingLive")
              : result.isLive === false
                ? $t("add.channelOffline")
                : $t("add.statusUnknown")
          }}</span>
        </div>
      </template>
    </div>
  </Transition>
</template>

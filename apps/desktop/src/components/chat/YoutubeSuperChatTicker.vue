<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from "vue";
import { X } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { useEmotes } from "@/composables/useEmotes";
import type { YouTubeTickerItem } from "@/composables/useYoutubeChat";

const props = defineProps<{
  items: YouTubeTickerItem[];
}>();

const emit = defineEmits<{
  (e: "prune", nowMs: number): void;
}>();

const { t } = useI18n();
const { parseYouTubeRuns } = useEmotes();

const nowMs = ref(Date.now());
const selectedId = ref<string | null>(null);
let tickTimer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  tickTimer = setInterval(() => {
    const now = Date.now();
    nowMs.value = now;
    emit("prune", now);
  }, 1000);
});

onUnmounted(() => {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
});

const selectedItem = computed(
  () => props.items.find((item) => item.id === selectedId.value) ?? null
);

watch(
  () => props.items,
  (list) => {
    if (selectedId.value && !list.some((i) => i.id === selectedId.value)) {
      selectedId.value = null;
    }
  }
);

function getRemainingSec(item: YouTubeTickerItem): number {
  const expiresAt = item.receivedAtMs + item.durationSec * 1000;
  return Math.max(0, Math.ceil((expiresAt - nowMs.value) / 1000));
}

function getProgressPercent(item: YouTubeTickerItem): number {
  if (item.fullDurationSec <= 0) return 0;
  const remaining = getRemainingSec(item);
  return Math.min(100, Math.max(0, (remaining / item.fullDurationSec) * 100));
}

function formatRemaining(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function toggleSelect(id: string) {
  selectedId.value = selectedId.value === id ? null : id;
}

const selectedTokens = computed(() => {
  if (!selectedItem.value) return [];
  if (selectedItem.value.runs?.length) {
    return parseYouTubeRuns(selectedItem.value.runs);
  }
  return selectedItem.value.message
    ? [{ type: "text" as const, content: selectedItem.value.message }]
    : [];
});
</script>

<template>
  <div class="bg-[#14161a] border-b border-[#2a2d33] shrink-0">
    <!-- Horizontal Ticker Pills -->
    <div class="flex items-center gap-1.5 px-2.5 py-2 overflow-x-auto ticker-scrollbar">
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        class="relative overflow-hidden shrink-0 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#1a1d23] hover:bg-[#22262e] border transition-colors text-xs cursor-pointer"
        :style="{
          borderColor: selectedId === item.id ? item.accentColor : `${item.accentColor}55`,
        }"
        @click="toggleSelect(item.id)"
      >
        <img
          v-if="item.avatarUrl"
          :src="item.avatarUrl"
          :alt="item.author"
          class="w-4 h-4 rounded-full object-cover shrink-0"
          loading="lazy"
          decoding="async"
        />
        <span
          v-else
          class="w-4 h-4 rounded-full shrink-0 flex items-center justify-center text-[9px] font-bold text-white uppercase"
          :style="{ backgroundColor: `${item.accentColor}40` }"
        >
          {{ item.author.replace(/^@/, "").charAt(0) }}
        </span>
        <span class="font-semibold text-white whitespace-nowrap tabular-nums">
          {{ item.amount }}
        </span>
        <!-- Progress bar along bottom of pill -->
        <span
          class="absolute left-0 bottom-0 h-[2px] transition-all duration-1000 ease-linear"
          :style="{
            width: `${getProgressPercent(item)}%`,
            backgroundColor: item.accentColor,
          }"
        />
      </button>
    </div>

    <!-- Expanded SuperChat Preview Card -->
    <div
      v-if="selectedItem"
      class="mx-2.5 mb-2 p-2.5 rounded-lg bg-[#0f1115] border text-xs space-y-1.5"
      :style="{ borderColor: `${selectedItem.accentColor}66` }"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="font-semibold text-white truncate">{{ selectedItem.author }}</span>
          <span
            class="px-1.5 py-0.5 rounded text-[10px] font-semibold tabular-nums shrink-0"
            :style="{
              backgroundColor: `${selectedItem.accentColor}22`,
              color: selectedItem.accentColor,
            }"
          >
            {{ selectedItem.amount }}
          </span>
          <span class="text-[10px] text-gray-500 tabular-nums shrink-0">
            {{ formatRemaining(getRemainingSec(selectedItem)) }}
          </span>
        </div>
        <button
          type="button"
          class="text-gray-500 hover:text-gray-200 transition-colors p-0.5 rounded"
          :aria-label="t('chat.youtube.closeSuperChat')"
          :title="t('chat.youtube.closeSuperChat')"
          @click="selectedId = null"
        >
          <X class="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>
      <p v-if="selectedTokens.length > 0" class="text-gray-300 leading-relaxed break-words">
        <template v-for="(token, idx) in selectedTokens" :key="idx">
          <span v-if="token.type === 'text'">{{ token.content }}</span>
          <span v-else-if="token.type === 'link'" class="text-blue-400 break-all">{{
            token.content
          }}</span>
          <img
            v-else
            :src="token.content"
            :alt="token.code"
            :title="token.code"
            class="inline-block object-contain mx-0.5 align-middle"
            style="height: 1.4em"
            loading="lazy"
            decoding="async"
          />
        </template>
      </p>
    </div>
  </div>
</template>

<style scoped>
.ticker-scrollbar::-webkit-scrollbar {
  height: 3px;
}
.ticker-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.ticker-scrollbar::-webkit-scrollbar-thumb {
  background: #2a2d33;
  border-radius: 3px;
}
</style>

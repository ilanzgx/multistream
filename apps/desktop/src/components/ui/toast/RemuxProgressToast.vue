<script setup lang="ts">
import { computed } from "vue";
import { Loader2 } from "@lucide/vue";
import BaseCustomToast from "./BaseCustomToast.vue";
import { remuxPercent, remuxProgressMap } from "@/composables/useRecording";

const props = defineProps<{
  streamId: string;
  channel?: string;
}>();

const progress = computed(
  () => remuxProgressMap.get(props.streamId) || { bytes: 0, totalBytes: 0 }
);

const percent = computed(() => remuxPercent(progress.value.bytes, progress.value.totalBytes));
const written = computed(() =>
  new Intl.NumberFormat(undefined, {
    style: "unit",
    unit: "megabyte",
    maximumFractionDigits: 1,
  }).format(progress.value.bytes / 1_000_000)
);
</script>

<template>
  <BaseCustomToast
    :title="$t('settings.recording.remuxing')"
    :icon="Loader2"
    icon-class="animate-spin text-white"
  >
    <div class="space-y-1.5">
      <div v-if="props.channel" class="text-xs text-gray-400 font-medium truncate pb-1">
        {{ props.channel }}
      </div>
      <div class="flex items-center justify-between text-[11px] text-gray-400 tabular-nums">
        <span v-if="progress.bytes > 0" class="text-[11px] text-gray-400 font-mono tabular-nums">{{
          written
        }}</span>
        <span class="ml-auto text-white">{{ percent }}%</span>
      </div>
      <div
        role="progressbar"
        :aria-label="$t('settings.recording.remuxing')"
        :aria-valuenow="percent"
        class="h-1.5 rounded-full bg-[#0f1115] overflow-hidden"
      >
        <div
          class="h-full rounded-full bg-white motion-safe:transition-[width] duration-300"
          :style="{ width: percent + '%' }"
        />
      </div>
    </div>
  </BaseCustomToast>
</template>

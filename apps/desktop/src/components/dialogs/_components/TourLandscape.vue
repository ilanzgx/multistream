<script setup lang="ts">
import TourCourtyard from "./TourCourtyard.vue";
import TourLane from "./TourLane.vue";

defineProps<{ scene: "courtyard" | "harbor" | "lane"; hideHud?: boolean }>();
</script>

<template>
  <div aria-hidden="true" class="absolute inset-0 overflow-hidden @container">
    <TourLane v-if="scene === 'lane'" />
    <TourCourtyard v-else :harbor="scene === 'harbor'" />
    <div class="absolute inset-0 bg-linear-to-t from-black/40 via-transparent to-black/10" />
    <div
      v-if="!hideHud"
      class="absolute top-2 left-1/2 -translate-x-1/2 hidden @min-[350px]:flex items-center text-[10px] font-bold tabular-nums text-white rounded overflow-hidden shadow"
    >
      <span class="bg-sky-900/95 px-2 py-0.5">{{ scene === "lane" ? 14 : 8 }}</span>
      <span class="bg-slate-950/90 px-2 py-0.5">{{ scene === "lane" ? "18:34" : "1:16" }}</span>
      <span class="px-2 py-0.5" :class="scene === 'lane' ? 'bg-rose-900' : 'bg-amber-800'">{{
        scene === "lane" ? 11 : 6
      }}</span>
    </div>
    <div
      v-if="!hideHud && scene === 'lane'"
      class="absolute bottom-1 left-1/2 -translate-x-1/2 hidden @min-[340px]:flex items-center bg-[#101925] border border-[#9f8c5e] rounded-sm p-1 gap-1"
    >
      <div
        class="size-5 rounded-full border border-amber-200/60 bg-linear-to-tr from-violet-900 to-cyan-300"
      />
      <div class="grid grid-cols-4 gap-0.5">
        <span
          v-for="color in ['#27b4e8', '#9070e3', '#e27e38', '#33b88a']"
          :key="color"
          class="size-3 border border-white/30"
          :style="{ background: 'radial-gradient(white, ' + color + ' 30%, #252541)' }"
        />
        <span class="col-span-4 h-0.5 bg-emerald-400" /><span class="col-span-4 h-0.5 bg-sky-400" />
      </div>
    </div>
  </div>
</template>

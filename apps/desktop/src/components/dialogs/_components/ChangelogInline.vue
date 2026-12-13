<script setup lang="ts">
import { computed } from "vue";
import { contributorAvatar, type InlineSegment } from "@/lib/changelogParser";

const props = defineProps<{ segments: InlineSegment[]; showAvatar?: boolean }>();
const avatar = computed(() => (props.showAvatar ? contributorAvatar(props.segments) : undefined));
const emit = defineEmits<{ open: [url: string] }>();
</script>

<template>
  <template v-for="(seg, segIdx) in segments" :key="segIdx">
    <strong v-if="seg.type === 'bold'" class="font-semibold text-white">{{ seg.content }}</strong>
    <code
      v-else-if="seg.type === 'code'"
      class="px-1.5 py-0.5 rounded bg-[#1f2227] border border-[#2a2d33] text-gray-200 font-mono text-xs"
      >{{ seg.content }}</code
    >
    <button
      v-else-if="seg.type === 'link'"
      type="button"
      class="group inline-flex items-baseline gap-1 font-mono text-xs text-gray-200 hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/20 rounded-xs"
      @click="emit('open', seg.url)"
    >
      <img
        v-if="avatar && segIdx === segments.length - 1"
        :src="avatar"
        alt=""
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        class="size-4 self-center rounded-full"
        @error="($event.currentTarget as HTMLImageElement).style.display = 'none'"
      />
      <span class="underline decoration-white/30 underline-offset-2 group-hover:decoration-white">
        {{ seg.text }}
      </span>
    </button>
    <span v-else>{{ seg.content }}</span>
  </template>
</template>

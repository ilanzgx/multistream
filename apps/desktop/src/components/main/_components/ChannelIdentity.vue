<script setup lang="ts">
import { PLATFORMS } from "@/config/platforms";

defineProps<{
  platform?: keyof typeof PLATFORMS;
  name: string;
  avatar?: string;
  description?: string;
}>();
</script>
<template>
  <slot name="image" :avatar="avatar">
    <span
      class="relative shrink-0 grid place-items-center rounded-full size-8 text-gray-300 text-sm bg-[#2a2d33]"
    >
      {{ name.slice(0, 1).toUpperCase() }}
      <img
        v-if="avatar"
        :key="avatar"
        :src="avatar"
        alt=""
        class="absolute inset-0 size-8 rounded-full object-cover"
        @error="($event.target as HTMLImageElement).hidden = true"
      />
    </span>
  </slot>
  <span class="min-w-0 flex-1">
    <span class="flex items-center gap-1.5 text-sm"
      ><span class="truncate">{{ name }}</span>
      <component
        :is="PLATFORMS[platform].icon"
        v-if="platform"
        class="size-3.5 shrink-0"
        :style="{ color: PLATFORMS[platform].color }"
        role="img"
        :aria-label="platform"
    /></span>
    <span v-if="description" class="block truncate text-xs text-gray-400">{{ description }}</span>
  </span>
</template>

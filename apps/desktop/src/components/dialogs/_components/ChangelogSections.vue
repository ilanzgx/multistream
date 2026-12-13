<script setup lang="ts">
import { Bug, Sparkles, Zap, WandSparkles, TriangleAlert } from "@lucide/vue";
import type { ChangelogSection } from "@/lib/changelogParser";
import ChangelogInline from "./ChangelogInline.vue";

defineProps<{ sections: ChangelogSection[]; technical?: boolean; showAvatars?: boolean }>();
const emit = defineEmits<{ open: [url: string] }>();

function categoryIcon(title: string) {
  switch (title.toLowerCase()) {
    case "bug fixes":
      return Bug;
    case "performance":
      return Zap;
    case "features":
      return Sparkles;
    case "warnings":
      return TriangleAlert;
    default:
      return WandSparkles;
  }
}
</script>

<template>
  <section
    v-for="(section, index) in sections"
    :key="index"
    class="space-y-3 text-gray-300 break-words"
    :class="technical ? 'text-xs leading-5' : 'text-sm leading-relaxed'"
  >
    <h3
      v-if="section.title"
      class="flex items-center gap-2 font-semibold text-white tracking-tight"
      :class="!technical && index === 0 ? 'text-lg leading-snug' : 'text-sm'"
    >
      <component
        :is="categoryIcon(section.title)"
        v-if="technical || index > 0"
        class="size-4 shrink-0 text-gray-400"
        aria-hidden="true"
      />
      {{ section.title }}
    </h3>
    <p v-for="(segments, i) in section.paragraphs" :key="i">
      <ChangelogInline :segments="segments" @open="emit('open', $event)" />
    </p>
    <ul v-if="section.items.length" :class="technical ? 'space-y-2' : 'space-y-3'">
      <li v-for="(segments, i) in section.items" :key="i" class="flex items-start gap-2.5">
        <span
          v-if="technical || segments[0]?.type !== 'bold'"
          class="mt-2 size-1 rounded-full bg-gray-500 shrink-0"
          aria-hidden="true"
        />
        <div class="min-w-0 flex-1">
          <ChangelogInline
            :segments="segments"
            :show-avatar="showAvatars"
            @open="emit('open', $event)"
          />
        </div>
      </li>
    </ul>
    <blockquote
      v-for="(segments, i) in section.notes"
      :key="i"
      class="py-2.5 px-3 rounded-lg bg-[#181a1f] border border-[#2a2d33] text-xs leading-relaxed"
    >
      <ChangelogInline :segments="segments" @open="emit('open', $event)" />
    </blockquote>
  </section>
</template>

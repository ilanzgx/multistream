<script setup lang="ts">
import { ref } from "vue";
import { useIntersectionObserver } from "@vueuse/core";
import { invoke } from "@tauri-apps/api/core";
import { Video } from "@lucide/vue";

const props = defineProps<{ id: string; avatar?: string }>();
const container = ref<HTMLElement>();
const image = ref("");
const failed = ref(false);
const { stop } = useIntersectionObserver(container, async ([entry]) => {
  if (!entry?.isIntersecting) return;
  stop();
  const jpeg = await invoke<string | null>("recording_thumbnail", { id: props.id }).catch(
    () => null
  );
  if (jpeg) image.value = "data:image/jpeg;base64," + jpeg;
  else failed.value = true;
});
</script>
<template>
  <span
    ref="container"
    class="grid place-items-center shrink-0 w-16 h-9 overflow-hidden rounded-md bg-[#1e2127] text-gray-400"
    aria-hidden="true"
  >
    <img v-if="image" :src="image" alt="" class="size-full object-contain" />
    <img
      v-else-if="failed && avatar"
      :src="avatar"
      alt=""
      class="size-7 rounded-full object-cover"
      @error="failed = false"
    />
    <Video v-else class="size-4" />
  </span>
</template>

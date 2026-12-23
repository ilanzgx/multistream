<script setup lang="ts">
import { ref, onScopeDispose } from "vue";
import { useI18n } from "vue-i18n";
import { useIntersectionObserver } from "@vueuse/core";
import {
  DropdownMenuRoot,
  DropdownMenuTrigger,
  DropdownMenuPortal,
  DropdownMenuContent,
  DropdownMenuItem,
} from "reka-ui";
import {
  Play,
  Image,
  Video,
  Ellipsis,
  Maximize2,
  FolderOpen,
  Copy,
  Info,
  Pencil,
  Trash2,
  ExternalLink,
  Check,
  Link,
} from "@lucide/vue";
import { PLATFORMS } from "@/config/platforms";
import type { galleryThumbnails, GalleryItem, Preview } from "@/lib/gallery";

const props = defineProps<{
  item: GalleryItem;
  request: ReturnType<typeof galleryThumbnails>;
  selecting: boolean;
  selected: boolean;
}>();
const emit = defineEmits<{ choose: [event: MouseEvent]; action: [key: string] }>();
const { t, locale } = useI18n();
const open = ref(false);
const tile = ref<HTMLElement>();
const data = ref<Preview>();
let cancel: (() => void) | undefined;
onScopeDispose(() => cancel?.());
const { stop } = useIntersectionObserver(tile, ([entry]) => {
  if (!entry?.isIntersecting) return;
  stop();
  cancel = props.request(props.item.id, (result) => {
    data.value = result;
  });
});
const menu = [
  { key: "open", icon: ExternalLink },
  ...(!props.item.video ? [{ key: "copy", icon: Copy }] : []),
  { key: "reveal", icon: FolderOpen },
  { key: "details", icon: Info },
  { key: "rename", icon: Pencil },
  { key: "path", icon: Link },
  { key: "trash", icon: Trash2 },
];
</script>
<template>
  <article
    ref="tile"
    class="group relative min-w-0 text-gray-200"
    @contextmenu.prevent="if (!selecting) open = true;"
  >
    <button
      class="w-full block text-left cursor-pointer rounded-lg focus-visible:ring-2 focus-visible:ring-white/40 outline-none"
      type="button"
      :title="item.name"
      :aria-pressed="selecting ? selected : undefined"
      data-testid="gallery-item"
      @click="emit('choose', $event)"
    >
      <span
        class="relative grid place-items-center aspect-video bg-[#1e2127] overflow-hidden rounded-lg"
      >
        <img
          v-if="data?.image"
          :src="data.image"
          alt=""
          class="absolute inset-0 size-full object-contain"
        />
        <component :is="item.video ? Video : Image" v-else class="size-5 text-gray-500" />
        <span
          v-if="item.video"
          class="absolute right-1.5 bottom-1.5 flex gap-1 items-center text-xs text-white bg-black/75 rounded px-1 py-0.5 tabular-nums"
          ><Play class="size-3" />{{ data?.duration }}</span
        >
        <span
          v-if="selecting"
          class="absolute inset-0 rounded-lg"
          :class="selected ? 'ring-2 ring-inset ring-white bg-black/25' : ''"
          ><span
            class="absolute grid place-items-center left-2 top-2 rounded border border-white/70 size-4"
            :class="selected ? 'bg-white text-black' : 'bg-black/40'"
            ><Check v-if="selected" class="size-3" /></span
        ></span>
        <span
          v-else
          class="absolute inset-0 grid place-items-center bg-black/35 text-white opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
          ><component :is="item.video ? Play : Maximize2" class="size-5"
        /></span>
      </span>
      <span class="flex gap-1.5 items-center mt-1.5 text-xs font-medium"
        ><component
          :is="PLATFORMS[item.platform].icon"
          class="size-3.5 shrink-0"
          :style="{ color: PLATFORMS[item.platform].color }"
          role="img"
          :aria-label="item.platform"
        /><span class="truncate">{{
          item.renamed ? item.name.slice(0, -4) : item.channel
        }}</span></span
      >
      <span class="block text-xs text-gray-400 truncate mt-0.5">{{
        new Date(item.date).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" })
      }}</span>
    </button>
    <DropdownMenuRoot v-if="!selecting" v-model:open="open" :modal="false">
      <DropdownMenuTrigger
        :aria-label="t('gallery.actions')"
        class="absolute top-1 right-1 grid place-items-center size-7 rounded-md bg-black/70 text-white cursor-pointer opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100"
        ><Ellipsis class="size-4"
      /></DropdownMenuTrigger>
      <DropdownMenuPortal
        ><DropdownMenuContent
          align="end"
          :side-offset="4"
          class="z-[100] min-w-44 border border-[#2a2d33] rounded-lg p-1 bg-[#1e2127] text-gray-200 shadow-lg"
        >
          <DropdownMenuItem
            v-for="a in menu"
            :key="a.key"
            class="flex items-center gap-2 py-2 px-2.5 rounded text-xs cursor-pointer outline-none data-[highlighted]:bg-[#2a2d33]"
            :class="{ 'text-red-400': a.key === 'trash' }"
            @select="emit('action', a.key)"
            ><component :is="a.icon" class="size-3.5" />{{
              t("gallery." + a.key)
            }}</DropdownMenuItem
          >
        </DropdownMenuContent></DropdownMenuPortal
      ></DropdownMenuRoot
    >
  </article>
</template>

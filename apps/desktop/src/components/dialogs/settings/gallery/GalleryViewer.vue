<script setup lang="ts">
import { ref, watch, nextTick } from "vue";
import { useI18n } from "vue-i18n";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  FolderOpen,
  ExternalLink,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  ImageOff,
} from "@lucide/vue";
import { formatBytes, preview, type GalleryItem, type Preview } from "@/lib/gallery";

const props = defineProps<{ item: GalleryItem; details: boolean; path: string; moving: boolean }>();
const emit = defineEmits<{ close: []; move: [step: number]; action: [action: string] }>();
const { t, locale } = useI18n();

const zoom = ref(1);
const data = ref<Preview>();
const loading = ref(true);
const viewport = ref<HTMLElement>();

const DETAIL_FIELDS = ["duration", "resolution", "video", "fps", "audio"] as const;

watch(
  () => props.item.id,
  async (id, _, cleanup) => {
    let valid = true;
    cleanup(() => {
      valid = false;
    });
    zoom.value = 1;
    loading.value = true;
    const result = await preview(id, !props.details).catch(() => undefined);
    if (!valid) return;
    data.value = result;
    loading.value = false;
    await nextTick();
    viewport.value?.scrollTo(0, 0);
  },
  { immediate: true }
);

function scale(amount: number) {
  zoom.value = Math.min(4, Math.max(0.5, zoom.value + amount));
}

function key(e: KeyboardEvent) {
  if (props.details) return;
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    emit("move", e.key === "ArrowLeft" ? -1 : 1);
  }
  if (e.ctrlKey || e.metaKey) {
    if (e.key === "0") {
      e.preventDefault();
      zoom.value = 1;
    }
    if (e.key === "c") {
      e.preventDefault();
      emit("action", "copy");
    }
  }
}
</script>
<template>
  <Dialog open @update:open="if (!$event) emit('close');">
    <DialogContent
      class="border-[#2a2d33] bg-[#14161a] text-white flex flex-col gap-3"
      :class="details ? 'md:max-w-lg' : 'md:max-w-[92vw] h-[88vh]'"
      @keydown="key"
    >
      <div class="space-y-1 pr-8">
        <DialogTitle class="text-sm font-semibold text-gray-100 truncate">{{
          details ? t("gallery.details") : item.channel
        }}</DialogTitle>
        <DialogDescription class="text-xs text-gray-400 break-all">{{
          item.name
        }}</DialogDescription>
      </div>
      <div v-if="!details" class="flex flex-1 min-h-0 items-center gap-2">
        <button :aria-label="t('gallery.previous')" :disabled="moving" @click="emit('move', -1)">
          <ChevronLeft />
        </button>
        <div
          ref="viewport"
          class="flex-1 min-w-0 h-full overflow-auto bg-black/40 rounded-lg scrollbar-thin"
          @wheel="
            (e) => {
              if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                scale(e.deltaY > 0 ? -0.25 : 0.25);
              }
            }
          "
        >
          <Transition
            mode="out-in"
            enter-active-class="motion-safe:transition-opacity duration-150 ease-out"
            leave-active-class="motion-safe:transition-opacity duration-100 ease-in"
            enter-from-class="opacity-0"
            leave-to-class="opacity-0"
          >
            <img
              v-if="data?.image"
              :key="item.id"
              :src="data.image"
              :alt="item.name"
              class="object-contain max-w-none m-auto"
              :style="{ width: zoom * 100 + '%', height: zoom * 100 + '%' }"
            />
            <div v-else key="empty" class="grid place-items-center h-full text-gray-400">
              <ImageOff v-if="!loading" />
            </div>
          </Transition>
        </div>
        <button :aria-label="t('gallery.next')" :disabled="moving" @click="emit('move', 1)">
          <ChevronRight />
        </button>
      </div>
      <dl v-else class="text-[13px] grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 pt-1">
        <dt>{{ t("gallery.channel") }}</dt>
        <dd class="text-gray-200 font-medium truncate">{{ item.channel }}</dd>
        <dt>{{ t("add.platform") }}</dt>
        <dd class="text-gray-200 font-medium capitalize">{{ item.platform }}</dd>
        <template v-for="field in DETAIL_FIELDS" :key="field">
          <template v-if="item.video || field === 'resolution'">
            <dt>{{ t("gallery." + field) }}</dt>
            <dd class="text-gray-200 font-medium tabular-nums">{{ data?.[field] || "—" }}</dd>
          </template>
        </template>
        <dt>{{ t("settings.recording.pathTitle") }}</dt>
        <dd class="text-xs leading-relaxed text-gray-300 break-all select-text">
          {{ path || "—" }}
        </dd>
      </dl>
      <div
        class="flex flex-wrap gap-1 items-center text-gray-400 text-xs"
        :class="{ 'mt-1 border-t border-white/5 pt-2.5': details }"
      >
        <span class="mr-2 tabular-nums">{{ new Date(item.date).toLocaleString(locale) }}</span
        ><span v-if="!details" class="tabular-nums">{{ data?.resolution }}</span
        ><span class="ml-2 mr-auto tabular-nums">{{ formatBytes(item.size, locale) }}</span>
        <template v-if="!details">
          <button :title="t('gallery.less')" @click="scale(-0.25)"><ZoomOut /></button>
          <button :title="t('gallery.reset')" @click="zoom = 1"><RotateCcw /></button>
          <button :title="t('gallery.more')" @click="scale(0.25)"><ZoomIn /></button>
        </template>
        <button v-if="!item.video" :title="t('gallery.copy')" @click="emit('action', 'copy')">
          <Copy />
        </button>
        <button :title="t('gallery.open')" @click="emit('action', 'open')"><ExternalLink /></button>
        <button :title="t('gallery.reveal')" @click="emit('action', 'reveal')">
          <FolderOpen />
        </button>
      </div>
    </DialogContent>
  </Dialog>
</template>
<style scoped>
button {
  padding: 0.5rem;
  border-radius: 0.5rem;
  cursor: pointer;
  color: var(--color-gray-400);
  transition:
    background-color 150ms,
    color 150ms;
}
button:hover {
  background: #2a2d33;
  color: white;
}
button svg {
  width: 1rem;
  height: 1rem;
}
dt {
  color: var(--color-gray-400);
}
dd {
  text-align: right;
}
</style>

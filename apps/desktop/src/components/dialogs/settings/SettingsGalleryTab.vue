<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { TabsContent } from "@/components/ui/tabs";
import { PopoverRoot, PopoverContent, PopoverTrigger, PopoverPortal } from "reka-ui";
import { Dialog, DialogTitle, DialogContent, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "../ConfirmDialog.vue";
import {
  Search,
  SlidersHorizontal,
  Images,
  RefreshCw,
  FolderPlus,
  FolderCog,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Trash2,
  X,
  Loader2,
} from "@lucide/vue";
import { PLATFORMS } from "@/config/platforms";
import { useGallery } from "@/composables/useGallery";
import { galleryThumbnails, formatBytes, pageNumbers, type GalleryItem } from "@/lib/gallery";
import GalleryTile from "./gallery/GalleryTile.vue";
import GalleryViewer from "./gallery/GalleryViewer.vue";
const props = defineProps<{ target: string }>();
const { t, locale } = useI18n();
const {
  filters,
  listing,
  busy,
  failed,
  saving,
  selecting,
  selected,
  page,
  last,
  viewer,
  details,
  moving,
  path,
  renaming,
  stem,
  deleting,
  load,
  refresh,
  reset,
  resetSelection,
  toggleAll,
  choose,
  action,
  mutate,
  folder,
  move,
  closeViewer,
} = useGallery(() => props.target);
const thumbnails = galleryThumbnails();
const pages = computed(() => pageNumbers(page.value, last.value));
const categories = computed(() => ({
  all: listing.value?.all ?? 0,
  videos: listing.value?.videos ?? 0,
  images: (listing.value?.all ?? 0) - (listing.value?.videos ?? 0),
}));
const size = (bytes: number) => formatBytes(bytes, locale.value);
const sum = (items: GalleryItem[]) => size(items.reduce((n, row) => n + row.size, 0));
const filtered = computed(
  () => filters.order !== "newest" || filters.size !== "any" || filters.period !== "any"
);
const grid = ref<HTMLElement>();
const pageSelected = computed(
  () => listing.value?.items.filter((i) => selected.has(i.id)).length ?? 0
);
async function jump(n: number) {
  await load(n);
  grid.value?.scrollTo(0, 0);
}
const popup =
  "z-[90] w-64 space-y-3 rounded-xl border border-[#2a2d33] bg-[#191c21] p-3 text-xs text-gray-300 shadow-xl";
const actionStyle =
  "border-[#2a2d33] bg-[#1e2127] text-gray-200 hover:bg-[#2a2d33] hover:text-white text-xs";
</script>
<template>
  <TabsContent
    value="gallery"
    data-testid="settings-gallery"
    class="mt-0 flex flex-col h-full gap-3 min-h-0 outline-none text-xs"
  >
    <div class="flex items-center gap-1.5">
      <div class="flex flex-1 min-w-0 bg-[#1e2127] rounded-lg p-1 gap-1">
        <button
          v-for="(count, key) in categories"
          :key="key"
          class="flex flex-1 items-center justify-center min-w-0 gap-1.5 h-7 rounded-md font-medium transition-colors cursor-pointer hover:text-white"
          :class="filters.kind === key ? 'bg-[#2a2d33] text-white' : 'text-gray-400'"
          :aria-pressed="filters.kind === key"
          :data-testid="'gallery-' + key"
          @click="filters.kind = key"
        >
          <span class="truncate">{{ t("gallery." + key) }}</span
          ><span
            class="shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-normal leading-none tabular-nums transition-colors"
            :class="
              filters.kind === key ? 'bg-white/15 text-gray-100' : 'bg-white/[0.08] text-gray-300'
            "
            >{{ count }}</span
          >
        </button>
      </div>
      <button
        class="tool"
        :aria-pressed="selecting"
        :title="t('gallery.select')"
        :disabled="saving"
        @click="selecting ? resetSelection() : (selecting = true)"
      >
        <CheckSquare />
      </button>
      <PopoverRoot
        ><PopoverTrigger class="tool" :title="t('gallery.folders')" data-testid="gallery-folders"
          ><FolderCog
        /></PopoverTrigger>
        <PopoverPortal
          ><PopoverContent align="end" :side-offset="6" :class="popup">
            <h3 class="text-white font-medium">{{ t("gallery.folders") }}</h3>
            <p class="text-gray-400">{{ t("gallery.folderHint") }}</p>
            <div v-if="listing?.folders.length" class="max-h-40 overflow-y-auto scrollbar-thin">
              <div v-for="f in listing.folders" :key="f" class="flex items-center justify-between">
                <span class="break-all select-text">{{ f }}</span
                ><button class="tool" :title="t('gallery.forget')" @click="folder(f)"><X /></button>
              </div>
            </div>
            <Button size="sm" variant="outline" :class="actionStyle" @click="folder()"
              ><FolderPlus class="size-4" />{{ t("settings.recording.selectFolder") }}</Button
            >
          </PopoverContent></PopoverPortal
        ></PopoverRoot
      >
      <button
        class="tool"
        data-testid="gallery-refresh"
        :title="t('gallery.refresh')"
        :disabled="busy || saving"
        @click="refresh"
      >
        <RefreshCw :class="{ 'animate-spin': busy }" />
      </button>
    </div>
    <div class="flex items-center gap-2 h-8 shrink-0">
      <template v-if="!selecting">
        <label
          class="flex items-center min-w-0 flex-1 gap-2 rounded-lg border border-[#2a2d33] bg-[#1e2127] px-3 h-8 text-gray-400 focus-within:border-gray-500"
        >
          <Search class="size-3.5 shrink-0" /><input
            v-model="filters.search"
            type="search"
            class="flex-1 min-w-0 text-white outline-none placeholder:text-gray-400"
            :placeholder="t('gallery.search')"
            :aria-label="t('gallery.search')"
            data-testid="gallery-search"
          />
        </label>
        <select
          v-model="filters.platform"
          class="gallery-select max-w-[36%]"
          :aria-label="t('add.platform')"
        >
          <option value="">{{ t("gallery.platforms") }}</option>
          <option v-for="p in PLATFORMS" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <PopoverRoot
          ><PopoverTrigger
            class="tool"
            data-testid="gallery-filters"
            :title="t('gallery.filters')"
            :aria-pressed="filtered"
            ><SlidersHorizontal
          /></PopoverTrigger>
          <PopoverPortal
            ><PopoverContent align="end" :side-offset="6" :class="popup">
              <div class="flex justify-between">
                <strong>{{ t("gallery.filters") }}</strong
                ><button class="hover:text-white cursor-pointer" @click="reset">
                  {{ t("gallery.reset") }}
                </button>
              </div>
              <label
                v-for="(options, key) in {
                  order: ['newest', 'oldest', 'largest', 'smallest', 'az', 'za'],
                  period: ['any', 'today', 'yesterday', 'week', 'month30', 'month', 'custom'],
                  size: ['any', 'small', 'medium', 'large'],
                }"
                :key="key"
                class="block"
                >{{ t("gallery." + key)
                }}<select v-model="filters[key]" class="gallery-select block w-full mt-1">
                  <option v-for="opt in options" :key="opt" :value="opt">
                    {{ t("gallery." + opt) }}
                  </option>
                </select></label
              >
              <template v-if="filters.period === 'custom'"
                ><input
                  v-model="filters.start"
                  type="date"
                  :max="filters.end"
                  :aria-label="t('gallery.from')"
                  class="gallery-select w-full" /><input
                  v-model="filters.end"
                  type="date"
                  :min="filters.start"
                  :aria-label="t('gallery.until')"
                  class="gallery-select w-full"
              /></template> </PopoverContent></PopoverPortal
        ></PopoverRoot>
      </template>
      <template v-else>
        <label class="flex gap-2 items-center cursor-pointer text-gray-300"
          ><input
            type="checkbox"
            class="accent-white size-4 [color-scheme:dark]"
            :checked="!!pageSelected && pageSelected === listing?.items.length"
            :indeterminate="pageSelected > 0 && pageSelected !== listing?.items.length"
            @change="toggleAll"
          />{{ t("gallery.selectPage") }}</label
        >
        <span class="text-gray-400 mr-auto"
          >{{ selected.size }} ({{ sum([...selected.values()]) }})</span
        >
        <button
          class="tool hover:text-red-400!"
          :disabled="!selected.size || saving"
          :title="t('gallery.trash')"
          @click="deleting = [...selected.values()]"
        >
          <Trash2 />
        </button>
        <button class="tool" :title="t('common.cancel')" @click="resetSelection"><X /></button>
      </template>
    </div>
    <p
      v-if="listing?.unavailable.length"
      class="truncate text-gray-400"
      :title="listing.unavailable.join('\n')"
    >
      {{ t("gallery.unavailable") }} ({{ listing.unavailable.length }})
    </p>
    <div ref="grid" class="flex-1 min-h-0 overflow-y-auto scrollbar-thin" :aria-busy="busy">
      <div
        v-if="failed || !listing?.items.length"
        class="flex flex-col items-center justify-center gap-2 h-full text-center text-gray-400"
      >
        <Loader2 v-if="busy" class="animate-spin size-5" />
        <template v-else>
          <Images class="size-6 mb-1" />
          <span class="text-sm font-medium text-gray-200">{{
            t(
              failed
                ? "gallery.failed"
                : filters.search || filters.platform || filtered || filters.kind !== "all"
                  ? "gallery.noMatches"
                  : "gallery.empty"
            )
          }}</span>
          <button v-if="failed" class="cursor-pointer hover:text-white" @click="refresh">
            {{ t("gallery.refresh") }}
          </button>
          <button
            v-else-if="filters.search || filters.platform || filtered || filters.kind !== 'all'"
            class="cursor-pointer hover:text-white"
            @click="reset"
          >
            {{ t("gallery.reset") }}
          </button>
          <p v-else>{{ t("gallery.hint") }}</p>
        </template>
      </div>
      <div
        v-else
        class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-3 gap-y-4 py-1"
        :class="{ 'pointer-events-none opacity-60': busy || saving }"
      >
        <GalleryTile
          v-for="(item, index) in listing.items"
          :key="item.id"
          :request="thumbnails"
          :item="item"
          :selecting="selecting"
          :selected="selected.has(item.id)"
          @choose="choose(item, index, $event)"
          @action="action(item, $event)"
        />
      </div>
    </div>
    <footer
      class="border-t border-[#2a2d33]/60 pt-2 flex items-center justify-between text-gray-400"
    >
      <span class="truncate"
        >{{ listing?.total ?? 0 }} {{ t("gallery.items") }}
        <span class="ml-2">{{ size(listing?.bytes ?? 0) }}</span></span
      >
      <nav class="flex items-center gap-0.5" :aria-label="t('gallery.title')">
        <template v-for="(n, i) in pages" :key="n"
          ><span v-if="i && n - (pages[i - 1] ?? 0) > 1" class="px-1">…</span>
          <button
            class="tool tabular-nums"
            :aria-current="n === page ? 'page' : undefined"
            :disabled="busy"
            @click="jump(n)"
          >
            {{ n }}
          </button></template
        >
        <div class="ml-1 flex items-center gap-0.5 border-l border-[#2a2d33]/60 pl-1.5">
          <button
            class="tool"
            data-testid="gallery-prev"
            :disabled="page <= 1 || busy"
            :title="t('gallery.previous')"
            @click="jump(page - 1)"
          >
            <ChevronLeft />
          </button>
          <button
            class="tool"
            data-testid="gallery-next"
            :disabled="page >= last || busy"
            :title="t('gallery.next')"
            @click="jump(page + 1)"
          >
            <ChevronRight />
          </button>
        </div>
      </nav>
    </footer>
    <GalleryViewer
      v-if="viewer"
      :item="viewer"
      :details="details"
      :path="path"
      :moving="moving"
      @action="action(viewer, $event)"
      @move="move"
      @close="closeViewer"
    />
    <Dialog :open="!!renaming" @update:open="if (!$event) renaming = undefined;"
      ><DialogContent class="bg-[#14161a] border-[#2a2d33] text-white md:max-w-md">
        <DialogTitle>{{ t("gallery.rename") }}</DialogTitle
        ><DialogDescription class="break-all">{{ renaming?.name }}</DialogDescription>
        <form
          class="flex flex-col gap-3"
          @submit.prevent="if (renaming && !saving) mutate([renaming], stem);"
        >
          <input
            v-model="stem"
            required
            maxlength="200"
            class="gallery-select"
            :aria-label="t('gallery.rename')"
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            :class="actionStyle"
            :disabled="saving || !stem.trim()"
            >{{ t("recordings.save") }}</Button
          >
        </form></DialogContent
      ></Dialog
    >
    <ConfirmDialog
      :open="deleting.length > 0"
      :title="t('gallery.trash')"
      :description="t('gallery.confirm', { count: deleting.length, size: sum(deleting) })"
      :confirm-text="t('gallery.trash')"
      :cancel-text="t('common.cancel')"
      variant="destructive"
      @confirm="mutate(deleting)"
      @update:open="if (!$event) deleting = [];"
    />
  </TabsContent>
</template>
<style scoped>
.tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 2rem;
  height: 2rem;
  flex-shrink: 0;
  border-radius: 0.5rem;
  color: var(--color-gray-400);
  cursor: pointer;
}
.tool:disabled {
  opacity: 0.4;
  cursor: default;
}
.tool:not(:disabled):hover,
.tool[aria-pressed="true"],
.tool[aria-current="page"] {
  background: #2a2d33;
  color: white;
}
.tool :deep(svg) {
  width: 1rem;
  height: 1rem;
}
.gallery-select {
  color-scheme: dark;
  border: 1px solid #2a2d33;
  padding: 0 0.625rem;
  border-radius: 0.5rem;
  height: 2rem;
  color: var(--color-gray-200);
  background: #1e2127;
  cursor: pointer;
}
</style>

<script lang="ts" setup>
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  usePinnedCategories,
  useSuggestionPages,
  useTabSuggestions,
  type SuggestionPlatformFilter,
} from "@/composables/useTabSuggestions";
import { useStreams } from "@/composables/useStreams";
import { useLiveStatus } from "@/composables/useLiveStatus";
import type { SuggestedStream } from "@/composables/useLiveStatus";
import { PLATFORMS } from "@/config/platforms";
import { DEFAULT_LOCALE, SUPPORTED_LANGUAGES } from "@/config/i18n";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { ChevronLeft, ChevronRight, RotateCw, Loader2, Globe, Pin } from "@lucide/vue";
import TwitchIcon from "@/components/icons/TwitchIcon.vue";
import KickIcon from "@/components/icons/KickIcon.vue";
import YoutubeIcon from "@/components/icons/YoutubeIcon.vue";
import CategorySearchPopover from "./_components/CategorySearchPopover.vue";

const { addStream } = useStreams();
const {
  suggestedStreams,
  isLoadingSuggestions,
  isLoadingMoreSuggestions,
  hasMoreSuggestions,
  discoveryScope,
  fetchStreamsForCategory,
  hasMoreCategoryStreams,
  loadMoreCategoryStreams,
  refreshSuggestions,
  loadMoreSuggestions,
  toggleDiscoveryScope,
} = useLiveStatus();
const { locale } = useI18n();
const { pinnedCategories, isPinned, togglePin } = usePinnedCategories();

const PAGE_SIZE = 18;
const {
  currentPage,
  selectedCategory,
  selectedPlatform,
  extraStreams,
  isLoadingCategoryStreams,
  selectCategory,
  selectPlatform,
} = useTabSuggestions(fetchStreamsForCategory);

const currentLocaleConfig = computed(
  () => SUPPORTED_LANGUAGES[locale.value] ?? SUPPORTED_LANGUAGES[DEFAULT_LOCALE]
);

const currentLocaleLabel = computed(() => currentLocaleConfig.value?.label ?? "EN");
const currentLocaleFlag = computed(() => currentLocaleConfig.value?.flag ?? null);

watch([discoveryScope, locale], () => {
  extraStreams.value.clear();
  if (selectedCategory.value) {
    void selectCategory(selectedCategory.value);
  }
});

// Unified list: base suggestions + on-demand category streams.
// When a category is active, on-demand results for that category take precedence
// so previously visited categories or base-feed labels never hide them.
const allStreams = computed(() => {
  const map = new Map<string, SuggestedStream>();
  const activeCat = selectedCategory.value?.toLowerCase() ?? null;

  if (activeCat) {
    for (const stream of extraStreams.value.values()) {
      if (stream.category.toLowerCase() === activeCat) {
        map.set(`${stream.platform}:${stream.channel}`, stream);
      }
    }
  }

  for (const stream of suggestedStreams.value) {
    const key = `${stream.platform}:${stream.channel}`;
    if (!map.has(key)) map.set(key, stream);
  }

  return [...map.values()];
});

const isGenericYoutubeCategory = (stream: SuggestedStream) =>
  stream.platform === "youtube" && stream.category?.toLowerCase() === "live";

// Pinned categories first, followed by an externally searched category (if not already
// in the base feed), then dynamic categories from the base feed sorted by frequency.
const availableCategories = computed(() => {
  const freq = new Map<string, number>();
  for (const stream of suggestedStreams.value) {
    if (!stream.category || isGenericYoutubeCategory(stream)) continue;
    freq.set(stream.category, (freq.get(stream.category) ?? 0) + 1);
  }
  const dynamic = [...freq.entries()].toSorted((a, b) => b[1] - a[1]).map(([category]) => category);
  const dynamicKeys = new Set(dynamic.map((cat) => cat.toLowerCase()));
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const pinned of pinnedCategories.value) {
    const key = pinned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(pinned);
  }

  if (
    selectedCategory.value &&
    !seen.has(selectedCategory.value.toLowerCase()) &&
    !dynamicKeys.has(selectedCategory.value.toLowerCase())
  ) {
    seen.add(selectedCategory.value.toLowerCase());
    ordered.push(selectedCategory.value);
  }

  for (const cat of dynamic) {
    const key = cat.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(cat);
  }

  return ordered;
});

const matchingStreams = computed(() => {
  const byPlatform =
    selectedPlatform.value === "all"
      ? allStreams.value
      : allStreams.value.filter((s) => s.platform === selectedPlatform.value);
  const list = !selectedCategory.value
    ? byPlatform
    : byPlatform.filter((s) => s.category.toLowerCase() === selectedCategory.value!.toLowerCase());
  return list.toSorted((a, b) => {
    const tierDiff = (a.localeTier ?? 0) - (b.localeTier ?? 0);
    if (tierDiff !== 0) return tierDiff;
    return (b.viewerCount ?? 0) - (a.viewerCount ?? 0);
  });
});

const platformOptions: Array<{ id: SuggestionPlatformFilter; title: string }> = [
  { id: "twitch", title: "Twitch" },
  { id: "kick", title: "Kick" },
  { id: "youtube", title: "YouTube" },
];

const { filteredStreams, totalPages } = useSuggestionPages(
  matchingStreams,
  currentPage,
  PAGE_SIZE,
  isLoadingSuggestions,
  isLoadingMoreSuggestions
);

const isLoadingNextBatch = ref(false);

watch([currentPage, totalPages], async ([page, total]) => {
  if (total <= 1 || page < total || isLoadingNextBatch.value) return;

  if (selectedCategory.value) {
    const category = selectedCategory.value;
    if (isLoadingCategoryStreams.value || !hasMoreCategoryStreams(category)) return;
    isLoadingNextBatch.value = true;
    try {
      const more = await loadMoreCategoryStreams(category);
      if (selectedCategory.value === category && more.length > 0) {
        const catKey = category.toLowerCase();
        for (const stream of more) {
          extraStreams.value.set(`${catKey}|${stream.platform}:${stream.channel}`, {
            ...stream,
            category,
          });
        }
      }
    } finally {
      isLoadingNextBatch.value = false;
    }
    return;
  }

  if (!isLoadingSuggestions.value && !isLoadingMoreSuggestions.value && hasMoreSuggestions.value) {
    isLoadingNextBatch.value = true;
    try {
      await loadMoreSuggestions();
    } finally {
      isLoadingNextBatch.value = false;
    }
  }
});

const paginatedStreams = computed(() => {
  const start = (currentPage.value - 1) * PAGE_SIZE;
  return filteredStreams.value.slice(start, start + PAGE_SIZE);
});

const formatViewers = (count?: number) => {
  if (count === undefined || count === null) return "";
  return new Intl.NumberFormat(locale.value, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(count);
};

const handleManualRefresh = () => {
  void selectCategory(null);
  refreshSuggestions(true);
};
</script>

<template>
  <div
    v-if="suggestedStreams.length || isLoadingSuggestions"
    class="mt-6 flex flex-col items-center gap-4 animate-in fade-in slide-in-from-bottom-4 duration-700 w-full max-w-[1040px]"
  >
    <div class="flex items-center justify-between gap-2 w-full select-none">
      <!-- Platform filter -->
      <div class="flex items-center gap-1">
        <button
          type="button"
          class="px-2 py-1 rounded-md text-[10px] font-bold tracking-wider uppercase transition-colors cursor-pointer"
          :class="
            selectedPlatform === 'all'
              ? 'text-white bg-[#1f2227]'
              : 'text-gray-500 hover:text-gray-300'
          "
          :title="$t('sidebar.all')"
          :aria-pressed="selectedPlatform === 'all'"
          @click="selectPlatform('all')"
        >
          {{ $t("sidebar.all") }}
        </button>
        <button
          v-for="opt in platformOptions"
          :key="opt.id"
          type="button"
          class="p-1.5 rounded-md transition-colors cursor-pointer"
          :class="
            selectedPlatform === opt.id
              ? opt.id === 'twitch'
                ? 'text-[#9146FF] bg-[#9146ff]/10'
                : opt.id === 'kick'
                  ? 'text-[#53FC18] bg-[#53fc18]/10'
                  : 'text-[#FF0000] bg-[#FF0000]/10'
              : 'text-gray-500 hover:text-gray-300'
          "
          :title="opt.title"
          :aria-label="opt.title"
          :aria-pressed="selectedPlatform === opt.id"
          @click="selectPlatform(opt.id)"
        >
          <TwitchIcon v-if="opt.id === 'twitch'" class="size-3.5" />
          <KickIcon v-else-if="opt.id === 'kick'" class="size-3.5" />
          <YoutubeIcon v-else class="size-3.5" />
        </button>
      </div>

      <!-- Center title & refresh -->
      <div
        class="hidden sm:flex items-center gap-2 text-gray-400 text-xs font-medium uppercase tracking-widest"
      >
        <span class="w-6 h-px bg-gray-700" />
        <span>{{ $t("add.suggestions") }}</span>
        <span class="w-6 h-px bg-gray-700" />
      </div>

      <!-- Right controls: locale/global scope toggle + refresh -->
      <div class="flex items-center gap-1.5">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer"
          :class="
            discoveryScope === 'global'
              ? 'bg-white/10 text-white border-white/20'
              : 'text-gray-400 border-[#2a2d33] bg-[#14161a] hover:text-white hover:border-[#3a3f4b]'
          "
          :title="$t('add.scopeToggleTooltip')"
          :aria-pressed="discoveryScope === 'global'"
          data-testid="discovery-scope-toggle"
          @click="toggleDiscoveryScope"
        >
          <Globe v-if="discoveryScope === 'global'" class="size-3" />
          <component
            :is="currentLocaleFlag"
            v-else-if="currentLocaleFlag"
            class="size-3.5 rounded-[2px] shrink-0"
          />
          <span>{{
            discoveryScope === "global" ? $t("add.scopeGlobal") : currentLocaleLabel
          }}</span>
        </button>
        <button
          v-if="!isLoadingSuggestions"
          type="button"
          class="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
          :title="$t('empty.refresh')"
          :aria-label="$t('empty.refresh')"
          @click="handleManualRefresh"
        >
          <RotateCw aria-hidden="true" class="size-3.5" />
        </button>
        <Loader2 v-else class="size-3.5 text-gray-400 animate-spin mx-1.5" />
      </div>
    </div>

    <!-- Category filter chips -->
    <div
      class="flex items-center gap-2 overflow-x-auto w-full [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <CategorySearchPopover
        :pinned-categories="pinnedCategories"
        :is-pinned="isPinned"
        @select="selectCategory"
        @toggle-pin="togglePin"
      />
      <button
        type="button"
        class="flex-none px-3 py-1 rounded-full text-xs font-medium border transition-colors duration-150 cursor-pointer"
        :class="
          selectedCategory === null
            ? 'bg-white/10 text-white border-white/20'
            : 'text-gray-400 border-[#2a2d33] bg-[#14161a] hover:text-white hover:border-[#3a3f4b]'
        "
        @click="selectCategory(null)"
      >
        {{ $t("add.categoryAll") }}
      </button>
      <button
        v-for="category in availableCategories"
        :key="category"
        type="button"
        class="flex-none inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border transition-colors duration-150 cursor-pointer"
        :class="
          selectedCategory === category
            ? 'bg-white/10 text-white border-white/20'
            : 'text-gray-400 border-[#2a2d33] bg-[#14161a] hover:text-white hover:border-[#3a3f4b]'
        "
        @click="selectCategory(category)"
      >
        <Pin v-if="isPinned(category)" class="size-2.5 text-gray-400 fill-current shrink-0" />
        {{ category }}
        <!-- Loading spinner shown while fetching this category -->
        <svg
          v-if="selectedCategory === category && isLoadingCategoryStreams"
          class="size-3 animate-spin"
          viewBox="0 0 24 24"
          fill="none"
        >
          <circle
            class="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            stroke-width="4"
          />
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
        </svg>
      </button>
    </div>

    <!-- Static 1:1 skeleton grid (no pulse animation) while loading initial feed or empty category -->
    <div
      v-if="
        (isLoadingSuggestions && suggestedStreams.length === 0) ||
        (isLoadingCategoryStreams && paginatedStreams.length === 0)
      "
      class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 w-full"
      aria-hidden="true"
    >
      <div
        v-for="i in PAGE_SIZE"
        :key="i"
        class="flex flex-col w-full min-w-0 overflow-hidden rounded-xl bg-[#14161a] border border-[#2a2d33]"
      >
        <div class="aspect-video w-full bg-[#0f1115]" />
        <div class="p-3 pt-2 flex flex-col gap-1.5">
          <div class="flex items-center justify-between gap-2">
            <div class="h-3.5 w-2/3 rounded bg-[#1f2227]" />
            <div class="size-4 rounded-full bg-[#1f2227] shrink-0" />
          </div>
          <div class="h-3 w-1/2 rounded bg-[#1f2227]" />
          <div class="h-2.5 w-5/6 rounded bg-[#1f2227] mt-0.5" />
        </div>
      </div>
    </div>

    <div
      v-else-if="paginatedStreams.length === 0 && !isLoadingCategoryStreams"
      class="w-full py-10 text-center text-xs text-gray-500"
    >
      {{ $t("add.noMatchingStreams") }}
    </div>

    <div v-else class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4 w-full">
      <button
        v-for="stream in paginatedStreams"
        :key="`${stream.platform}:${stream.channel}`"
        class="group relative flex flex-col w-full min-w-0 overflow-hidden rounded-xl bg-[#14161a] border border-[#2a2d33] transition-all duration-300 hover:border-[#3a3f4b] hover:-translate-y-1 cursor-pointer text-left"
        @click="
          addStream(stream.channel, stream.platform, undefined, stream.displayName, stream.handle)
        "
      >
        <!-- Thumbnail -->
        <div class="relative aspect-video w-full bg-[#0f1115] overflow-hidden">
          <img
            v-if="stream.thumbnail"
            :src="stream.thumbnail.replace('{width}', '640').replace('{height}', '360')"
            class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105 opacity-90 group-hover:opacity-100"
            alt=""
          />
          <!-- Gradient Overlay -->
          <div
            class="absolute inset-0 bg-linear-to-t from-[#14161a] via-transparent to-transparent opacity-80"
          />

          <!-- Live Badge -->
          <div
            class="absolute top-1.5 left-1.5 flex items-center gap-1 px-1 py-0.5 rounded bg-red-600/95 shadow-sm"
          >
            <span class="size-1 rounded-full bg-white" />
            <span class="text-[8px] font-bold text-white leading-none uppercase">{{
              $t("nativePlayer.live")
            }}</span>
          </div>

          <!-- Viewers -->
          <div
            v-if="stream.viewerCount"
            class="absolute bottom-1.5 right-1.5 flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/70 backdrop-blur-xs border border-white/10 text-[10px] font-medium text-white/90 leading-none tabular-nums"
          >
            <span class="size-1.5 rounded-full bg-rose-500 shrink-0" />
            {{ formatViewers(stream.viewerCount) }}
          </div>
        </div>

        <!-- Info -->
        <div class="p-3 pt-2 flex flex-col gap-0.5 relative z-10">
          <div class="flex items-center justify-between gap-2">
            <span
              class="text-xs font-bold text-white truncate min-w-0 flex-1"
              :title="stream.displayName || stream.channel"
              >{{ stream.displayName || stream.channel }}</span
            >
            <component
              :is="PLATFORMS[stream.platform]?.icon"
              v-if="PLATFORMS[stream.platform]"
              :size="16"
              class="shrink-0"
              :style="{ color: PLATFORMS[stream.platform]?.color }"
            />
          </div>
          <p
            v-if="stream.category && !isGenericYoutubeCategory(stream)"
            class="text-xs text-gray-400 truncate"
            :title="stream.category"
          >
            {{ stream.category }}
          </p>
          <p
            class="text-[11px] text-gray-400 truncate mt-1 group-hover:text-gray-300 transition-colors"
            :title="stream.title"
          >
            {{ stream.title }}
          </p>
        </div>
      </button>

      <!-- Fill only the remaining slots up to PAGE_SIZE so the grid never adds an extra row -->
      <template
        v-if="
          (isLoadingNextBatch || isLoadingMoreSuggestions || isLoadingCategoryStreams) &&
          currentPage === totalPages &&
          paginatedStreams.length < PAGE_SIZE
        "
      >
        <div
          v-for="i in PAGE_SIZE - paginatedStreams.length"
          :key="`more-skeleton-${i}`"
          class="flex flex-col w-full min-w-0 overflow-hidden rounded-xl bg-[#14161a] border border-[#2a2d33]"
          aria-hidden="true"
        >
          <div class="aspect-video w-full bg-[#0f1115]" />
          <div class="p-3 pt-2 flex flex-col gap-1.5">
            <div class="flex items-center justify-between gap-2">
              <div class="h-3.5 w-2/3 rounded bg-[#1f2227]" />
              <div class="size-4 rounded-full bg-[#1f2227] shrink-0" />
            </div>
            <div class="h-3 w-1/2 rounded bg-[#1f2227]" />
            <div class="h-2.5 w-5/6 rounded bg-[#1f2227] mt-0.5" />
          </div>
        </div>
      </template>
    </div>

    <!-- Pagination -->
    <Pagination
      v-if="totalPages > 1"
      v-model:page="currentPage"
      :total="filteredStreams.length"
      :items-per-page="PAGE_SIZE"
      :sibling-count="1"
      show-edges
      class="mt-2"
    >
      <PaginationContent v-slot="{ items }" class="flex items-center justify-center gap-1">
        <PaginationPrevious
          class="size-8 p-0 flex items-center justify-center text-gray-400 hover:text-white bg-[#14161a] border border-[#2a2d33] hover:bg-[#1a1d21] hover:border-[#3a3f4b] rounded-lg transition-colors cursor-pointer"
        >
          <ChevronLeft class="size-4" />
        </PaginationPrevious>

        <template
          v-for="(item, index) in items"
          :key="item.type === 'page' ? `page-${item.value}` : `ellipsis-${index}`"
        >
          <button
            v-if="item.type === 'page'"
            type="button"
            class="size-8 flex items-center justify-center rounded-lg text-xs font-medium transition-colors border cursor-pointer"
            :class="[
              item.value === currentPage
                ? 'bg-white/10 text-white border-white/20'
                : 'text-gray-400 hover:text-white bg-[#14161a] border-[#2a2d33] hover:bg-[#1a1d21] hover:border-[#3a3f4b]',
            ]"
            @click="currentPage = item.value"
          >
            {{ item.value }}
          </button>
          <PaginationEllipsis
            v-else
            :index="index"
            class="size-8 flex items-center justify-center text-gray-500"
          />
        </template>

        <PaginationNext
          class="size-8 p-0 flex items-center justify-center text-gray-400 hover:text-white bg-[#14161a] border border-[#2a2d33] hover:bg-[#1a1d21] hover:border-[#3a3f4b] rounded-lg transition-colors cursor-pointer"
        >
          <ChevronRight class="size-4" />
        </PaginationNext>

        <Loader2
          v-if="isLoadingNextBatch || isLoadingMoreSuggestions"
          class="size-3.5 text-gray-400 animate-spin ml-1"
        />
      </PaginationContent>
    </Pagination>
  </div>
</template>

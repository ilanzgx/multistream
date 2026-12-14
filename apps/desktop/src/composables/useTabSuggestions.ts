import { computed, onScopeDispose, ref, watch, type Ref } from "vue";
import { useStorage } from "@vueuse/core";
import type { SuggestedStream } from "./useLiveStatus";

export type SuggestionPlatformFilter = "all" | "twitch" | "kick" | "youtube";

const MAX_PINNED_CATEGORIES = 12;

export function usePinnedCategories() {
  const pinnedCategories = useStorage<string[]>("multistream-pinned-categories", []);

  const isPinned = (category: string): boolean => {
    const lower = category.toLowerCase().trim();
    return pinnedCategories.value.some((c) => c.toLowerCase().trim() === lower);
  };

  const togglePin = (category: string): void => {
    const clean = category.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    const existingIndex = pinnedCategories.value.findIndex((c) => c.toLowerCase().trim() === lower);
    if (existingIndex !== -1) {
      pinnedCategories.value = pinnedCategories.value.filter((_, idx) => idx !== existingIndex);
      return;
    }
    if (pinnedCategories.value.length >= MAX_PINNED_CATEGORIES) return;
    pinnedCategories.value = [...pinnedCategories.value, clean];
  };

  return { pinnedCategories, isPinned, togglePin };
}

export function useSuggestionPages(
  matches: Ref<SuggestedStream[]>,
  currentPage: Ref<number>,
  pageSize: number,
  loading: Ref<boolean>,
  loadingMore: Ref<boolean>
) {
  // Keep the last populated page visible while a partial refresh cannot fill it yet.
  const filteredStreams = computed<SuggestedStream[]>((previous) => {
    const start = (currentPage.value - 1) * pageSize;
    if (
      start > 0 &&
      (loading.value || loadingMore.value) &&
      matches.value.length <= start &&
      previous?.[start]
    ) {
      return previous;
    }
    return matches.value;
  });
  const totalPages = computed(() =>
    Math.max(1, Math.ceil(filteredStreams.value.length / pageSize))
  );
  watch([totalPages, loading, loadingMore], ([total, initial, more]) => {
    if (!initial && !more && currentPage.value > total) currentPage.value = total;
  });
  return { filteredStreams, totalPages };
}

export function useTabSuggestions(fetchCategory: (category: string) => Promise<SuggestedStream[]>) {
  const currentPage = ref(1);
  const selectedCategory = ref<string | null>(null);
  const selectedPlatform = ref<SuggestionPlatformFilter>("all");
  const extraStreams = ref(new Map<string, SuggestedStream>());
  const isLoadingCategoryStreams = ref(false);
  let fetchVersion = 0;

  function selectPlatform(platform: SuggestionPlatformFilter) {
    selectedPlatform.value = platform;
    currentPage.value = 1;
  }

  async function selectCategory(category: string | null) {
    const version = ++fetchVersion;
    selectedCategory.value = category;
    currentPage.value = 1;
    isLoadingCategoryStreams.value = !!category;
    if (!category) return;

    try {
      const results = await fetchCategory(category);
      if (version !== fetchVersion) return;

      const catKey = category.toLowerCase();
      for (const stream of results) {
        const key = `${catKey}|${stream.platform}:${stream.channel}`;
        extraStreams.value.set(key, { ...stream, category });
      }
    } finally {
      if (version === fetchVersion) isLoadingCategoryStreams.value = false;
    }
  }

  onScopeDispose(() => {
    fetchVersion++;
  });

  return {
    currentPage,
    selectedCategory,
    selectedPlatform,
    extraStreams,
    isLoadingCategoryStreams,
    selectCategory,
    selectPlatform,
  };
}

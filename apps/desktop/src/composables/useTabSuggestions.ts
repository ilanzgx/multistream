import { computed, onScopeDispose, ref, watch, type Ref } from "vue";
import type { SuggestedStream } from "./useLiveStatus";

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
  const extraStreams = ref(new Map<string, SuggestedStream>());
  const isLoadingCategoryStreams = ref(false);
  let fetchVersion = 0;

  async function selectCategory(category: string | null) {
    const version = ++fetchVersion;
    selectedCategory.value = category;
    currentPage.value = 1;
    isLoadingCategoryStreams.value = !!category;
    if (!category) return;

    try {
      const results = await fetchCategory(category);
      if (version !== fetchVersion) return;

      for (const stream of results) {
        const key = `${stream.platform}:${stream.channel}`;
        // Keep the selected label when providers use different names for the same category.
        if (!extraStreams.value.has(key)) extraStreams.value.set(key, { ...stream, category });
      }
    } finally {
      if (version === fetchVersion) isLoadingCategoryStreams.value = false;
    }
  }

  onScopeDispose(() => {
    fetchVersion++;
  });

  return { currentPage, selectedCategory, extraStreams, isLoadingCategoryStreams, selectCategory };
}

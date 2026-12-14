import { effectScope, nextTick, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import type { SuggestedStream } from "../useLiveStatus";
import { usePinnedCategories, useSuggestionPages, useTabSuggestions } from "../useTabSuggestions";

const stream: SuggestedStream = {
  platform: "twitch",
  channel: "one",
  title: "Live",
  category: "Original",
  viewerCount: 10,
};

function createTab(fetchCategory: (category: string) => Promise<SuggestedStream[]>) {
  const scope = effectScope();
  const state = scope.run(() => useTabSuggestions(fetchCategory));
  if (!state) throw new Error("Missing tab state");
  return { ...state, close: () => scope.stop() };
}

describe("tab suggestions", () => {
  it.each([8, 3])("keeps page 8 until a shared refresh settles at %i pages", async (finalCount) => {
    // Arrange
    const scope = effectScope();
    const list = ref(Array.from({ length: 8 }, () => stream));
    const page = ref(8);
    const loading = ref(false);
    const more = ref(false);
    const pages = scope.run(() => useSuggestionPages(list, page, 1, loading, more));

    // Act
    loading.value = true;
    list.value = [];
    await nextTick();
    const initialPage = page.value;
    list.value = [stream, stream, stream];
    loading.value = false;
    more.value = true;
    await nextTick();
    const partialPage = page.value;
    const visibleCount = pages?.filteredStreams.value.length;
    list.value = Array.from({ length: finalCount }, () => stream);
    more.value = false;
    await nextTick();
    scope.stop();

    // Assert
    expect(initialPage).toBe(8);
    expect(partialPage).toBe(8);
    expect(visibleCount).toBe(8);
    expect(page.value).toBe(finalCount);
  });

  it("isolates filters, extra results and pagination across three empty tabs", async () => {
    // Arrange
    const fetchCategory = vi.fn(async () => [stream]);
    const a = createTab(fetchCategory);
    const b = createTab(fetchCategory);
    const c = createTab(fetchCategory);

    // Act
    await a.selectCategory("Games");
    a.currentPage.value = 3;
    await b.selectCategory("Music");
    await b.selectCategory(null);

    // Assert
    expect(a.selectedCategory.value).toBe("Games");
    expect(a.currentPage.value).toBe(3);
    expect(a.extraStreams.value.get("games|twitch:one")?.category).toBe("Games");
    expect(b.extraStreams.value.get("music|twitch:one")?.category).toBe("Music");
    expect(b.selectedCategory.value).toBeNull();
    expect(c.extraStreams.value.size).toBe(0);
    expect(c.currentPage.value).toBe(1);
    expect(stream.category).toBe("Original");
    expect(fetchCategory).toHaveBeenCalledTimes(2);
    a.close();
    b.close();
    c.close();
  });

  it.each(["reset", "close"])("ignores late responses after %s", async (action) => {
    // Arrange
    const tab = createTab(async () => [stream]);
    const other = createTab(async () => [stream]);

    // Act
    const pending = tab.selectCategory("Games");
    const loadingInOther = other.isLoadingCategoryStreams.value;
    if (action === "close") tab.close();
    else await tab.selectCategory(null);
    await pending;

    // Assert
    expect(loadingInOther).toBe(false);
    expect(tab.extraStreams.value.size).toBe(0);
    if (action === "reset") expect(tab.isLoadingCategoryStreams.value).toBe(false);
    tab.close();
    other.close();
  });

  it("isolates selectedPlatform per tab and resets currentPage on switch", () => {
    // Arrange
    const tabA = createTab(async () => []);
    const tabB = createTab(async () => []);
    tabA.currentPage.value = 3;

    // Act
    tabA.selectPlatform("kick");
    tabB.selectPlatform("twitch");

    // Assert
    expect(tabA.selectedPlatform.value).toBe("kick");
    expect(tabA.currentPage.value).toBe(1);
    expect(tabB.selectedPlatform.value).toBe("twitch");
    tabA.close();
    tabB.close();
  });

  it("pins, deduplicates case-insensitively, and unpins categories", () => {
    // Arrange
    localStorage.removeItem("multistream-pinned-categories");
    const { pinnedCategories, isPinned, togglePin } = usePinnedCategories();

    // Act
    togglePin("Counter-Strike 2");
    togglePin("VALORANT");

    // Assert
    expect(pinnedCategories.value).toEqual(["Counter-Strike 2", "VALORANT"]);
    expect(isPinned("counter-strike 2")).toBe(true);

    // Act - unpin case-insensitively
    togglePin("counter-strike 2");

    // Assert
    expect(pinnedCategories.value).toEqual(["VALORANT"]);
    expect(isPinned("Counter-Strike 2")).toBe(false);
  });
});

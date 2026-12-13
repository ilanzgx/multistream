import { effectScope } from "vue";
import { describe, expect, it, vi } from "vitest";
import type { SuggestedStream } from "../useLiveStatus";
import { useTabSuggestions } from "../useTabSuggestions";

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
    expect(a.extraStreams.value.get("twitch:one")?.category).toBe("Games");
    expect(b.extraStreams.value.get("twitch:one")?.category).toBe("Music");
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
});

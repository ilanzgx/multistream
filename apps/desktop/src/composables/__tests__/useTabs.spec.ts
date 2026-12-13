import { effectScope, type EffectScope } from "vue";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { useTabs, MAX_TABS, MAX_GLOBAL_STREAMS } from "../useTabs";
import type { Stream } from "../useStreams";

describe("useTabs composable unit tests", () => {
  let scope: EffectScope;
  let sut: ReturnType<typeof useTabs>;

  beforeEach(() => {
    localStorage.clear();
    scope = effectScope();
    sut = scope.run(() => useTabs())!;
    sut.resetTabs();
  });

  afterEach(() => {
    scope?.stop();
  });

  it("keeps tab state shared until the last consumer leaves", () => {
    // Arrange
    const second = effectScope();
    const consumer = second.run(useTabs);

    // Act
    scope.stop();
    const remaining = second.run(useTabs);
    second.stop();
    scope = effectScope();
    const fresh = scope.run(useTabs);

    // Assert
    expect(consumer).toBe(sut);
    expect(remaining).toBe(sut);
    expect(fresh).not.toBe(sut);
  });

  it("should initialize with one default tab", () => {
    // Arrange & Act
    const { tabs, activeTabId, hasMultipleTabs } = sut;

    // Assert
    expect(tabs.value.length).toBe(1);
    expect(activeTabId.value).toBe(tabs.value[0]?.id);
    expect(hasMultipleTabs.value).toBe(false);
  });

  it("should migrate legacy localStorage streams, focus and selectedChat into the first tab", () => {
    // Arrange
    scope.stop();
    localStorage.clear();
    const legacyStreams: Stream[] = [{ id: "legacy-1", channel: "gaules", platform: "twitch" }];
    localStorage.setItem("streams", JSON.stringify(legacyStreams));
    localStorage.setItem("multistream-focused-id", "legacy-1");
    localStorage.setItem("preferences.selectedChat", "twitch:gaules");

    // Act
    scope = effectScope();
    const migrated = scope.run(() => useTabs())!;

    // Assert
    expect(migrated.tabs.value.length).toBe(1);
    expect(migrated.activeTab.value.streams).toEqual(legacyStreams);
    expect(migrated.activeTab.value.focusedStreamId).toBe("legacy-1");
    expect(migrated.activeTab.value.selectedChat).toBe("twitch:gaules");
  });

  it("restores the original position, stream order, chat and focus with fresh player IDs", () => {
    // Arrange
    sut.createTab({
      name: "Sports",
      initialStreams: [
        { id: "a", platform: "custom", channel: "A", iframeUrl: "https://example.com/live" },
        { id: "b", platform: "youtube", channel: "B", displayName: "Game", handle: "game" },
      ],
    });
    sut.setActiveTabFocusedStreamId("b");
    sut.setActiveTabSelectedChat("youtube:B");
    const original = sut.activeTab.value;
    sut.createTab();
    sut.closeTab(original.id);

    // Act
    const result = sut.restoreClosedTab();
    const restored = sut.activeTab.value;

    // Assert
    expect(result).toBe("restored");
    expect(sut.tabs.value[1]).toBe(restored);
    expect(restored.name).toBe("Sports");
    expect(restored.selectedChat).toBe("youtube:B");
    expect(restored.focusedStreamId).toBe(restored.streams[1]?.id);
    expect(sut.isTabMounted(restored.id)).toBe(true);
    expect(restored.streams).toHaveLength(2);
    restored.streams.forEach((stream, index) => {
      expect(stream.id).not.toBe(original.streams[index]?.id);
      expect(stream).toEqual({ ...original.streams[index], id: stream.id });
    });
  });

  it("keeps only the last twelve closures and restores empty tabs newest first", () => {
    // Arrange
    for (let i = 0; i <= MAX_TABS; i++) {
      sut.createTab({ name: String(i) });
      sut.closeTab(sut.activeTabId.value);
    }

    // Act
    const names = Array.from({ length: MAX_TABS - 1 }, () => {
      sut.restoreClosedTab();
      return sut.activeTab.value.name;
    });
    const blocked = sut.restoreClosedTab();
    sut.closeTab(sut.activeTabId.value);
    sut.resetTabs();

    // Assert
    expect(names).toEqual(Array.from({ length: MAX_TABS - 1 }, (_, i) => String(MAX_TABS - i)));
    expect(blocked).toBe("maxTabs");
    expect(sut.restoreClosedTab()).toBe("empty");
  });

  it("preserves the entire history entry on a duplicate or stream limit conflict", () => {
    // Arrange
    const original: Stream = { id: "original", platform: "kick", channel: "Example" };
    sut.createTab({ initialStreams: [original] });
    sut.closeTab(sut.activeTabId.value);
    sut.setActiveTabStreams([{ ...original, id: "other", channel: "example" }]);

    // Act
    const duplicate = sut.restoreClosedTab();
    sut.setActiveTabStreams(
      Array.from({ length: MAX_GLOBAL_STREAMS }, (_, i) => ({
        id: String(i),
        channel: String(i),
        platform: "twitch",
      }))
    );
    const full = sut.restoreClosedTab();
    sut.setActiveTabStreams([]);
    const retry = sut.restoreClosedTab();

    // Assert
    expect(duplicate).toBe("duplicate");
    expect(full).toBe("maxStreams");
    expect(retry).toBe("restored");
    expect(sut.activeTab.value.streams[0]?.channel).toBe("Example");
    expect(sut.restoreClosedTab()).toBe("empty");
  });

  it("should create, switch, cycle, and respect MAX_TABS limit", () => {
    // Arrange
    const { tabs, activeTabId, createTab, switchTab, cycleTab, switchTabByIndex } = sut;
    const firstId = activeTabId.value;

    // Act
    const second = createTab({ name: "Esports" });

    // Assert
    expect(second).not.toBeNull();
    expect(tabs.value.length).toBe(2);
    expect(activeTabId.value).toBe(second?.id);
    expect(second?.name).toBe("Esports");

    // Act: cycle forward wraps to first
    cycleTab(1);
    expect(activeTabId.value).toBe(firstId);

    // Act: cycle backward wraps to second
    cycleTab(-1);
    expect(activeTabId.value).toBe(second?.id);

    // Act: switch by index
    expect(switchTabByIndex(0)).toBe(true);
    expect(activeTabId.value).toBe(firstId);
    expect(switchTabByIndex(99)).toBe(false);

    // Act: direct switch
    expect(switchTab(second!.id)).toBe(true);
    expect(switchTab("non-existent")).toBe(false);

    // Act: fill up to MAX_TABS
    while (tabs.value.length < MAX_TABS) {
      createTab({ switchTo: false });
    }
    const overflow = createTab();

    // Assert
    expect(tabs.value.length).toBe(MAX_TABS);
    expect(overflow).toBeNull();
  });

  it("should close a tab, select adjacent tab, and refuse closing the last remaining tab", () => {
    // Arrange
    const { tabs, activeTabId, createTab, closeTab } = sut;
    const firstId = tabs.value[0]!.id;
    const second = createTab({
      initialStreams: [{ id: "s-2", channel: "xqc", platform: "kick" }],
    })!;
    const third = createTab()!;

    // Act: close middle tab while active
    sut.switchTab(second.id);
    const removed = closeTab(second.id);

    // Assert
    expect(removed?.length).toBe(1);
    expect(removed?.[0]?.id).toBe("s-2");
    expect(tabs.value.length).toBe(2);
    expect(activeTabId.value).toBe(third.id);

    // Act: close third tab, then attempt to close last tab
    closeTab(third.id);
    const lastAttempt = closeTab(firstId);

    // Assert
    expect(tabs.value.length).toBe(1);
    expect(activeTabId.value).toBe(firstId);
    expect(lastAttempt).toBeNull();
  });

  it("should rename and reorder tabs cleanly", () => {
    // Arrange
    const { tabs, createTab, renameTab, reorderTabs } = sut;
    const firstId = tabs.value[0]!.id;
    const second = createTab({ name: "Second" })!;

    // Act
    renameTab(firstId, "  Main Watch  ");
    reorderTabs(0, 1);

    // Assert
    expect(tabs.value[0]?.id).toBe(second.id);
    expect(tabs.value[1]?.id).toBe(firstId);
    expect(tabs.value[1]?.name).toBe("Main Watch");

    // Act: blank rename resets to auto label (null)
    renameTab(firstId, "   ");

    // Assert
    expect(tabs.value[1]?.name).toBeNull();
  });

  it("should move a stream to another tab and to a new tab preserving stream id and clearing source focus", () => {
    // Arrange
    const {
      tabs,
      activeTabId,
      createTab,
      setActiveTabStreams,
      setActiveTabFocusedStreamId,
      moveStreamToTab,
      moveStreamToNewTab,
    } = sut;
    const streamA: Stream = { id: "keep-id-1", channel: "gaules", platform: "twitch" };
    const streamB: Stream = { id: "keep-id-2", channel: "alanzoka", platform: "twitch" };
    setActiveTabStreams([streamA, streamB]);
    setActiveTabFocusedStreamId(streamA.id);
    const second = createTab({ switchTo: false })!;

    // Act: move streamA to second tab
    const moved = moveStreamToTab(streamA.id, second.id);

    // Assert
    expect(moved).toBe(true);
    expect(tabs.value[0]?.streams.map((s) => s.id)).toEqual(["keep-id-2"]);
    expect(tabs.value[0]?.focusedStreamId).toBeNull();
    expect(tabs.value[1]?.streams.map((s) => s.id)).toEqual(["keep-id-1"]);

    // Act: move streamB to a brand new tab
    const newTab = moveStreamToNewTab(streamB.id);

    // Assert
    expect(newTab).not.toBeNull();
    expect(activeTabId.value).toBe(newTab?.id);
    expect(newTab?.streams.map((s) => s.id)).toEqual(["keep-id-2"]);
    expect(tabs.value[0]?.streams.length).toBe(0);
  });

  it("should lazy-mount only active/visited tabs and keep visited tabs mounted", () => {
    // Arrange
    const {
      activeTabId,
      allStreams,
      mountedStreams,
      isTabMounted,
      setActiveTabStreams,
      createTab,
      switchTab,
      closeTab,
      resetTabs,
    } = sut;
    const firstId = activeTabId.value;
    setActiveTabStreams([{ id: "s-1", channel: "gaules", platform: "twitch" }]);
    const dormant = createTab({
      switchTo: false,
      initialStreams: [{ id: "s-2", channel: "xqc", platform: "kick" }],
    })!;

    // Assert: only active tab is mounted initially, while allStreams exposes both
    expect(isTabMounted(firstId)).toBe(true);
    expect(isTabMounted(dormant.id)).toBe(false);
    expect(mountedStreams.value.map((s) => s.id)).toEqual(["s-1"]);
    expect(allStreams.value.map((s) => s.id)).toEqual(["s-1", "s-2"]);

    // Act: visit dormant tab, then switch back to first tab
    switchTab(dormant.id);
    switchTab(firstId);

    // Assert: both tabs remain mounted (keep-alive) once visited
    expect(isTabMounted(dormant.id)).toBe(true);
    expect(mountedStreams.value.map((s) => s.id)).toEqual(["s-1", "s-2"]);

    // Act: close second tab
    closeTab(dormant.id);

    // Assert: closed tab is removed from mounted state
    expect(isTabMounted(dormant.id)).toBe(false);
    expect(mountedStreams.value.map((s) => s.id)).toEqual(["s-1"]);

    // Act: reset tabs
    resetTabs();

    // Assert: old tab is cleared and fresh tab is mounted
    expect(isTabMounted(firstId)).toBe(false);
    expect(isTabMounted(activeTabId.value)).toBe(true);
    expect(mountedStreams.value).toEqual([]);
  });

  it("should mark destination tab as mounted when moving a stream to a dormant tab", () => {
    // Arrange
    const { mountedStreams, isTabMounted, setActiveTabStreams, createTab, moveStreamToTab } = sut;
    const streamA: Stream = { id: "kick-1", channel: "xqc", platform: "kick" };
    const streamB: Stream = { id: "kick-2", channel: "coringa", platform: "kick" };
    setActiveTabStreams([streamA, streamB]);
    const dormant = createTab({ switchTo: false })!;
    expect(isTabMounted(dormant.id)).toBe(false);

    // Act
    const moved = moveStreamToTab(streamA.id, dormant.id);

    // Assert: destination tab becomes mounted so the moved stream never enters the graveyard
    expect(moved).toBe(true);
    expect(isTabMounted(dormant.id)).toBe(true);
    expect(mountedStreams.value.map((s) => s.id)).toEqual(["kick-2", "kick-1"]);
  });
});

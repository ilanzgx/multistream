import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { PickerEmote } from "../useRecentEmotes";

const mockGet = vi.fn();
const mockSet = vi.fn();
const mockSave = vi.fn();
const mockLoad = vi.fn();

vi.mock("@tauri-apps/plugin-store", () => ({
  load: (...args: unknown[]) => mockLoad(...args),
}));

describe("useRecentEmotes", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockGet.mockResolvedValue(undefined);
    mockSet.mockResolvedValue(undefined);
    mockSave.mockResolvedValue(undefined);
    mockLoad.mockResolvedValue({
      get: mockGet,
      set: mockSet,
      save: mockSave,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("adds emotes and respects MAX_RECENTS limit of 24", async () => {
    // Arrange
    const { useRecentEmotes } = await import("../useRecentEmotes");
    const { recentEmotes, addRecent } = useRecentEmotes();
    await Promise.resolve();

    // Act
    for (let i = 0; i < 26; i++) {
      addRecent({ id: `id-${i}`, name: `name-${i}`, url: "url", provider: "global" });
    }

    // Assert
    expect(recentEmotes.value.length).toBe(24);
    expect(recentEmotes.value[0]?.name).toBe("name-25");
  });

  it("moves existing emote to the top when added again and separates by provider", async () => {
    // Arrange
    const { useRecentEmotes } = await import("../useRecentEmotes");
    const { recentEmotes, addRecent } = useRecentEmotes();
    await Promise.resolve();

    // Act
    addRecent({ id: "1", name: "Kappa", url: "url1", provider: "global" });
    addRecent({ id: "1", name: "Kappa7TV", url: "url2", provider: "7tv" });
    addRecent({ id: "1", name: "Kappa", url: "url1", provider: "global" });

    // Assert
    expect(recentEmotes.value.length).toBe(2);
    expect(recentEmotes.value[0]?.provider).toBe("global");
    expect(recentEmotes.value[1]?.provider).toBe("7tv");
  });

  it("debounces persistence to store so rapid additions only save once", async () => {
    // Arrange
    const { useRecentEmotes } = await import("../useRecentEmotes");
    const { addRecent } = useRecentEmotes();
    await Promise.resolve();

    // Act
    addRecent({ id: "1", name: "Kappa", url: "url1", provider: "global" });
    addRecent({ id: "2", name: "LUL", url: "url2", provider: "global" });
    expect(mockSave).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);

    // Assert
    expect(mockSet).toHaveBeenCalledTimes(1);
    expect(mockSet).toHaveBeenCalledWith("recents", [
      { id: "2", name: "LUL", url: "url2", provider: "global" },
      { id: "1", name: "Kappa", url: "url1", provider: "global" },
    ]);
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("merges saved emotes from disk with emotes added before hydration completes", async () => {
    // Arrange
    let resolveLoad!: (store: unknown) => void;
    mockLoad.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLoad = resolve;
      })
    );
    const saved: PickerEmote[] = [
      { id: "1", name: "Kappa", url: "old-url", provider: "global" },
      { id: "2", name: "KEKW", url: "url2", provider: "7tv" },
    ];
    mockGet.mockResolvedValueOnce(saved);

    const { useRecentEmotes } = await import("../useRecentEmotes");
    const { recentEmotes, addRecent, isLoaded } = useRecentEmotes();

    // Act - user adds an emote before disk load finishes
    addRecent({ id: "1", name: "Kappa", url: "fresh-url", provider: "global" });
    resolveLoad({ get: mockGet, set: mockSet, save: mockSave });
    await vi.waitFor(() => expect(isLoaded.value).toBe(true));

    // Assert - keeps fresh entry first, appends non-duplicate saved entry
    expect(recentEmotes.value).toEqual([
      { id: "1", name: "Kappa", url: "fresh-url", provider: "global" },
      { id: "2", name: "KEKW", url: "url2", provider: "7tv" },
    ]);
  });

  it("handles store load errors gracefully and keeps working in memory", async () => {
    // Arrange
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoad.mockRejectedValueOnce(new Error("corrupt store"));

    const { useRecentEmotes } = await import("../useRecentEmotes");
    const { recentEmotes, addRecent, isLoaded } = useRecentEmotes();

    // Act
    await vi.waitFor(() => expect(isLoaded.value).toBe(true));
    addRecent({ id: "9", name: "Pog", url: "url9", provider: "bttv" });

    // Assert
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    expect(recentEmotes.value).toEqual([{ id: "9", name: "Pog", url: "url9", provider: "bttv" }]);
  });
});

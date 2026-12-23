import { effectScope, ref, type EffectScope } from "vue";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useGallery } from "../useGallery";
import { toast } from "../useToast";
import type { GalleryItem, GalleryPage } from "@/lib/gallery";

interface MockRecentEntry {
  resultId: string;
  filename: string;
}

const recentRef = ref<MockRecentEntry[]>([]);

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (s: string) => s }) }));
vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: vi.fn(),
}));
vi.mock("../useRecordingRules", () => ({ useRecordingRules: () => ({ rules: ref({}) }) }));
vi.mock("../usePreferences", () => ({
  usePreferences: () => ({ recordingPath: ref(""), recordingPaths: ref([]) }),
}));
vi.mock("../useRecording", () => ({ useRecording: () => ({ recent: recentRef }) }));
vi.mock("../useToast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

function item(id: string, video = false, overrides: Partial<GalleryItem> = {}): GalleryItem {
  return {
    id,
    video,
    name: id,
    platform: "kick",
    size: 90,
    channel: "test",
    date: 0,
    resultId: null,
    renamed: false,
    ...overrides,
  };
}
function page(n: number, ...items: GalleryItem[]): GalleryPage {
  return {
    items,
    page: n,
    total: 24,
    all: 24,
    videos: 1,
    folders: [],
    unavailable: [],
    bytes: 200,
  };
}

describe("useGallery", () => {
  let scope: EffectScope;
  let api: ReturnType<typeof useGallery>;

  beforeEach(() => {
    vi.stubGlobal("window", { removeEventListener: vi.fn() });
    vi.mocked(invoke).mockReset();
    vi.mocked(toast.error).mockReset();
    vi.mocked(toast.success).mockReset();
    recentRef.value = [];
    scope = effectScope();
    api = scope.run(() => useGallery(() => ""))!;
  });

  afterEach(() => {
    scope.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not replace the active page with a slower previous response", async () => {
    // Arrange
    let finish!: (p: GalleryPage) => void;
    vi.mocked(invoke)
      .mockReturnValueOnce(
        new Promise<GalleryPage>((resolve) => {
          finish = resolve;
        })
      )
      .mockResolvedValueOnce(page(2, item("b")));

    // Act
    const first = api.load(1);
    await api.load(2);
    finish(page(1, item("a")));
    await first;

    // Assert
    expect(api.page.value).toBe(2);
    expect(api.listing.value?.items[0]?.id).toBe("b");
  });

  it("selects only the visible page while retaining existing selections", async () => {
    // Arrange
    vi.mocked(invoke)
      .mockResolvedValueOnce(page(1, item("a")))
      .mockResolvedValueOnce(page(2, item("b")));
    await api.load(1);

    // Act
    api.toggleAll();
    await api.load(2);
    api.toggleAll();
    const both = [...api.selected.keys()];
    api.toggleAll();

    // Assert
    expect(both).toEqual(["a", "b"]);
    expect([...api.selected.keys()]).toEqual(["a"]);
  });

  it("skips videos across a page boundary and restores the grid position", async () => {
    // Arrange
    const a = item("a");
    vi.mocked(invoke)
      .mockResolvedValueOnce(page(1, a, item("video", true)))
      .mockResolvedValueOnce(page(2, item("b")));
    await api.load(1);
    api.choose(a, 0, {} as MouseEvent);

    // Act
    await api.move(1);
    const viewed = api.viewer.value?.id;
    api.closeViewer();

    // Assert
    expect(viewed).toBe("b");
    expect(api.page.value).toBe(1);
    expect(api.viewer.value).toBeUndefined();
  });

  it("requires confirmation before sending selected media to trash", async () => {
    // Arrange
    const a = item("a");

    // Act
    await api.action(a, "trash");

    // Assert
    expect(api.deleting.value).toEqual([a]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("supports ctrl toggle and shift range selection in choose, and opens videos directly", async () => {
    // Arrange
    const a = item("a");
    const b = item("b");
    const c = item("c");
    const vid = item("vid.mp4", true);
    vi.mocked(invoke)
      .mockResolvedValueOnce(page(1, a, b, c, vid))
      .mockResolvedValueOnce("");
    await api.load(1);

    // Act - plain click on video triggers open action
    api.choose(vid, 3, {} as MouseEvent);

    // Assert
    expect(invoke).toHaveBeenCalledWith("gallery_action", {
      id: "vid.mp4",
      action: "open",
      name: undefined,
    });

    // Act - ctrl click selects anchor, shift click selects range [0..2], ctrl click deselects b
    api.choose(a, 0, { ctrlKey: true } as MouseEvent);
    api.choose(c, 2, { shiftKey: true } as MouseEvent);
    api.choose(b, 1, { ctrlKey: true } as MouseEvent);

    // Assert
    expect(api.selecting.value).toBe(true);
    expect([...api.selected.keys()]).toEqual(["a", "c"]);
  });

  it("resolves details path, prepares rename stem, and copies path to clipboard", async () => {
    // Arrange
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const shot = item("shot-1", false, { name: "clip_2026.png" });
    vi.mocked(invoke)
      .mockResolvedValueOnce("D:\\Multistream\\clip_2026.png")
      .mockResolvedValueOnce("D:\\Multistream\\clip_2026.png");

    // Act
    await api.action(shot, "details");
    await Promise.resolve();
    await api.action(shot, "rename");
    await api.action(shot, "path");

    // Assert
    expect(api.details.value).toBe(true);
    expect(api.viewer.value?.id).toBe("shot-1");
    expect(api.path.value).toBe("D:\\Multistream\\clip_2026.png");
    expect(api.stem.value).toBe("clip_2026");
    expect(api.renaming.value?.id).toBe("shot-1");
    expect(writeText).toHaveBeenCalledWith("D:\\Multistream\\clip_2026.png");
    expect(toast.success).toHaveBeenCalledWith("gallery.copied");
  });

  it("syncs recent recordings when renaming or trashing items and reports partial errors", async () => {
    // Arrange
    recentRef.value = [
      { resultId: "r-1", filename: "old.mp4" },
      { resultId: "r-2", filename: "trash_me.mp4" },
    ];
    const renameTarget = item("id-1", true, { resultId: "r-1", name: "old.mp4" });
    const trashTarget = item("id-2", true, { resultId: "r-2", name: "trash_me.mp4" });
    const failingTarget = item("id-3", true);

    vi.mocked(invoke)
      .mockResolvedValueOnce("D:\\Multistream\\renamed.mp4") // rename r-1
      .mockResolvedValueOnce(page(1, renameTarget)) // refresh after rename
      .mockResolvedValueOnce("") // trash r-2
      .mockRejectedValueOnce(new Error("locked")) // trash id-3 fails
      .mockResolvedValueOnce(page(1, renameTarget)); // refresh after trash

    // Act
    api.renaming.value = renameTarget;
    await api.mutate([renameTarget], "renamed");
    await api.mutate([trashTarget, failingTarget]);

    // Assert
    expect(api.renaming.value).toBeUndefined();
    expect(recentRef.value).toHaveLength(1);
    expect(recentRef.value[0]?.filename).toBe("renamed.mp4");
    expect(toast.error).toHaveBeenCalledWith("gallery.failed");
  });

  it("debounces filter changes and resets selection before reloading page 1", async () => {
    // Arrange
    vi.useFakeTimers();
    vi.mocked(invoke)
      .mockResolvedValueOnce(page(1, item("a")))
      .mockResolvedValueOnce(page(1, item("matched")));
    await api.load(1);
    api.choose(item("a"), 0, { ctrlKey: true } as MouseEvent);
    expect(api.selecting.value).toBe(true);

    // Act
    api.filters.search = "matched";
    expect(api.selecting.value).toBe(false);
    expect(api.selected.size).toBe(0);
    expect(invoke).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(140);

    // Assert
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(api.listing.value?.items[0]?.id).toBe("matched");
  });

  it("removes unavailable folder and refreshes, or shows error toast on failure", async () => {
    // Arrange
    vi.mocked(invoke)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(page(1))
      .mockRejectedValueOnce(new Error("io error"));

    // Act
    await api.folder("E:\\Missing");
    await api.folder("F:\\Missing");

    // Assert
    expect(invoke).toHaveBeenCalledWith("gallery_folder", { remove: "E:\\Missing" });
    expect(toast.error).toHaveBeenCalledWith("gallery.failed");
  });

  it("defers external refresh while viewer is open and refreshes when viewer closes", async () => {
    // Arrange
    const shot = item("shot-1");
    vi.mocked(invoke)
      .mockResolvedValueOnce(page(1, shot))
      .mockResolvedValueOnce(page(1, shot, item("shot-2")));
    await api.load(1);
    api.choose(shot, 0, {} as MouseEvent);

    // Act - trigger external change via recent watcher while viewer is open
    recentRef.value = [{ resultId: "r-new", filename: "new.mp4" }];
    await Promise.resolve();

    // Assert - did not interrupt open viewer
    expect(invoke).toHaveBeenCalledTimes(1);

    // Act - closing viewer flushes deferred scan
    api.closeViewer();
    await Promise.resolve();

    // Assert
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});

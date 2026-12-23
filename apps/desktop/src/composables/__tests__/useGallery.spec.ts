import { effectScope, ref, type EffectScope } from "vue";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useGallery } from "../useGallery";
import type { GalleryItem, GalleryPage } from "@/lib/gallery";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (s: string) => s }) }));
vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: vi.fn(),
}));
vi.mock("../useRecordingRules", () => ({ useRecordingRules: () => ({ rules: ref({}) }) }));
vi.mock("../usePreferences", () => ({ usePreferences: () => ({ recordingPath: ref("") }) }));
vi.mock("../useRecording", () => ({ useRecording: () => ({ recent: ref([]) }) }));
vi.mock("../useToast", () => ({ toast: { error: vi.fn() } }));

function item(id: string, video = false): GalleryItem {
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
let scope: EffectScope;
let api: ReturnType<typeof useGallery>;
beforeEach(() => {
  vi.stubGlobal("window", { removeEventListener: vi.fn() });
  vi.mocked(invoke).mockReset();
  scope = effectScope();
  api = scope.run(() => useGallery(() => ""))!;
});
afterEach(() => {
  scope.stop();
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

import { computed, onMounted, onScopeDispose, reactive, ref, shallowRef, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "vue-i18n";
import { useRecordingRules } from "./useRecordingRules";
import { useRecording } from "./useRecording";
import { usePreferences } from "./usePreferences";
import { dataUrlToUint8Array } from "./useScreenshot";
import { toast } from "./useToast";
import {
  defaults,
  galleryAction,
  galleryQuery,
  knownFolders,
  preview,
  PAGE_SIZE,
  type GalleryItem,
  type GalleryPage,
} from "@/lib/gallery";

export type GalleryMenuAction =
  | "open"
  | "reveal"
  | "details"
  | "rename"
  | "trash"
  | "path"
  | "copy";

const FILTER_DEBOUNCE_MS = 140;

export function useGallery(target: () => string) {
  const { t } = useI18n();
  const { rules } = useRecordingRules();
  const { recordingPath, recordingPaths } = usePreferences();
  const { recent } = useRecording();

  const filters = reactive({ ...defaults });
  const listing = shallowRef<GalleryPage>();
  const browsing = shallowRef<GalleryPage>();
  const viewer = shallowRef<GalleryItem>();
  const renaming = shallowRef<GalleryItem>();

  const busy = ref(false);
  const failed = ref(false);
  const saving = ref(false);
  const selecting = ref(false);
  const details = ref(false);
  const moving = ref(false);

  const selected = reactive(new Map<string, GalleryItem>());
  const anchor = ref(-1);
  const path = ref("");
  const stem = ref("");
  const deleting = ref<GalleryItem[]>([]);

  let sequence = 0;
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  let needsScan = true;

  const page = computed(() => listing.value?.page ?? 1);
  const last = computed(() => Math.max(1, Math.ceil((listing.value?.total ?? 0) / PAGE_SIZE)));

  function collectRoots(): string[] {
    const ruleFolders = Object.values(rules.value).map((rule) => rule.folder);
    return [
      ...new Set(
        [
          recordingPath.value,
          ...(recordingPaths?.value ?? []),
          ...knownFolders(),
          ...ruleFolders,
        ].filter(Boolean)
      ),
    ];
  }

  function showError(): void {
    toast.error(t("gallery.failed"));
  }

  function resetSelection(): void {
    selecting.value = false;
    selected.clear();
    anchor.value = -1;
  }

  function requestPage(pageNumber: number, scan = false): Promise<GalleryPage> {
    return invoke<GalleryPage>("gallery_page", {
      query: galleryQuery(filters, pageNumber),
      roots: scan ? collectRoots() : null,
    });
  }

  async function load(pageNumber = page.value, scan = false): Promise<void> {
    clearTimeout(filterTimer);
    const token = ++sequence;
    needsScan ||= scan;
    busy.value = true;
    failed.value = false;
    anchor.value = -1;

    try {
      const result = await requestPage(pageNumber, needsScan);
      if (token !== sequence) return;
      needsScan = false;
      listing.value = result;
    } catch {
      if (token === sequence) failed.value = true;
    } finally {
      if (token === sequence) busy.value = false;
    }
  }

  function refresh(): void {
    resetSelection();
    void load(page.value, true);
  }

  function reset(): void {
    Object.assign(filters, defaults);
  }

  function handleExternalChange(): void {
    if (viewer.value || saving.value || selecting.value || page.value > 1) {
      needsScan = true;
      return;
    }
    void load(page.value, true);
  }

  function show(item: GalleryItem, withDetails = false): void {
    details.value = withDetails;
    viewer.value = item;
    path.value = "";

    if (!withDetails) return;
    galleryAction(item.id, "path")
      .then((resolvedPath) => {
        if (viewer.value?.id === item.id) path.value = resolvedPath;
      })
      .catch(showError);
  }

  async function focus(filename: string): Promise<void> {
    if (!filename) return;
    reset();
    filters.search = filename;
    filters.kind = "images";
    await load(1, true);

    const match = listing.value?.items.find((item) => item.name === filename);
    if (match) show(match);
  }

  function closeViewer(): void {
    viewer.value = undefined;
    browsing.value = undefined;
    if (needsScan) refresh();
  }

  async function move(step: number): Promise<void> {
    if (moving.value || !viewer.value) return;
    moving.value = true;
    const current = viewer.value;

    try {
      let pageData = browsing.value ?? listing.value;
      let index = pageData?.items.findIndex((item) => item.id === current.id) ?? -1;

      while (pageData && viewer.value === current) {
        for (index += step; index >= 0 && index < pageData.items.length; index += step) {
          const candidate = pageData.items[index];
          if (candidate && !candidate.video) {
            browsing.value = pageData;
            show(candidate);
            return;
          }
        }

        const nextPage = pageData.page + step;
        if (nextPage < 1 || nextPage > last.value) return;
        pageData = await requestPage(nextPage);
        if (pageData.page !== nextPage) return;
        index = step > 0 ? -1 : pageData.items.length;
      }
    } catch {
      showError();
    } finally {
      moving.value = false;
    }
  }

  function toggleAll(): void {
    const rows = listing.value?.items ?? [];
    const allSelected = rows.every((item) => selected.has(item.id));
    for (const row of rows) {
      if (allSelected) selected.delete(row.id);
      else selected.set(row.id, row);
    }
  }

  function choose(item: GalleryItem, index: number, event: MouseEvent): void {
    const isSelectionModifier = event.ctrlKey || event.metaKey || event.shiftKey;
    if (!selecting.value && !isSelectionModifier) {
      if (item.video) void action(item, "open");
      else show(item);
      return;
    }

    selecting.value = true;
    if (event.shiftKey && anchor.value >= 0) {
      const start = Math.min(index, anchor.value);
      const end = Math.max(index, anchor.value) + 1;
      for (const row of listing.value?.items.slice(start, end) ?? []) {
        selected.set(row.id, row);
      }
    } else if (selected.has(item.id)) {
      selected.delete(item.id);
    } else {
      selected.set(item.id, item);
    }
    anchor.value = index;
  }

  async function copyImageToClipboard(item: GalleryItem): Promise<void> {
    const data = await preview(item.id, true);
    if (!data.image) throw new Error("Missing image payload");
    const bytes = dataUrlToUint8Array(data.image);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "image/png" });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  }

  async function action(item: GalleryItem, key: string): Promise<void> {
    try {
      switch (key as GalleryMenuAction) {
        case "open":
        case "reveal":
          await galleryAction(item.id, key as "open" | "reveal");
          return;
        case "details":
          show(item, true);
          return;
        case "rename":
          stem.value = item.name.replace(/\.[^.]+$/, "");
          renaming.value = item;
          return;
        case "trash":
          deleting.value = [item];
          return;
        case "path": {
          const filePath = await galleryAction(item.id, "path");
          await navigator.clipboard.writeText(filePath);
          toast.success(t("gallery.copied"));
          return;
        }
        case "copy":
          await copyImageToClipboard(item);
          toast.success(t("gallery.copied"));
          return;
      }
    } catch {
      showError();
    }
  }

  function syncRecentEntry(item: GalleryItem, destinationPath: string, isTrash: boolean): void {
    if (!item.resultId) return;
    const match = recent.value.find((entry) => entry.resultId === item.resultId);
    if (!match) return;

    if (isTrash) {
      recent.value = recent.value.filter((entry) => entry !== match);
      return;
    }

    const filename = destinationPath.split(/[\\/]/).pop();
    if (filename) match.filename = filename;
  }

  async function mutate(items: GalleryItem[], name?: string): Promise<void> {
    if (saving.value || !items.length) return;
    saving.value = true;
    const isTrash = name === undefined;
    let errors = 0;

    for (const item of items) {
      try {
        const destination = await galleryAction(item.id, isTrash ? "trash" : "rename", name);
        if (!isTrash) renaming.value = undefined;
        syncRecentEntry(item, destination, isTrash);
      } catch {
        errors++;
      }
    }

    if (errors > 0) showError();
    saving.value = false;
    refresh();
  }

  async function folder(remove?: string): Promise<void> {
    try {
      await invoke("gallery_folder", { remove });
      refresh();
    } catch {
      showError();
    }
  }

  watch(
    filters,
    () => {
      resetSelection();
      clearTimeout(filterTimer);
      sequence++;
      filterTimer = setTimeout(() => void load(1), FILTER_DEBOUNCE_MS);
    },
    { flush: "sync" }
  );

  watch(recent, handleExternalChange);
  watch(target, focus);

  onMounted(() => {
    window.addEventListener("multistream-screenshot-saved", handleExternalChange);
    if (target()) void focus(target());
    else void load(1, true);
  });

  onScopeDispose(() => {
    viewer.value = undefined;
    sequence++;
    clearTimeout(filterTimer);
    window.removeEventListener("multistream-screenshot-saved", handleExternalChange);
  });

  return {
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
  };
}

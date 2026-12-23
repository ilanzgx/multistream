import { computed, onMounted, onScopeDispose, reactive, ref, shallowRef, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "vue-i18n";
import { useRecordingRules } from "./useRecordingRules";
import { useRecording } from "./useRecording";
import { usePreferences } from "./usePreferences";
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

export function useGallery(target: () => string) {
  const { t } = useI18n();
  const { rules } = useRecordingRules();
  const { recordingPath } = usePreferences();
  const { recent } = useRecording();
  const filters = reactive({ ...defaults });
  const listing = shallowRef<GalleryPage>();
  const busy = ref(false),
    failed = ref(false),
    saving = ref(false),
    selecting = ref(false);
  const selected = reactive(new Map<string, GalleryItem>());
  const page = computed(() => listing.value?.page ?? 1);
  const last = computed(() => Math.max(1, Math.ceil((listing.value?.total ?? 0) / PAGE_SIZE)));
  const anchor = ref(-1);
  const viewer = shallowRef<GalleryItem>();
  const details = ref(false),
    moving = ref(false),
    path = ref("");
  const renaming = shallowRef<GalleryItem>();
  const stem = ref("");
  const deleting = ref<GalleryItem[]>([]);
  let sequence = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  let needsScan = true;
  const roots = () => [
    ...new Set(
      [
        recordingPath.value,
        ...knownFolders(),
        ...Object.values(rules.value).map((rule) => rule.folder),
      ].filter(Boolean)
    ),
  ];
  function error() {
    toast.error(t("gallery.failed"));
  }
  function resetSelection() {
    selecting.value = false;
    selected.clear();
    anchor.value = -1;
  }
  function request(n: number, scan = false) {
    return invoke<GalleryPage>("gallery_page", {
      query: galleryQuery(filters, n),
      roots: scan ? roots() : null,
    });
  }
  async function load(n = page.value, scan = false) {
    clearTimeout(timer);
    const token = ++sequence;
    needsScan ||= scan;
    busy.value = true;
    failed.value = false;
    anchor.value = -1;
    try {
      const result = await request(n, needsScan);
      if (token !== sequence) return;
      needsScan = false;
      listing.value = result;
    } catch {
      if (token === sequence) failed.value = true;
    } finally {
      if (token === sequence) busy.value = false;
    }
  }
  function refresh() {
    resetSelection();
    void load(page.value, true);
  }
  function reset() {
    Object.assign(filters, defaults);
  }
  watch(
    filters,
    () => {
      resetSelection();
      clearTimeout(timer);
      sequence++;
      timer = setTimeout(() => void load(1), 140);
    },
    { flush: "sync" }
  );
  function changed() {
    if (viewer.value || saving.value || selecting.value || page.value > 1) {
      needsScan = true;
      return;
    }
    void load(page.value, true);
  }
  watch(recent, changed);
  async function focus(name: string) {
    if (!name) return;
    reset();
    filters.search = name;
    filters.kind = "images";
    await load(1, true);
    const match = listing.value?.items.find((i) => i.name === name);
    if (match) show(match);
  }
  watch(target, focus);
  onMounted(() => {
    window.addEventListener("multistream-screenshot-saved", changed);
    if (target()) void focus(target());
    else void load(1, true);
  });
  onScopeDispose(() => {
    viewer.value = undefined;
    sequence++;
    clearTimeout(timer);
    window.removeEventListener("multistream-screenshot-saved", changed);
  });
  function show(item: GalleryItem, info = false) {
    details.value = info;
    viewer.value = item;
    path.value = "";
    if (info)
      galleryAction(item.id, "path")
        .then((value) => {
          if (viewer.value?.id === item.id) path.value = value;
        })
        .catch(error);
  }
  const browsing = shallowRef<GalleryPage>();
  function closeViewer() {
    viewer.value = undefined;
    browsing.value = undefined;
    if (needsScan) refresh();
  }
  async function move(step: number) {
    if (moving.value || !viewer.value) return;
    moving.value = true;
    const current = viewer.value;
    try {
      let data = browsing.value ?? listing.value;
      let index = data?.items.findIndex((i) => i.id === current.id) ?? -1;
      while (data && viewer.value === current) {
        for (index += step; index >= 0 && index < data.items.length; index += step) {
          const item = data.items[index];
          if (item && !item.video) {
            browsing.value = data;
            show(item);
            return;
          }
        }
        const next = data.page + step;
        if (next < 1 || next > last.value) return;
        data = await request(next);
        if (data.page !== next) return;
        index = step > 0 ? -1 : data.items.length;
      }
    } catch {
      error();
    } finally {
      moving.value = false;
    }
  }
  function toggleAll() {
    const rows = listing.value?.items ?? [];
    const all = rows.every((i) => selected.has(i.id));
    for (const row of rows)
      if (all) selected.delete(row.id);
      else selected.set(row.id, row);
  }
  function choose(item: GalleryItem, index: number, e: MouseEvent) {
    if (!selecting.value && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (item.video) void action(item, "open");
      else show(item);
      return;
    }
    selecting.value = true;
    if (e.shiftKey && anchor.value >= 0) {
      for (const row of listing.value?.items.slice(
        Math.min(index, anchor.value),
        Math.max(index, anchor.value) + 1
      ) ?? [])
        selected.set(row.id, row);
    } else if (selected.has(item.id)) selected.delete(item.id);
    else selected.set(item.id, item);
    anchor.value = index;
  }
  async function action(item: GalleryItem, key: string) {
    try {
      switch (key) {
        case "open":
        case "reveal":
          await galleryAction(item.id, key);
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
        case "path":
          await navigator.clipboard.writeText(await galleryAction(item.id, "path"));
          break;
        case "copy": {
          const data = await preview(item.id, true);
          if (!data.image) throw new Error();
          const bytes = Uint8Array.from(atob(data.image.slice(data.image.indexOf(",") + 1)), (c) =>
            c.charCodeAt(0)
          );
          const blob = new Blob([bytes], { type: "image/png" });
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          break;
        }
      }
      toast.success(t("gallery.copied"));
    } catch {
      error();
    }
  }
  async function mutate(items: GalleryItem[], name?: string) {
    if (saving.value || !items.length) return;
    saving.value = true;
    let errors = 0;
    for (const item of items) {
      try {
        const dest = await galleryAction(item.id, name === undefined ? "trash" : "rename", name);
        const filename = dest.split(/[\\/]/).pop();
        if (name !== undefined) renaming.value = undefined;
        if (item.resultId) {
          const row = recent.value.find((v) => v.resultId === item.resultId);
          if (row && name === undefined) recent.value = recent.value.filter((v) => v !== row);
          else if (row && filename) row.filename = filename;
        }
      } catch {
        errors++;
      }
    }
    if (errors) error();
    saving.value = false;
    refresh();
  }
  async function folder(remove?: string) {
    try {
      await invoke("gallery_folder", { remove });
      refresh();
    } catch {
      error();
    }
  }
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

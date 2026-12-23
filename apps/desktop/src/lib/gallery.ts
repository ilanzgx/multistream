import { invoke } from "@tauri-apps/api/core";
import type { Platform } from "@/config/platforms";

export interface GalleryItem {
  id: string;
  resultId: string | null;
  renamed: boolean;
  name: string;
  channel: string;
  platform: Platform;
  video: boolean;
  date: number;
  size: number;
}
export interface GalleryPage {
  items: GalleryItem[];
  page: number;
  total: number;
  all: number;
  videos: number;
  bytes: number;
  folders: string[];
  unavailable: string[];
}
export interface Preview {
  image: string | null;
  duration: string | null;
  resolution: string | null;
  video: string | null;
  fps: string | null;
  audio: string | null;
}
export type Kind = "all" | "images" | "videos";
export const defaults = {
  kind: "all" as Kind,
  search: "",
  platform: "",
  order: "newest",
  period: "any",
  size: "any",
  start: "",
  end: "",
};
export const PAGE_SIZE = 12;
export function galleryQuery(filters: typeof defaults, page: number, now = new Date()) {
  const date = (offset: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime();
  const { kind, search, platform, order, period, size, start, end } = filters;
  let from: number | undefined, until: number | undefined;
  if (period === "custom") {
    if (start) from = new Date(start + "T00:00:00").getTime();
    if (end) {
      const d = new Date(end + "T00:00:00");
      until = d.setDate(d.getDate() + 1);
    }
  } else if (period !== "any") {
    from =
      period === "month"
        ? new Date(now.getFullYear(), now.getMonth(), 1).getTime()
        : date(period === "today" ? 0 : period === "yesterday" ? -1 : period === "week" ? -6 : -29);
    until = date(period === "yesterday" ? 0 : 1);
  }
  return {
    page,
    kind,
    search,
    platform,
    order,
    from,
    until,
    min: size === "large" ? 1e9 : size === "medium" ? 1e7 : undefined,
    max: size === "small" ? 1e7 : size === "medium" ? 1e9 : undefined,
  };
}
export function pageNumbers(page: number, last: number) {
  return [...new Set([1, page - 1, page, page + 1, last])].filter((n) => n >= 1 && n <= last);
}
export function formatBytes(n: number, locale: string) {
  const i = n >= 1e9 ? 3 : n >= 1e6 ? 2 : n >= 1e3 ? 1 : 0;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: ["byte", "kilobyte", "megabyte", "gigabyte"][i],
    maximumFractionDigits: 2,
  }).format(n / 1000 ** i);
}
export function preview(id: string, full = false) {
  return invoke<Preview>("gallery_preview", { id, full });
}
export function galleryAction(
  id: string,
  action: "open" | "reveal" | "path" | "rename" | "trash",
  name?: string
) {
  return invoke<string>("gallery_action", { id, action, name });
}
export function openGallery(filename = "") {
  window.dispatchEvent(new CustomEvent("multistream-gallery", { detail: filename }));
}
export function knownFolders() {
  try {
    const data: unknown = JSON.parse(localStorage.getItem("gallery.recordingFolders") || "[]");
    return Array.isArray(data)
      ? data.filter((path): path is string => typeof path === "string")
      : [];
  } catch {
    return [];
  }
}
export function rememberFolder(folder: string) {
  const folders = knownFolders();
  if (folders.includes(folder)) return;
  try {
    localStorage.setItem("gallery.recordingFolders", JSON.stringify([...folders, folder]));
  } catch {
    /* Recording must still succeed when storage is unavailable. */
  }
}

// Keep backend slots free of requests for tiles that have left the page.
export function galleryThumbnails(
  read: (id: string) => Promise<Preview> = preview,
  concurrency = 6
) {
  const pending = new Set<() => void>();
  const cache = new Map<string, Preview>();
  let running = 0;
  function drain() {
    while (running < concurrency && pending.size) {
      const job = pending.values().next().value!;
      pending.delete(job);
      running++;
      job();
    }
  }
  return (id: string, show: (data: Preview) => void) => {
    const cached = cache.get(id);
    if (cached) {
      show(cached);
      return () => {};
    }
    let visible = true;
    const job = () => {
      void read(id)
        .then((data) => {
          if (data.image) {
            if (cache.size >= PAGE_SIZE * 8) cache.delete(cache.keys().next().value!);
            cache.set(id, data);
          }
          if (visible) show(data);
        })
        .catch(() => undefined)
        .finally(() => {
          running--;
          drain();
        });
    };
    pending.add(job);
    drain();
    return () => {
      visible = false;
      pending.delete(job);
    };
  };
}

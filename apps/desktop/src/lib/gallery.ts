import { invoke } from "@tauri-apps/api/core";
import type { Platform } from "@/config/platforms";

export type Kind = "all" | "images" | "videos";
export type GalleryOrder = "newest" | "oldest" | "largest" | "smallest" | "az" | "za";
export type GalleryPeriod = "any" | "today" | "yesterday" | "week" | "month30" | "month" | "custom";
export type GallerySize = "any" | "small" | "medium" | "large";
export type GalleryActionName = "open" | "reveal" | "path" | "rename" | "trash";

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

export interface GalleryFilters {
  kind: Kind;
  search: string;
  platform: string;
  order: string;
  period: string;
  size: string;
  start: string;
  end: string;
}

export interface GalleryQueryPayload {
  page: number;
  kind: Kind;
  search: string;
  platform: string;
  order: string;
  from: number | undefined;
  until: number | undefined;
  min: number | undefined;
  max: number | undefined;
}

export const PAGE_SIZE = 12;

export const defaults = {
  kind: "all" as Kind,
  search: "",
  platform: "",
  order: "newest",
  period: "any",
  size: "any",
  start: "",
  end: "",
} satisfies GalleryFilters;

const PERIOD_START_OFFSETS: Record<string, number> = {
  today: 0,
  yesterday: -1,
  week: -6,
  month30: -29,
};

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;
const MAX_CACHED_THUMBNAILS = PAGE_SIZE * 8;
const KNOWN_FOLDERS_KEY = "gallery.recordingFolders";

function startOfDayOffset(now: Date, dayOffset: number): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset).getTime();
}

function resolveDateRange(
  filters: Pick<GalleryFilters, "period" | "start" | "end">,
  now: Date
): { from: number | undefined; until: number | undefined } {
  const { period, start, end } = filters;

  if (period === "any") {
    return { from: undefined, until: undefined };
  }

  if (period === "custom") {
    const from = start ? new Date(`${start}T00:00:00`).getTime() : undefined;
    let until: number | undefined;
    if (end) {
      const endDate = new Date(`${end}T00:00:00`);
      until = endDate.setDate(endDate.getDate() + 1);
    }
    return { from, until };
  }

  const from =
    period === "month"
      ? new Date(now.getFullYear(), now.getMonth(), 1).getTime()
      : startOfDayOffset(now, PERIOD_START_OFFSETS[period] ?? -29);
  const until = startOfDayOffset(now, period === "yesterday" ? 0 : 1);

  return { from, until };
}

function resolveSizeRange(size: string): { min: number | undefined; max: number | undefined } {
  switch (size) {
    case "small":
      return { min: undefined, max: 1e7 };
    case "medium":
      return { min: 1e7, max: 1e9 };
    case "large":
      return { min: 1e9, max: undefined };
    default:
      return { min: undefined, max: undefined };
  }
}

export function galleryQuery(
  filters: GalleryFilters,
  page: number,
  now = new Date()
): GalleryQueryPayload {
  const { from, until } = resolveDateRange(filters, now);
  const { min, max } = resolveSizeRange(filters.size);

  return {
    page,
    kind: filters.kind,
    search: filters.search,
    platform: filters.platform,
    order: filters.order,
    from,
    until,
    min,
    max,
  };
}

export function pageNumbers(page: number, lastPage: number): number[] {
  return [...new Set([1, page - 1, page, page + 1, lastPage])].filter(
    (num) => num >= 1 && num <= lastPage
  );
}

export function formatBytes(bytes: number, locale: string): string {
  const unitIndex = bytes >= 1e9 ? 3 : bytes >= 1e6 ? 2 : bytes >= 1e3 ? 1 : 0;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: BYTE_UNITS[unitIndex],
    maximumFractionDigits: 2,
  }).format(bytes / 1000 ** unitIndex);
}

export function preview(id: string, full = false): Promise<Preview> {
  return invoke<Preview>("gallery_preview", { id, full });
}

export function galleryAction(
  id: string,
  action: GalleryActionName,
  name?: string
): Promise<string> {
  return invoke<string>("gallery_action", { id, action, name });
}

export function openGallery(filename = ""): void {
  window.dispatchEvent(new CustomEvent("multistream-gallery", { detail: filename }));
}

export function knownFolders(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KNOWN_FOLDERS_KEY) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((path): path is string => typeof path === "string")
      : [];
  } catch {
    return [];
  }
}

export function rememberFolder(folder: string): void {
  const folders = knownFolders();
  const normalized = folder
    .trim()
    .replace(/[\\/]+$/, "")
    .toLowerCase();
  if (
    folders.some(
      (item) =>
        item
          .trim()
          .replace(/[\\/]+$/, "")
          .toLowerCase() === normalized
    )
  )
    return;

  try {
    localStorage.setItem(KNOWN_FOLDERS_KEY, JSON.stringify([...folders, folder]));
  } catch {
    // Recording must still succeed when storage is unavailable.
  }
}

export function forgetFolder(folder: string): void {
  const normalized = folder
    .trim()
    .replace(/[\\/]+$/, "")
    .toLowerCase();
  const remaining = knownFolders().filter(
    (item) =>
      item
        .trim()
        .replace(/[\\/]+$/, "")
        .toLowerCase() !== normalized
  );
  try {
    localStorage.setItem(KNOWN_FOLDERS_KEY, JSON.stringify(remaining));
  } catch {
    // Removing a folder preference should not fail when storage is unavailable.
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

  function drain(): void {
    while (running < concurrency && pending.size > 0) {
      const nextJob = pending.values().next().value;
      if (!nextJob) break;
      pending.delete(nextJob);
      running++;
      nextJob();
    }
  }

  function cachePreview(id: string, data: Preview): void {
    if (!data.image) return;
    if (cache.size >= MAX_CACHED_THUMBNAILS) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(id, data);
  }

  return (id: string, show: (data: Preview) => void): (() => void) => {
    const cached = cache.get(id);
    if (cached) {
      show(cached);
      return () => {};
    }

    let visible = true;
    const job = () => {
      void read(id)
        .then((data) => {
          cachePreview(id, data);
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

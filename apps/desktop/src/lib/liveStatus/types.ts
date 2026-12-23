import type { Platform } from "@/composables/useStreams";
import { DEFAULT_LOCALE, SUPPORTED_LANGUAGES } from "@/config/i18n";

export type LocaleTier = 0 | 1 | 2;

export interface YouTubeLiveStreamInfo {
  videoId: string;
  title: string;
  viewerCount: number;
  thumbnailUrl?: string;
}

export interface LiveStatus {
  isLive: boolean;
  broadcastId?: string;
  videoId?: string;
  handle?: string;
  displayName?: string;
  viewerCount?: number;
  title?: string;
  category?: string;
  avatarUrl?: string;
  thumbnailUrl?: string;
  liveStreams?: YouTubeLiveStreamInfo[];
}

export interface SuggestedStream {
  channel: string;
  platform: Platform;
  title: string;
  category: string;
  viewerCount: number;
  thumbnail?: string;
  displayName?: string;
  handle?: string;
  /** 0 = user locale, 1 = English fallback, 2 = global fallback */
  localeTier?: LocaleTier;
}

export type StatusMap = Record<string, LiveStatus>;

export interface PlatformLanguages {
  locale: string;
  twitch: string;
  kickCode: string;
  kickName: string;
}

export const MIN_FEED_STREAMS_PER_PLATFORM = 18;
export const MIN_CATEGORY_STREAMS_PER_PLATFORM = 10;

export function resolvePlatformLanguages(locale: string): PlatformLanguages {
  const fallback = SUPPORTED_LANGUAGES[DEFAULT_LOCALE]!;
  const config = SUPPORTED_LANGUAGES[locale] ?? fallback;
  return {
    locale: config.code,
    twitch: config.apiCodes.twitch,
    kickCode: config.apiCodes.kick.code,
    kickName: config.apiCodes.kick.name,
  };
}

export function categoryNameToSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function deduplicateBy<T>(items: readonly T[], keyFn: (item: T) => string): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    const key = keyFn(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

export function interleave(...arrays: readonly SuggestedStream[][]): SuggestedStream[] {
  const combined: SuggestedStream[] = [];
  const maxLength = Math.max(...arrays.map((arr) => arr.length), 0);

  for (let i = 0; i < maxLength; i++) {
    for (const arr of arrays) {
      const item = arr[i];
      if (item) combined.push(item);
    }
  }

  return combined;
}

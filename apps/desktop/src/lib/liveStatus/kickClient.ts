import { API_CONFIG, REFRESH_CONFIG } from "@/config/api";
import { CDN_CONFIG } from "@/config/cdn";
import { httpGet } from "@/lib/http";
import {
  MIN_CATEGORY_STREAMS_PER_PLATFORM,
  MIN_FEED_STREAMS_PER_PLATFORM,
  categoryNameToSlug,
  deduplicateBy,
  type LocaleTier,
  type StatusMap,
  type SuggestedStream,
} from "./types";

const KICK_STATUS_CONCURRENCY = 6;
const KICK_LIVESTREAMS_PAGE_LIMIT = 50;

interface KickV2ChannelResponse {
  id?: number;
  livestream?: {
    channel_id?: number;
    viewer_count?: number;
    session_title?: string;
    categories?: Array<{ name?: string }>;
    thumbnail?: { url?: string; src?: string } | null;
  } | null;
  user?: {
    profile_pic?: string;
  } | null;
}

interface KickWebLivestreamItem {
  title?: string;
  viewer_count?: number;
  thumbnail?: { src?: string; url?: string } | null;
  channel?: {
    id?: number;
    slug?: string;
    username?: string;
  } | null;
  category?: {
    id?: number;
    name?: string;
    slug?: string;
  } | null;
  language?: string;
}

interface KickWebLivestreamsResponse {
  data?: {
    livestreams?: KickWebLivestreamItem[];
    pagination?: {
      next_cursor?: string | null;
    } | null;
  } | null;
}

interface KickSubcategoryResponse {
  id?: number;
  name?: string;
  slug?: string;
}

interface KickSearchCategoryItem {
  id?: number;
  name?: string;
  slug?: string;
  viewers?: number;
}

interface KickSearchResponse {
  categories?: KickSearchCategoryItem[];
}

const kickCategoryIdCache = new Map<string, number | null>();

export function clearKickClientCaches(): void {
  kickCategoryIdCache.clear();
}

export function normalizeKickCategoryName(rawName: string | undefined): string {
  // Strip trailing abbreviation suffixes added by Kick, e.g. "Grand Theft Auto V (GTA)" → "Grand Theft Auto V".
  return (
    (rawName ?? "Just Chatting").replace(/\s*\([A-Z0-9]{2,5}\)\s*$/, "").trim() || "Just Chatting"
  );
}

function cacheKickCategory(id: number | undefined, name?: string, slug?: string): void {
  if (typeof id !== "number" || !Number.isFinite(id)) return;
  if (name) {
    kickCategoryIdCache.set(name.toLowerCase().trim(), id);
    const normalized = normalizeKickCategoryName(name).toLowerCase();
    kickCategoryIdCache.set(normalized, id);
    kickCategoryIdCache.set(categoryNameToSlug(normalized), id);
  }
  if (slug) {
    kickCategoryIdCache.set(slug.toLowerCase().trim(), id);
  }
}

async function fetchKickChannelStatus(
  channel: string
): Promise<{ ok: true; data: KickV2ChannelResponse | null } | { ok: false }> {
  let retries = 1;
  while (retries >= 0) {
    try {
      const response = await httpGet(
        `${API_CONFIG.kick.apiBaseUrl}/${encodeURIComponent(channel)}`
      );
      if (response.status === 404) {
        return { ok: true, data: null };
      }
      if (response.ok) {
        const data = (await response.json()) as KickV2ChannelResponse;
        return { ok: true, data };
      }
      if (response.status >= 400 && response.status < 500) {
        return { ok: false };
      }
    } catch {
      // network error, fall through to retry
    }
    retries--;
    if (retries >= 0) {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  return { ok: false };
}

export async function checkKickStreams(channels: string[]): Promise<StatusMap | null> {
  if (channels.length === 0) return {};

  const result: StatusMap = {};
  let failedCount = 0;
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < channels.length) {
      const channel = channels[cursor++]!;
      const outcome = await fetchKickChannelStatus(channel);
      if (!outcome.ok) {
        failedCount++;
        continue;
      }

      const key = `kick:${channel.toLowerCase()}`;
      const data = outcome.data;
      if (!data) {
        result[key] = { isLive: false };
        continue;
      }

      if (data.livestream) {
        const channelId = data.livestream.channel_id ?? data.id;
        result[key] = {
          isLive: true,
          viewerCount: data.livestream.viewer_count,
          title: data.livestream.session_title,
          category: data.livestream.categories?.[0]?.name,
          avatarUrl: data.user?.profile_pic,
          thumbnailUrl:
            data.livestream.thumbnail?.url ||
            data.livestream.thumbnail?.src ||
            (channelId != null ? CDN_CONFIG.kick.previewThumbnail(channelId) : undefined),
        };
      } else {
        result[key] = {
          isLive: false,
          avatarUrl: data.user?.profile_pic,
        };
      }
    }
  };

  const workerCount = Math.min(KICK_STATUS_CONCURRENCY, channels.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (failedCount === channels.length) {
    return null;
  }

  return result;
}

export interface KickLivestreamsQuery {
  limit?: number;
  language?: string;
  categoryId?: number;
  after?: string | null;
  localeTier?: LocaleTier;
}

export async function fetchKickLivestreamsPage(
  options: KickLivestreamsQuery
): Promise<{ streams: SuggestedStream[]; nextCursor: string | null }> {
  const params = new URLSearchParams({
    limit: String(options.limit ?? KICK_LIVESTREAMS_PAGE_LIMIT),
    sort: "viewer_count_desc",
  });
  if (options.language) params.set("language", options.language);
  if (options.categoryId != null) params.set("category_id", String(options.categoryId));
  if (options.after) params.set("after", options.after);

  let payload: KickWebLivestreamsResponse;
  try {
    const response = await httpGet(`${API_CONFIG.kick.livestreamsUrl}?${params.toString()}`);
    if (!response.ok) return { streams: [], nextCursor: null };
    payload = (await response.json()) as KickWebLivestreamsResponse;
  } catch {
    return { streams: [], nextCursor: null };
  }

  const rawItems = payload.data?.livestreams ?? [];
  const localeTier = options.localeTier ?? 0;
  const streams: SuggestedStream[] = [];

  for (const item of rawItems) {
    const slug = item.channel?.slug;
    if (!slug) continue;

    cacheKickCategory(item.category?.id, item.category?.name, item.category?.slug);

    streams.push({
      channel: slug,
      displayName: item.channel?.username || undefined,
      platform: "kick",
      title: item.title ?? "",
      category: normalizeKickCategoryName(item.category?.name),
      viewerCount: item.viewer_count ?? 0,
      thumbnail: item.thumbnail?.src || item.thumbnail?.url,
      localeTier,
    });
  }

  const nextCursor = payload.data?.pagination?.next_cursor ?? null;
  return {
    streams: deduplicateBy(streams, (s) => s.channel.toLowerCase()),
    nextCursor,
  };
}

export async function fetchKickInitialFeed(
  kickLangCode: string
): Promise<{ streams: SuggestedStream[]; nextCursor: string | null }> {
  const isEnglish = kickLangCode.toLowerCase() === "en";
  const primary = await fetchKickLivestreamsPage({
    language: kickLangCode,
    localeTier: 0,
  });
  let combined = primary.streams;

  if (combined.length < MIN_FEED_STREAMS_PER_PLATFORM && !isEnglish) {
    const english = await fetchKickLivestreamsPage({
      language: "en",
      localeTier: 1,
    });
    combined = deduplicateBy([...combined, ...english.streams], (s) => s.channel.toLowerCase());
  }

  if (combined.length < MIN_FEED_STREAMS_PER_PLATFORM) {
    const global = await fetchKickLivestreamsPage({
      localeTier: 2,
    });
    combined = deduplicateBy([...combined, ...global.streams], (s) => s.channel.toLowerCase());
  }

  return {
    streams: combined.slice(0, REFRESH_CONFIG.suggestionsLimit),
    nextCursor: primary.nextCursor,
  };
}

export async function resolveKickCategoryId(categoryName: string): Promise<number | null> {
  const cleanName = categoryName.toLowerCase().trim();
  const slug = categoryNameToSlug(categoryName);

  const cachedByName = kickCategoryIdCache.get(cleanName);
  if (cachedByName !== undefined) return cachedByName;
  const cachedBySlug = kickCategoryIdCache.get(slug);
  if (cachedBySlug !== undefined) return cachedBySlug;

  if (slug) {
    try {
      const res = await httpGet(API_CONFIG.kick.subcategoryUrl(slug));
      if (res.ok) {
        const sub = (await res.json()) as KickSubcategoryResponse;
        if (typeof sub.id === "number") {
          cacheKickCategory(sub.id, sub.name ?? categoryName, sub.slug ?? slug);
          return sub.id;
        }
      }
    } catch {
      // fall through to search endpoint
    }
  }

  try {
    const res = await httpGet(`${API_CONFIG.kick.searchUrl}${encodeURIComponent(categoryName)}`);
    if (res.ok) {
      const search = (await res.json()) as KickSearchResponse;
      const categories = search.categories ?? [];
      const exact = categories.find(
        (c) =>
          c.slug?.toLowerCase() === slug ||
          normalizeKickCategoryName(c.name).toLowerCase() === cleanName
      );
      const best = exact ?? categories.toSorted((a, b) => (b.viewers ?? 0) - (a.viewers ?? 0))[0];
      if (typeof best?.id === "number") {
        cacheKickCategory(best.id, best.name ?? categoryName, best.slug ?? slug);
        return best.id;
      }
    }
  } catch {
    // ignore search error
  }

  kickCategoryIdCache.set(cleanName, null);
  return null;
}

export async function fetchKickStreamsByCategory(
  categoryName: string,
  kickLangCode: string,
  limit = 50
): Promise<SuggestedStream[]> {
  const categoryId = await resolveKickCategoryId(categoryName);
  if (categoryId === null) return [];

  const isEnglish = kickLangCode.toLowerCase() === "en";
  const primary = await fetchKickLivestreamsPage({
    categoryId,
    language: kickLangCode,
    limit,
    localeTier: 0,
  });
  let combined = primary.streams;

  if (combined.length < MIN_CATEGORY_STREAMS_PER_PLATFORM && !isEnglish) {
    const english = await fetchKickLivestreamsPage({
      categoryId,
      language: "en",
      limit,
      localeTier: 1,
    });
    combined = deduplicateBy([...combined, ...english.streams], (s) => s.channel.toLowerCase());
  }

  if (combined.length < MIN_CATEGORY_STREAMS_PER_PLATFORM) {
    const global = await fetchKickLivestreamsPage({
      categoryId,
      limit,
      localeTier: 2,
    });
    combined = deduplicateBy([...combined, ...global.streams], (s) => s.channel.toLowerCase());
  }

  return combined.slice(0, limit);
}

import { API_CONFIG, REFRESH_CONFIG } from "@/config/api";
import { CDN_CONFIG } from "@/config/cdn";
import { httpPost } from "@/lib/http";
import {
  MIN_CATEGORY_STREAMS_PER_PLATFORM,
  MIN_FEED_STREAMS_PER_PLATFORM,
  categoryNameToSlug,
  deduplicateBy,
  type LiveStatus,
  type LocaleTier,
  type StatusMap,
  type SuggestedStream,
} from "./types";
import {
  canonicalizeCategoryName,
  getCategorySearchCandidates,
  type CategorySearchResult,
} from "./categories";

export const TWITCH_GQL_CHUNK_SIZE = 12;
export const TWITCH_PAGE_SIZE = 30;

interface TwitchGqlResponse<T> {
  data?: T;
}

interface TwitchUserNode {
  displayName?: string;
  profileImageURL?: string;
  stream?: {
    id?: string;
    title?: string;
    viewersCount?: number;
    game?: { displayName?: string } | null;
  } | null;
}

interface TwitchStreamEdge {
  cursor?: string;
  node?: {
    broadcaster?: {
      login?: string;
      broadcastSettings?: { language?: string } | null;
    } | null;
    title?: string;
    viewersCount?: number;
    game?: { displayName?: string } | null;
    previewImageURL?: string;
  } | null;
}

interface TwitchStreamsPageData {
  streams?: { edges?: TwitchStreamEdge[] };
}

interface TwitchGameStreamsData {
  game?: { streams?: { edges?: TwitchStreamEdge[] } } | null;
}

interface TwitchSearchCategoriesData {
  searchCategories?: { edges?: Array<{ node?: { name?: string; slug?: string } | null }> };
}

const categorySlugCache = new Map<string, string | null>();

export function clearTwitchClientCaches(): void {
  categorySlugCache.clear();
}

async function postTwitchGql<T>(query: string, retries = 0): Promise<T | null> {
  let remaining = retries;
  let response: Response | null = null;

  while (remaining >= 0) {
    try {
      response = await httpPost(API_CONFIG.twitch.gqlUrl, JSON.stringify({ query }), {
        "Client-Id": API_CONFIG.twitch.clientId,
        "Content-Type": "application/json",
      });
      if (response.ok || (response.status >= 400 && response.status < 500)) {
        break;
      }
    } catch (err) {
      if (retries > 0) {
        console.warn("Twitch API network error:", err);
      }
    }

    remaining--;
    if (remaining >= 0) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  if (!response || !response.ok) {
    if (response && !response.ok) {
      console.warn(`[Twitch GQL] Request failed with HTTP ${response.status}`);
    }
    return null;
  }

  try {
    const payload = (await response.json()) as TwitchGqlResponse<T>;
    return payload?.data ?? null;
  } catch {
    return null;
  }
}

async function checkTwitchStreamsChunk(channels: string[]): Promise<StatusMap | null> {
  if (channels.length === 0) return {};

  const queryBody = channels
    .map(
      (ch, i) => `
    c${i}: user(login: ${JSON.stringify(ch.toLowerCase())}) {
      displayName
      profileImageURL(width: 70)
      stream {
        id
        title
        viewersCount
        game {
          displayName
        }
      }
    }
  `
    )
    .join("\n");

  const data = await postTwitchGql<Record<string, TwitchUserNode | null>>(`{ ${queryBody} }`, 1);
  if (!data) return null;

  const hasAnyData = channels.some((_, i) => `c${i}` in data);
  if (!hasAnyData) return null;

  const result: StatusMap = {};
  for (const ch of channels) {
    result[`twitch:${ch.toLowerCase()}`] = { isLive: false };
  }

  channels.forEach((ch, i) => {
    const key = `twitch:${ch.toLowerCase()}`;
    const userData = data[`c${i}`];

    if (userData?.stream) {
      const liveInfo: LiveStatus = {
        isLive: true,
        broadcastId: userData.stream.id,
        displayName: userData.displayName,
        viewerCount: userData.stream.viewersCount,
        title: userData.stream.title,
        category: userData.stream.game?.displayName,
        avatarUrl: userData.profileImageURL,
        thumbnailUrl: CDN_CONFIG.twitch.previewThumbnail(ch),
      };
      result[key] = liveInfo;
      // Also index by displayName for CJK/non-ASCII display names (EC-9: documented alias).
      if (userData.displayName) {
        result[`twitch:${userData.displayName.toLowerCase()}`] = liveInfo;
      }
    } else if (userData?.profileImageURL) {
      const offlineInfo: LiveStatus = {
        isLive: false,
        displayName: userData.displayName,
        avatarUrl: userData.profileImageURL,
      };
      result[key] = offlineInfo;
      if (userData.displayName) {
        result[`twitch:${userData.displayName.toLowerCase()}`] = offlineInfo;
      }
    }
  });

  return result;
}

export async function checkTwitchStreams(channels: string[]): Promise<StatusMap | null> {
  if (channels.length === 0) return {};

  const cleanChannels = [
    ...new Set(channels.map((ch) => ch.trim().replace(/^@+/, "")).filter(Boolean)),
  ];
  if (cleanChannels.length === 0) return {};

  const chunks: string[][] = [];
  for (let i = 0; i < cleanChannels.length; i += TWITCH_GQL_CHUNK_SIZE) {
    chunks.push(cleanChannels.slice(i, i + TWITCH_GQL_CHUNK_SIZE));
  }

  const chunkResults = await Promise.allSettled(
    chunks.map((chunk) => checkTwitchStreamsChunk(chunk))
  );

  let hadAnySuccess = false;
  const combined: StatusMap = {};

  for (const res of chunkResults) {
    if (res.status === "fulfilled" && res.value !== null) {
      hadAnySuccess = true;
      Object.assign(combined, res.value);
    }
  }

  return hadAnySuccess ? combined : null;
}

function mapTwitchEdge(
  edge: TwitchStreamEdge,
  localeTier: LocaleTier,
  fallbackCategory = "Just Chatting"
): SuggestedStream | null {
  const login = edge.node?.broadcaster?.login;
  if (!login) return null;
  return {
    channel: login,
    platform: "twitch",
    title: edge.node?.title ?? "",
    category: canonicalizeCategoryName(edge.node?.game?.displayName || fallbackCategory),
    viewerCount: edge.node?.viewersCount ?? 0,
    thumbnail: edge.node?.previewImageURL,
    localeTier,
  };
}

export async function fetchTwitchSuggestionsPage(
  cursor: string | null,
  twitchLanguage?: string,
  pageSize: number = TWITCH_PAGE_SIZE,
  localeTier: LocaleTier = 0
): Promise<{ streams: SuggestedStream[]; nextCursor: string | null }> {
  const clampedSize = Math.min(pageSize, TWITCH_PAGE_SIZE);
  const afterClause = cursor ? `, after: ${JSON.stringify(cursor)}` : "";
  const langClause = twitchLanguage ? `, languages: [${twitchLanguage.toUpperCase()}]` : "";
  const query = `
    query {
      streams(first: ${clampedSize}${afterClause}, options: {sort: VIEWER_COUNT${langClause}}) {
        edges {
          cursor
          node {
            broadcaster { login, broadcastSettings { language } }
            title
            viewersCount
            game { displayName }
            previewImageURL(width: 640, height: 360)
          }
        }
      }
    }
  `;

  const data = await postTwitchGql<TwitchStreamsPageData>(query);
  const edges = data?.streams?.edges ?? [];
  if (edges.length === 0) return { streams: [], nextCursor: null };

  const streams = edges
    .map((edge) => mapTwitchEdge(edge, localeTier))
    .filter((s): s is SuggestedStream => s !== null);

  const nextCursor = edges.length === 0 ? null : (edges[edges.length - 1]?.cursor ?? null);
  return { streams, nextCursor };
}

export async function fetchTwitchInitialFeed(
  twitchLanguage: string | null
): Promise<{ streams: SuggestedStream[]; nextCursor: string | null }> {
  if (twitchLanguage === null) {
    const global = await fetchTwitchSuggestionsPage(null, undefined, TWITCH_PAGE_SIZE, 0);
    return {
      streams: global.streams.slice(0, REFRESH_CONFIG.suggestionsLimit),
      nextCursor: global.nextCursor,
    };
  }

  const isEnglish = twitchLanguage.toUpperCase() === "EN";
  const primary = await fetchTwitchSuggestionsPage(null, twitchLanguage, TWITCH_PAGE_SIZE, 0);
  let combined = primary.streams;

  if (combined.length < MIN_FEED_STREAMS_PER_PLATFORM && !isEnglish) {
    const english = await fetchTwitchSuggestionsPage(null, "EN", TWITCH_PAGE_SIZE, 1);
    combined = deduplicateBy([...combined, ...english.streams], (s) => s.channel.toLowerCase());
  }

  if (combined.length < MIN_FEED_STREAMS_PER_PLATFORM) {
    const global = await fetchTwitchSuggestionsPage(null, undefined, TWITCH_PAGE_SIZE, 2);
    combined = deduplicateBy([...combined, ...global.streams], (s) => s.channel.toLowerCase());
  }

  return {
    streams: combined.slice(0, REFRESH_CONFIG.suggestionsLimit),
    nextCursor: primary.nextCursor,
  };
}

export async function searchTwitchCategories(query: string): Promise<CategorySearchResult[]> {
  const clean = query.trim();
  if (!clean) return [];

  const searchQuery = `
    query {
      searchCategories(query: ${JSON.stringify(clean)}) {
        edges { node { name slug } }
      }
    }
  `;
  const data = await postTwitchGql<TwitchSearchCategoriesData>(searchQuery);
  const edges = data?.searchCategories?.edges ?? [];
  const results: CategorySearchResult[] = [];

  for (const edge of edges) {
    const name = edge.node?.name;
    const slug = edge.node?.slug;
    if (!name || !slug) continue;
    categorySlugCache.set(name.toLowerCase().trim(), slug);
    categorySlugCache.set(canonicalizeCategoryName(name).toLowerCase(), slug);
    results.push({ name, slug });
  }

  return results;
}

async function resolveTwitchCategorySlug(categoryName: string): Promise<string> {
  const cacheKey = categoryName.toLowerCase().trim();
  const cached = categorySlugCache.get(cacheKey);
  if (cached !== undefined) {
    return cached ?? categoryNameToSlug(categoryName);
  }

  for (const candidate of getCategorySearchCandidates(categoryName)) {
    const searchQuery = `
      query {
        searchCategories(query: ${JSON.stringify(candidate)}) {
          edges { node { slug } }
        }
      }
    `;
    const searchData = await postTwitchGql<TwitchSearchCategoriesData>(searchQuery);
    const resolved = searchData?.searchCategories?.edges?.[0]?.node?.slug ?? null;
    if (resolved) {
      categorySlugCache.set(cacheKey, resolved);
      return resolved;
    }
  }

  return categoryNameToSlug(categoryName);
}

async function fetchTwitchGameStreams(
  slug: string,
  categoryName: string,
  language: string | undefined,
  localeTier: LocaleTier,
  limit: number,
  cursor: string | null = null
): Promise<{ streams: SuggestedStream[]; nextCursor: string | null }> {
  // Twitch GQL `game.streams` expects `languages` as `[String!]` (quoted), unlike root `streams` (enum).
  const afterClause = cursor ? `, after: ${JSON.stringify(cursor)}` : "";
  const langClause = language ? `, languages: [${JSON.stringify(language.toLowerCase())}]` : "";
  const query = `
    query {
      game(slug: ${JSON.stringify(slug)}) {
        streams(first: ${limit}${afterClause}, options: { sort: VIEWER_COUNT${langClause} }) {
          edges {
            cursor
            node {
              broadcaster { login broadcastSettings { language } }
              title
              viewersCount
              game { displayName }
              previewImageURL(width: 640, height: 360)
            }
          }
        }
      }
    }
  `;

  const data = await postTwitchGql<TwitchGameStreamsData>(query);
  const edges = data?.game?.streams?.edges ?? [];
  const streams = edges
    .map((edge) => mapTwitchEdge(edge, localeTier, categoryName))
    .filter((s): s is SuggestedStream => s !== null);
  // Twitch GQL rejects `after` cursor pagination on `game.streams` with "failed integrity check".
  return { streams, nextCursor: null };
}

export async function fetchTwitchCategoryStreams(
  categoryName: string,
  language: string | undefined,
  localeTier: LocaleTier,
  limit = 100,
  cursor: string | null = null
): Promise<{ streams: SuggestedStream[]; nextCursor: string | null }> {
  const slug = await resolveTwitchCategorySlug(categoryName);
  return fetchTwitchGameStreams(slug, categoryName, language, localeTier, limit, cursor);
}

export async function fetchTwitchStreamsByCategory(
  categoryName: string,
  twitchLanguage: string | null,
  limit = 100
): Promise<SuggestedStream[]> {
  const slug = await resolveTwitchCategorySlug(categoryName);
  if (twitchLanguage === null) {
    const global = await fetchTwitchGameStreams(slug, categoryName, undefined, 0, limit);
    return global.streams.slice(0, limit);
  }

  const isEnglish = twitchLanguage.toUpperCase() === "EN";

  let combined = (await fetchTwitchGameStreams(slug, categoryName, twitchLanguage, 0, limit))
    .streams;

  if (combined.length < MIN_CATEGORY_STREAMS_PER_PLATFORM && !isEnglish) {
    const english = (await fetchTwitchGameStreams(slug, categoryName, "EN", 1, limit)).streams;
    combined = deduplicateBy([...combined, ...english], (s) => s.channel.toLowerCase());
  }

  if (combined.length < MIN_CATEGORY_STREAMS_PER_PLATFORM) {
    const global = (await fetchTwitchGameStreams(slug, categoryName, undefined, 2, limit)).streams;
    combined = deduplicateBy([...combined, ...global], (s) => s.channel.toLowerCase());
  }

  return combined.slice(0, limit);
}

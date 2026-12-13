import { ref, watchSyncEffect, toValue } from "vue";
import type { MaybeRefOrGetter } from "vue";
import { createSharedComposable } from "@vueuse/core";
import { invoke } from "@tauri-apps/api/core";
import type { Platform } from "./useStreams";
import { httpGet, httpPost } from "@/lib/http";
import { API_CONFIG } from "@/config/api";
import { useLiveStatus, type LiveStatus } from "./useLiveStatus";
import { useFavorites } from "./useFavorites";
import { useRecents } from "./useRecents";

export interface ChannelSearchResult {
  channel: string;
  handle?: string;
  platform: Platform;
  isLive?: boolean;
  checking?: boolean;
  avatarUrl?: string;
  viewerCount?: number;
  category?: string;
}

const SEARCH_LIMIT = 5;
const DEBOUNCE_MS = 300;

function getLocalChannelMatches(
  query: string,
  platform: Platform,
  favorites: { channel: string; platform: Platform; displayName?: string }[],
  recents: { channel: string; platform: Platform; displayName?: string; handle?: string }[],
  suggestedStreams: {
    channel: string;
    platform: Platform;
    category?: string;
    displayName?: string;
    handle?: string;
  }[],
  getStatus?: (channel: string, platform: Platform) => LiveStatus | null
): ChannelSearchResult[] {
  const cleanQuery = query.toLowerCase().replace(/^@+/, "").trim();
  if (!cleanQuery) return [];

  const results: ChannelSearchResult[] = [];
  const seen = new Set<string>();

  const checkAndAdd = (
    channel: string,
    displayName?: string,
    defaultCategory?: string,
    handle?: string,
    suggested = false
  ) => {
    const cleanChannel = channel.replace(/^@+/, "").trim();
    const cleanDisplay = (displayName || "").replace(/^@+/, "").trim();
    const cleanHandle = handle ? handle.replace(/^@+/, "").trim() : undefined;
    const key = cleanChannel.toLowerCase();

    if (!key || seen.has(key)) return;

    const matches =
      key.includes(cleanQuery) ||
      (cleanDisplay && cleanDisplay.toLowerCase().includes(cleanQuery)) ||
      (cleanHandle && cleanHandle.toLowerCase().includes(cleanQuery));

    if (matches) {
      seen.add(key);
      const status = getStatus ? getStatus(cleanChannel, platform) : null;
      const resolvedHandle =
        cleanHandle ||
        (cleanDisplay && cleanDisplay.toLowerCase() !== key ? cleanChannel : undefined);
      results.push({
        channel: cleanDisplay || cleanChannel,
        handle: resolvedHandle,
        platform,
        isLive: status?.isLive ?? (suggested ? true : undefined),
        avatarUrl: status?.avatarUrl,
        viewerCount: status?.viewerCount,
        category: status?.category || defaultCategory,
      });
    }
  };

  for (const fav of favorites) {
    if (fav.platform === platform) {
      checkAndAdd(fav.channel, fav.displayName);
    }
  }

  for (const rec of recents) {
    if (rec.platform === platform) {
      checkAndAdd(rec.channel, rec.displayName, undefined, rec.handle);
    }
  }

  for (const sug of suggestedStreams) {
    if (sug.platform === platform) {
      checkAndAdd(sug.channel, sug.displayName, sug.category, sug.handle, true);
    }
  }

  return results.slice(0, SEARCH_LIMIT);
}

/**
 * @brief Search Twitch channels by query string
 *
 * Uses the Twitch GQL `searchFor` query to find channels matching the
 * given query, returning live status and current game for each result.
 *
 * @param query The search string
 * @return Matching channels, or null on failure
 */
async function searchTwitchChannels(query: string): Promise<ChannelSearchResult[] | null> {
  const gqlQuery = `
    {
      searchFor(userQuery: ${JSON.stringify(query)}, platform: "web", target: { index: CHANNEL, cursor: null }) {
        channels {
          items {
            login
            profileImageURL(width: 70)
            stream {
              viewersCount
              game { displayName }
            }
          }
        }
      }
    }
  `;

  try {
    const response = await httpPost(API_CONFIG.twitch.gqlUrl, JSON.stringify({ query: gqlQuery }), {
      "Client-Id": API_CONFIG.twitch.clientId,
      "Content-Type": "application/json",
    });

    if (!response.ok) return null;

    const data = await response.json();
    const items: {
      login: string;
      profileImageURL?: string;
      stream: { viewersCount: number; game?: { displayName: string } } | null;
    }[] = data?.data?.searchFor?.channels?.items ?? [];

    return items.slice(0, SEARCH_LIMIT).map((item) => ({
      channel: item.login,
      platform: "twitch",
      isLive: !!item.stream,
      avatarUrl: item.profileImageURL,
      viewerCount: item.stream?.viewersCount,
      category: item.stream?.game?.displayName,
    }));
  } catch {
    return null;
  }
}

interface KickChannel {
  slug: string;
  isLive?: boolean;
  user?: { profilePic?: string };
}

async function searchKickChannels(query: string): Promise<ChannelSearchResult[]> {
  const slug = query.toLowerCase();
  try {
    const response = await httpGet(API_CONFIG.kick.searchUrl + encodeURIComponent(slug));
    if (response.ok) {
      const data: { channels?: KickChannel[] } = await response.json();
      if (Array.isArray(data.channels) && data.channels.length) {
        return data.channels
          .filter((item) => typeof item.slug === "string" && item.slug)
          .slice(0, SEARCH_LIMIT)
          .map((item) => ({
            channel: item.slug,
            platform: "kick",
            isLive: item.isLive,
            avatarUrl: item.user?.profilePic,
          }));
      }
    }
  } catch {
    // The website search can be unavailable even when exact channel lookup works.
  }

  if (!/^[a-z0-9_-]+$/.test(slug)) return [];
  try {
    const response = await httpGet(API_CONFIG.kick.apiBaseUrl + "/" + slug);
    if (!response.ok) return [];
    const data = await response.json();
    if (!data.slug) return [];
    return [
      {
        channel: data.slug,
        platform: "kick",
        isLive: !!data.livestream,
        category: data.livestream?.categories?.[0]?.name,
        avatarUrl: data.user?.profile_pic,
      },
    ];
  } catch {
    return [];
  }
}

interface YouTubeChannel {
  channel: string;
  displayName?: string;
  isLive: boolean;
  avatarUrl?: string;
  category?: string;
}

async function searchYouTubeChannels(query: string): Promise<ChannelSearchResult[]> {
  const channels = await invoke<YouTubeChannel[]>("youtube_search_channels", { query }).catch(
    () => []
  );
  return channels.map((item) => ({
    channel: item.displayName || item.channel,
    handle: item.channel,
    platform: "youtube",
    avatarUrl: item.avatarUrl,
    isLive: item.isLive || undefined,
    category: item.category?.startsWith("@") ? undefined : item.category,
  }));
}

function keyOf(result: ChannelSearchResult) {
  return (result.handle || result.channel).replace(/^@+/, "").toLowerCase();
}

function mergeResults(local: ChannelSearchResult[], remote: ChannelSearchResult[], query: string) {
  const merged = new Map(local.map((item) => [keyOf(item), item]));
  for (const item of remote) {
    const key = keyOf(item);
    const previous = merged.get(key);
    merged.set(key, {
      ...previous,
      ...item,
      isLive: item.isLive ?? previous?.isLive,
      category: item.category ?? previous?.category,
      avatarUrl: item.avatarUrl ?? previous?.avatarUrl,
      viewerCount: item.viewerCount ?? previous?.viewerCount,
    });
  }
  const exact = query.toLowerCase();
  return [...merged.values()]
    .toSorted((a, b) => Number(keyOf(b) === exact) - Number(keyOf(a) === exact))
    .slice(0, SEARCH_LIMIT);
}

async function verifyYouTubeResults(rows: ChannelSearchResult[]) {
  const pending = rows.filter((row) => row.checking);
  if (!pending.length) return;
  const channels = pending.map((row) => row.handle || row.channel);
  const statuses = await invoke<(LiveStatus & { channel: string })[]>(
    "youtube_check_channels_status",
    { channels }
  ).catch(() => []);
  for (const row of pending) {
    const status = statuses.find((item) =>
      [item.channel, item.handle].some((id) => id?.replace(/^@+/, "").toLowerCase() === keyOf(row))
    );
    if (status) {
      row.isLive = status.isLive;
      row.viewerCount = status.viewerCount;
      row.avatarUrl ||= status.avatarUrl;
    }
    row.checking = false;
  }
}

const _useChannelSearch = () => {
  const { suggestedStreams, getStatus } = useLiveStatus();
  const { favorites } = useFavorites();
  const { recents } = useRecents();

  /**
   * @brief Create a reactive search session for a given query and platform
   *
   * Watches `query` and `platform` reactively, debounces
   * the search by 300ms, and populates `results` with up to 5 channel
   * suggestions. Supported platforms: twitch, kick, youtube. For other platforms,
   * results stay empty.
   *
   * @param query Reactive or plain string query
   * @param platform Reactive or plain Platform value
   * @return Reactive results, isLoading flag, and a clear() function
   */
  const search = (query: MaybeRefOrGetter<string>, platform: MaybeRefOrGetter<Platform>) => {
    const results = ref<ChannelSearchResult[]>([]);
    const isLoading = ref(false);

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let currentRequestId = 0;

    const clear = () => {
      currentRequestId++;
      results.value = [];
      isLoading.value = false;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    };

    // Selecting a result sets the input and clears the pending search in the same tick.
    watchSyncEffect((onCleanup) => {
      const currentPlatform = toValue(platform);
      const trimmed = toValue(query).trim().replace(/^@+/, "");
      onCleanup(clear);
      if (!trimmed || trimmed.includes("/") || currentPlatform === "custom") return;

      isLoading.value = true;
      const requestId = currentRequestId;
      debounceTimer = setTimeout(async () => {
        const local = getLocalChannelMatches(
          trimmed,
          currentPlatform,
          favorites.value,
          recents.value,
          suggestedStreams.value,
          getStatus
        );
        const remote =
          currentPlatform === "youtube"
            ? await searchYouTubeChannels(trimmed)
            : currentPlatform === "kick"
              ? await searchKickChannels(trimmed)
              : await searchTwitchChannels(trimmed);
        if (requestId !== currentRequestId) return;

        const found = mergeResults(local, remote ?? [], trimmed);
        if (currentPlatform === "youtube") {
          if (!found.length)
            found.push({
              channel: trimmed,
              platform: "youtube",
              isLive: getStatus(trimmed, "youtube")?.isLive,
            });
          for (const row of found) row.checking = row.isLive === undefined;
        }

        results.value = found;
        isLoading.value = false;
        if (currentPlatform === "youtube") {
          debounceTimer = setTimeout(() => verifyYouTubeResults(results.value), DEBOUNCE_MS);
        }
      }, DEBOUNCE_MS);
    });

    return { results, isLoading, clear };
  };

  return { search };
};

export const useChannelSearch = createSharedComposable(_useChannelSearch);

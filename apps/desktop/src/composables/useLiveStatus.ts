import { ref, watch, onScopeDispose } from "vue";
import { createSharedComposable, useDocumentVisibility } from "@vueuse/core";
import { invoke } from "@tauri-apps/api/core";
import { useRecents } from "./useRecents";
import { useRecordingRules, ruleKey } from "./useRecordingRules";
import { useFavorites } from "./useFavorites";
import { usePreferences } from "./usePreferences";
import { useStreams } from "./useStreams";
import type { Platform } from "./useStreams";
import { useNetworkStatus } from "./useNetworkStatus";
import { i18n } from "@/i18n";
import { REFRESH_CONFIG } from "@/config/api";
import { DEFAULT_LOCALE } from "@/config/i18n";
import {
  createYouTubeStatusTracker,
  getYouTubeStatus,
  isYouTubeVideoId,
  type YouTubeObservation,
  youtubeStatusKey,
} from "@/lib/youtubeStatus";
import {
  deduplicateBy,
  interleave,
  resolvePlatformLanguages,
  type LiveStatus,
  type StatusMap,
  type SuggestedStream,
  type YouTubeLiveStreamInfo,
} from "@/lib/liveStatus/types";
import {
  TWITCH_PAGE_SIZE,
  checkTwitchStreams,
  clearTwitchClientCaches,
  fetchTwitchCategoryStreams,
  fetchTwitchInitialFeed,
  fetchTwitchSuggestionsPage,
} from "@/lib/liveStatus/twitchClient";
import {
  checkKickStreams,
  clearKickClientCaches,
  fetchKickCategoryStreams,
  fetchKickInitialFeed,
  fetchKickLivestreamsPage,
} from "@/lib/liveStatus/kickClient";
import {
  dispatchLiveNotifications,
  updatePreviousStatusesWithHysteresis,
} from "@/lib/liveStatus/notifications";

export type { LiveStatus, SuggestedStream, YouTubeLiveStreamInfo };

const KICK_BACKGROUND_MAX_PAGES = 2;

function getCurrentLocale(): string {
  const saved = localStorage.getItem("locale");
  if (saved) return saved;
  const globalLocale = (i18n?.global as { locale?: { value?: string } } | undefined)?.locale?.value;
  if (typeof globalLocale === "string" && globalLocale) {
    return globalLocale;
  }
  return DEFAULT_LOCALE;
}

async function fetchYoutubeSuggestions(locale?: string, limit = 30): Promise<SuggestedStream[]> {
  try {
    const results = await invoke<SuggestedStream[]>("youtube_get_suggested_streams", {
      locale: locale || null,
      limit,
    });
    const list = results || [];
    for (const item of list) {
      item.localeTier ??= 0;
    }
    return list;
  } catch (err) {
    console.warn("Failed to fetch YouTube suggested streams:", err);
    return [];
  }
}

function pruneUntrackedStatuses(
  map: StatusMap,
  trackedKeys: ReadonlySet<string>,
  freshKeys: ReadonlySet<string>
): StatusMap {
  const next: StatusMap = {};
  for (const [key, value] of Object.entries(map)) {
    if (key.startsWith("youtube:") || trackedKeys.has(key) || freshKeys.has(key)) {
      next[key] = value;
    }
  }
  return next;
}

const _useLiveStatus = () => {
  const { recents } = useRecents();
  const { favorites } = useFavorites();
  const { rules } = useRecordingRules();
  const { notificationsEnabled } = usePreferences();
  const { addStream, streams = ref([]) } = useStreams();
  const { isOnline, onReconnect, checkConnectivity } = useNetworkStatus();
  const visibility = useDocumentVisibility();

  const statuses = ref<StatusMap>({});
  const previousStatuses = ref<StatusMap>({});
  const hasCompletedFirstCheck = ref(false);
  const offlineCounters = new Map<string, number>();
  const suggestedStreams = ref<SuggestedStream[]>([]);
  const lastSuggestionsFetch = ref<number>(0);
  const isChecking = ref(false);
  const isLoadingSuggestions = ref(false);
  const isLoadingMoreSuggestions = ref(false);
  const discoveryScope = ref<"locale" | "global">("locale");

  let intervalId: ReturnType<typeof setInterval> | null = null;
  let suggestionsIntervalId: ReturnType<typeof setInterval> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeCheckPromise: Promise<void> | null = null;
  let pendingRecheck = false;
  let pendingScopeRefresh = false;
  let isDisposed = false;
  let suggestionsVersion = 0;
  let categoryContextVersion = 0;

  let feedTwitchCursor: string | null = null;
  let feedKickCursor: string | null = null;
  let feedTwitchLang: string | undefined;
  let feedKickLang: string | undefined;
  const hasMoreSuggestions = ref(false);

  interface CategoryCursorState {
    twitchCursor: string | null;
    kickCursor: string | null;
    twitchLang: string | undefined;
    kickLang: string | undefined;
    tier: 0 | 1 | 2;
    contextVersion: number;
  }
  const categoryCursors = new Map<string, CategoryCursorState>();
  const categoryRequestVersions = new Map<string, number>();

  const invalidateCategoryContext = () => {
    categoryContextVersion++;
    categoryCursors.clear();
    categoryRequestVersions.clear();
  };

  const youtubeTracker = createYouTubeStatusTracker();

  async function refreshYouTubeChannels(
    channels: string[],
    verifyOmitted = false
  ): Promise<boolean> {
    if (!channels.length) return true;
    try {
      const results = await invoke<YouTubeObservation[]>("youtube_check_channels_status", {
        channels,
      });
      if (!Array.isArray(results) || !results.length) return false;
      const updated = { ...statuses.value };
      for (const item of results) {
        if (
          !item?.channel ||
          !Number.isSafeInteger(item.observationId) ||
          typeof item.isLive !== "boolean"
        ) {
          continue;
        }
        youtubeTracker.apply(updated, item);
      }
      statuses.value = updated;
      if (verifyOmitted) {
        const omitted = new Set<string>();
        for (const item of results) {
          if (!item?.channel) continue;
          for (const videoId of youtubeTracker.omittedBroadcasts(updated, item)) {
            if (!channels.includes(videoId)) omitted.add(videoId);
          }
        }
        if (omitted.size) await refreshYouTubeChannels([...omitted]);
      }
      return true;
    } catch {
      return false;
    }
  }

  function collectTrackedChannels() {
    const twitchSet = new Set<string>();
    const kickSet = new Set<string>();
    const youtubeSet = new Set<string>();

    for (const entry of [...recents.value, ...favorites.value]) {
      const raw = entry.channel?.trim();
      if (!raw) continue;
      if (entry.platform === "twitch") {
        twitchSet.add(raw.replace(/^@+/, ""));
      } else if (entry.platform === "kick") {
        kickSet.add(raw.replace(/^@+/, ""));
      } else if (entry.platform === "youtube") {
        youtubeSet.add(raw);
      }
    }

    const rawYoutubeChannels = [...youtubeSet];
    const youtubeChannels = rawYoutubeChannels.filter((ch) => {
      if (!isYouTubeVideoId(ch)) return true;

      const isFav = favorites.value.some((f) => f.platform === "youtube" && f.channel === ch);
      if (!isFav) {
        const cached = statuses.value[youtubeStatusKey(ch)];
        if (cached && !cached.isLive) return false;
      }

      const matchingStatus = Object.values(statuses.value).find(
        (s) => s.videoId === ch || s.liveStreams?.some((ls) => ls.videoId === ch)
      );
      if (!matchingStatus) return true;

      const handle = matchingStatus.handle?.toLowerCase().replace(/^@+/, "");
      const displayName = matchingStatus.displayName?.toLowerCase();
      const hasParentInBatch = rawYoutubeChannels.some((other) => {
        if (isYouTubeVideoId(other)) return false;
        const otherClean = other.toLowerCase().replace(/^@+/, "");
        return (handle && otherClean === handle) || (displayName && otherClean === displayName);
      });
      return !hasParentInBatch;
    });

    const twitchChannels = [...twitchSet];
    const kickChannels = [...kickSet];
    const trackedKeys = new Set<string>([
      ...twitchChannels.map((c) => `twitch:${c.toLowerCase()}`),
      ...kickChannels.map((c) => `kick:${c.toLowerCase()}`),
    ]);

    return { twitchChannels, kickChannels, rawYoutubeChannels, youtubeChannels, trackedKeys };
  }

  const checkAll = async (): Promise<void> => {
    if (activeCheckPromise) {
      pendingRecheck = true;
      return activeCheckPromise;
    }
    if (!isOnline.value) return;
    if (
      visibility.value === "hidden" &&
      !notificationsEnabled.value &&
      !favorites.value.some((f) => rules.value[ruleKey(f)]?.enabled)
    )
      return;

    activeCheckPromise = (async () => {
      try {
        const { twitchChannels, kickChannels, rawYoutubeChannels, youtubeChannels, trackedKeys } =
          collectTrackedChannels();

        if (
          twitchChannels.length === 0 &&
          kickChannels.length === 0 &&
          youtubeChannels.length === 0
        ) {
          if (!rawYoutubeChannels.length) {
            statuses.value = {};
            youtubeTracker.clear();
          }
          return;
        }

        isChecking.value = true;

        const youtubePromise = refreshYouTubeChannels(youtubeChannels, true);
        const [twitchResults, kickResults] = await Promise.allSettled([
          checkTwitchStreams(twitchChannels),
          checkKickStreams(kickChannels),
        ]);

        const twitchData = twitchResults.status === "fulfilled" ? twitchResults.value : null;
        const kickData = kickResults.status === "fulfilled" ? kickResults.value : null;

        if (twitchData !== null || kickData !== null) {
          const intermediateStatuses: StatusMap = { ...statuses.value };
          if (twitchData !== null) Object.assign(intermediateStatuses, twitchData);
          if (kickData !== null) Object.assign(intermediateStatuses, kickData);
          statuses.value = intermediateStatuses;
        }

        const youtubeSucceeded = await youtubePromise;

        if (twitchData === null && kickData === null && !youtubeSucceeded) {
          if (twitchChannels.length > 0 || kickChannels.length > 0 || youtubeChannels.length > 0) {
            checkConnectivity();
          }
          return;
        }

        const freshKeys = new Set([
          ...Object.keys(twitchData ?? {}),
          ...Object.keys(kickData ?? {}),
        ]);

        const mergedStatuses: StatusMap = { ...statuses.value };
        if (twitchData !== null) Object.assign(mergedStatuses, twitchData);
        if (kickData !== null) Object.assign(mergedStatuses, kickData);

        const newStatuses = pruneUntrackedStatuses(mergedStatuses, trackedKeys, freshKeys);

        dispatchLiveNotifications({
          favorites: favorites.value,
          freshKeys,
          previousStatuses: previousStatuses.value,
          newStatuses,
          isFirstCheck: !hasCompletedFirstCheck.value,
          notificationsEnabled: notificationsEnabled.value,
          addStream,
        });

        previousStatuses.value = updatePreviousStatusesWithHysteresis(
          previousStatuses.value,
          newStatuses,
          freshKeys,
          trackedKeys,
          offlineCounters
        );
        statuses.value = newStatuses;
        hasCompletedFirstCheck.value = true;
      } catch (err) {
        console.error("Failed to check live statuses:", err);
      } finally {
        isChecking.value = false;
      }
    })().finally(() => {
      activeCheckPromise = null;
      if (pendingRecheck && !isDisposed) {
        pendingRecheck = false;
        void checkAll();
      } else {
        pendingRecheck = false;
      }
    });

    return activeCheckPromise;
  };

  const getStatus = (channel: string, platform: Platform): LiveStatus | null => {
    if (platform !== "twitch" && platform !== "kick" && platform !== "youtube") return null;
    if (platform === "youtube") return getYouTubeStatus(statuses.value, channel);

    const key = `${platform}:${channel.toLowerCase()}`;
    const direct = statuses.value[key];
    if (direct) return direct;

    const channelLower = channel.toLowerCase();
    const match = Object.entries(statuses.value).find(
      ([k, s]) =>
        k.startsWith(`${platform}:`) &&
        s.displayName &&
        s.displayName.toLowerCase() === channelLower
    );
    return match ? match[1] : null;
  };

  const hasChannels = () =>
    recents.value.some(
      (r) => r.platform === "twitch" || r.platform === "kick" || r.platform === "youtube"
    ) ||
    favorites.value.some(
      (f) => f.platform === "twitch" || f.platform === "kick" || f.platform === "youtube"
    );

  const startPolling = () => {
    if (!intervalId && hasChannels()) {
      void checkAll();
      intervalId = setInterval(checkAll, REFRESH_CONFIG.interval);
    }
    if (!suggestionsIntervalId) {
      suggestionsIntervalId = setInterval(async () => {
        if (visibility.value === "hidden") return;
        if (isLoadingSuggestions.value || isLoadingMoreSuggestions.value) return;
        if (streams.value.length === 0) {
          await refreshSuggestions();
        }
      }, REFRESH_CONFIG.suggestionsInterval);
    }
  };

  const stopPolling = () => {
    if (intervalId) {
      clearInterval(intervalId);
      intervalId = null;
    }
    if (suggestionsIntervalId) {
      clearInterval(suggestionsIntervalId);
      suggestionsIntervalId = null;
    }
  };

  watch(
    () =>
      [...recents.value, ...favorites.value]
        .filter((e) => e.platform === "twitch" || e.platform === "kick" || e.platform === "youtube")
        .map((e) => `${e.platform}:${e.channel.toLowerCase()}`)
        .toSorted()
        .join(","),
    () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (hasChannels()) {
          if (!intervalId) {
            void checkAll();
            intervalId = setInterval(checkAll, REFRESH_CONFIG.interval);
          } else {
            void checkAll();
          }
        } else if (intervalId) {
          clearInterval(intervalId);
          intervalId = null;
        }
      }, 1000);
    }
  );

  watch(visibility, (newVisibility) => {
    if (newVisibility === "visible") {
      void checkAll();
      if (
        streams.value.length === 0 &&
        Date.now() - lastSuggestionsFetch.value >= REFRESH_CONFIG.suggestionsInterval
      ) {
        void refreshSuggestions();
      }
    }
  });

  const globalLocaleRef = (i18n?.global as { locale?: { value?: string } } | undefined)?.locale;
  if (globalLocaleRef && typeof globalLocaleRef === "object" && "value" in globalLocaleRef) {
    watch(
      () => globalLocaleRef.value,
      () => {
        invalidateCategoryContext();
        if (lastSuggestionsFetch.value > 0 || streams.value.length === 0) {
          if (isOnline.value) {
            void refreshSuggestions(true);
          } else {
            pendingScopeRefresh = true;
          }
        }
      }
    );
  }

  onReconnect(() => {
    void checkAll();
    if (pendingScopeRefresh) {
      pendingScopeRefresh = false;
      void refreshSuggestions(true);
      return;
    }
    if (
      streams.value.length === 0 &&
      Date.now() - lastSuggestionsFetch.value >= REFRESH_CONFIG.suggestionsInterval
    ) {
      void refreshSuggestions();
    }
  });

  const refreshSuggestions = async (force: boolean | Event = false): Promise<void> => {
    if (!isOnline.value) return;
    const isForced = force === true;
    if (!isForced && (isLoadingSuggestions.value || isLoadingMoreSuggestions.value)) return;

    const version = ++suggestionsVersion;
    isLoadingSuggestions.value = true;
    isLoadingMoreSuggestions.value = false;
    lastSuggestionsFetch.value = Date.now();

    const isGlobalScope = discoveryScope.value === "global";
    const langs = resolvePlatformLanguages(getCurrentLocale());
    const twitchLang = isGlobalScope ? null : langs.twitch;
    const kickLang = isGlobalScope ? null : langs.kickCode;
    const youtubeLocale = isGlobalScope ? undefined : langs.locale;

    feedTwitchCursor = null;
    feedKickCursor = null;
    feedTwitchLang = twitchLang ?? undefined;
    feedKickLang = kickLang ?? undefined;
    hasMoreSuggestions.value = false;
    pendingScopeRefresh = false;

    try {
      const [twitchInitial, kickInitial, youtubeStreams] = await Promise.all([
        fetchTwitchInitialFeed(twitchLang),
        fetchKickInitialFeed(kickLang),
        fetchYoutubeSuggestions(youtubeLocale),
      ]);

      if (version !== suggestionsVersion) return;

      let currentTwitch = twitchInitial.streams;
      let currentKick = kickInitial.streams;
      feedTwitchCursor = twitchInitial.nextCursor;
      feedKickCursor = kickInitial.nextCursor;
      hasMoreSuggestions.value = feedTwitchCursor !== null || feedKickCursor !== null;
      suggestedStreams.value = interleave(currentTwitch, currentKick, youtubeStreams);
      isLoadingSuggestions.value = false;

      const hasMoreTwitch = twitchInitial.nextCursor !== null;
      const hasMoreKick = kickInitial.nextCursor !== null;

      if (hasMoreTwitch || hasMoreKick) {
        isLoadingMoreSuggestions.value = true;

        try {
          const kickBackgroundPromise = (async () => {
            let cursor = kickInitial.nextCursor;
            let allKick = [...currentKick];
            let pagesFetched = 0;

            while (
              cursor &&
              pagesFetched < KICK_BACKGROUND_MAX_PAGES &&
              allKick.length < REFRESH_CONFIG.suggestionsLimit
            ) {
              const page = await fetchKickLivestreamsPage({
                language: kickLang ?? undefined,
                after: cursor,
                localeTier: 0,
              });
              if (version !== suggestionsVersion) return allKick;
              allKick = deduplicateBy([...allKick, ...page.streams], (s) =>
                s.channel.toLowerCase()
              );
              cursor = page.nextCursor;
              pagesFetched++;
              if (page.streams.length === 0) break;
            }
            if (version === suggestionsVersion) {
              feedKickCursor = cursor;
            }
            return allKick.slice(0, REFRESH_CONFIG.suggestionsLimit);
          })();

          const twitchBackgroundPromise = (async () => {
            let cursor = twitchInitial.nextCursor;
            let allTwitch = [...currentTwitch];
            let pagesFetched = 0;

            while (
              allTwitch.length < REFRESH_CONFIG.suggestionsLimit &&
              cursor &&
              pagesFetched < 5
            ) {
              const page = await fetchTwitchSuggestionsPage(
                cursor,
                twitchLang ?? undefined,
                TWITCH_PAGE_SIZE,
                0
              );
              if (version !== suggestionsVersion) return allTwitch;
              allTwitch = deduplicateBy([...allTwitch, ...page.streams], (s) =>
                s.channel.toLowerCase()
              );
              cursor = page.nextCursor;
              pagesFetched++;

              currentTwitch = allTwitch.slice(0, REFRESH_CONFIG.suggestionsLimit);
              suggestedStreams.value = interleave(currentTwitch, currentKick, youtubeStreams);

              if (page.streams.length === 0) break;
            }
            if (version === suggestionsVersion) {
              feedTwitchCursor = cursor;
            }
            return allTwitch.slice(0, REFRESH_CONFIG.suggestionsLimit);
          })();

          const [finalKick, finalTwitch] = await Promise.all([
            kickBackgroundPromise,
            twitchBackgroundPromise,
          ]);

          if (version !== suggestionsVersion) return;

          currentKick = finalKick;
          currentTwitch = finalTwitch;
          hasMoreSuggestions.value = feedTwitchCursor !== null || feedKickCursor !== null;
          suggestedStreams.value = interleave(currentTwitch, currentKick, youtubeStreams);
        } finally {
          if (version === suggestionsVersion) {
            isLoadingMoreSuggestions.value = false;
          }
        }
      }
    } finally {
      if (version === suggestionsVersion) {
        isLoadingSuggestions.value = false;
        isLoadingMoreSuggestions.value = false;
      }
    }
  };

  onScopeDispose(() => {
    isDisposed = true;
    pendingRecheck = false;
    stopPolling();
    suggestionsVersion++;
    invalidateCategoryContext();
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
  });

  const loadMoreSuggestions = async (): Promise<boolean> => {
    if (
      !isOnline.value ||
      isLoadingSuggestions.value ||
      isLoadingMoreSuggestions.value ||
      (!feedTwitchCursor && !feedKickCursor)
    ) {
      return false;
    }

    const version = suggestionsVersion;
    isLoadingMoreSuggestions.value = true;
    try {
      const [twitchPage, kickPage] = await Promise.all([
        feedTwitchCursor
          ? fetchTwitchSuggestionsPage(feedTwitchCursor, feedTwitchLang, TWITCH_PAGE_SIZE, 0)
          : Promise.resolve({ streams: [], nextCursor: null }),
        feedKickCursor
          ? fetchKickLivestreamsPage({
              language: feedKickLang,
              after: feedKickCursor,
              localeTier: 0,
            })
          : Promise.resolve({ streams: [], nextCursor: null }),
      ]);

      if (version !== suggestionsVersion) return false;

      feedTwitchCursor = twitchPage.nextCursor;
      feedKickCursor = kickPage.nextCursor;
      hasMoreSuggestions.value = feedTwitchCursor !== null || feedKickCursor !== null;

      const added = interleave(twitchPage.streams, kickPage.streams);
      if (added.length > 0) {
        suggestedStreams.value = deduplicateBy(
          [...suggestedStreams.value, ...added],
          (s) => `${s.platform}:${s.channel.toLowerCase()}`
        );
      }
      return added.length > 0;
    } finally {
      if (version === suggestionsVersion) {
        isLoadingMoreSuggestions.value = false;
      }
    }
  };

  const MIN_COMBINED_CATEGORY_STREAMS = 12;

  const fetchStreamsForCategory = async (categoryName: string): Promise<SuggestedStream[]> => {
    const isGlobalScope = discoveryScope.value === "global";
    const langs = resolvePlatformLanguages(getCurrentLocale());
    const catKey = categoryName.toLowerCase().trim();
    const ctxVersion = categoryContextVersion;
    const reqVersion = (categoryRequestVersions.get(catKey) ?? 0) + 1;
    categoryRequestVersions.set(catKey, reqVersion);

    const isStale = () =>
      isDisposed ||
      ctxVersion !== categoryContextVersion ||
      categoryRequestVersions.get(catKey) !== reqVersion;

    if (isGlobalScope) {
      const [twitchGlobal, kickGlobal] = await Promise.all([
        fetchTwitchCategoryStreams(categoryName, undefined, 0),
        fetchKickCategoryStreams(categoryName, undefined, 0),
      ]);
      if (isStale()) return [];
      categoryCursors.set(catKey, {
        twitchCursor: twitchGlobal.nextCursor,
        kickCursor: kickGlobal.nextCursor,
        twitchLang: undefined,
        kickLang: undefined,
        tier: 0,
        contextVersion: ctxVersion,
      });
      return interleave(twitchGlobal.streams, kickGlobal.streams);
    }

    const isEnglish = langs.twitch.toUpperCase() === "EN";
    const [twitchLocal, kickLocal] = await Promise.all([
      fetchTwitchCategoryStreams(categoryName, langs.twitch, 0),
      fetchKickCategoryStreams(categoryName, langs.kickCode, 0),
    ]);
    if (isStale()) return [];

    let combined = deduplicateBy(
      interleave(twitchLocal.streams, kickLocal.streams),
      (s) => `${s.platform}:${s.channel.toLowerCase()}`
    );
    let cursorState: CategoryCursorState = {
      twitchCursor: twitchLocal.nextCursor,
      kickCursor: kickLocal.nextCursor,
      twitchLang: langs.twitch,
      kickLang: langs.kickCode,
      tier: 0,
      contextVersion: ctxVersion,
    };

    if (combined.length < MIN_COMBINED_CATEGORY_STREAMS && !isEnglish) {
      const [twitchEn, kickEn] = await Promise.all([
        fetchTwitchCategoryStreams(categoryName, "EN", 1),
        fetchKickCategoryStreams(categoryName, "en", 1),
      ]);
      if (isStale()) return [];
      combined = deduplicateBy(
        [...combined, ...interleave(twitchEn.streams, kickEn.streams)],
        (s) => `${s.platform}:${s.channel.toLowerCase()}`
      );
      cursorState = {
        twitchCursor: twitchEn.nextCursor,
        kickCursor: kickEn.nextCursor,
        twitchLang: "EN",
        kickLang: "en",
        tier: 1,
        contextVersion: ctxVersion,
      };
    }

    if (combined.length < MIN_COMBINED_CATEGORY_STREAMS) {
      const [twitchGlobal, kickGlobal] = await Promise.all([
        fetchTwitchCategoryStreams(categoryName, undefined, 2),
        fetchKickCategoryStreams(categoryName, undefined, 2),
      ]);
      if (isStale()) return [];
      combined = deduplicateBy(
        [...combined, ...interleave(twitchGlobal.streams, kickGlobal.streams)],
        (s) => `${s.platform}:${s.channel.toLowerCase()}`
      );
      cursorState = {
        twitchCursor: twitchGlobal.nextCursor,
        kickCursor: kickGlobal.nextCursor,
        twitchLang: undefined,
        kickLang: undefined,
        tier: 2,
        contextVersion: ctxVersion,
      };
    }

    categoryCursors.set(catKey, cursorState);
    return combined;
  };

  const hasMoreCategoryStreams = (categoryName: string): boolean => {
    const state = categoryCursors.get(categoryName.toLowerCase().trim());
    return Boolean(
      state &&
      state.contextVersion === categoryContextVersion &&
      (state.twitchCursor || state.kickCursor)
    );
  };

  const loadMoreCategoryStreams = async (categoryName: string): Promise<SuggestedStream[]> => {
    const catKey = categoryName.toLowerCase().trim();
    const state = categoryCursors.get(catKey);
    if (
      !state ||
      state.contextVersion !== categoryContextVersion ||
      (!state.twitchCursor && !state.kickCursor)
    ) {
      return [];
    }

    const ctxVersion = state.contextVersion;
    const reqVersion = categoryRequestVersions.get(catKey);

    const [twitchNext, kickNext] = await Promise.all([
      state.twitchCursor
        ? fetchTwitchCategoryStreams(
            categoryName,
            state.twitchLang,
            state.tier,
            60,
            state.twitchCursor
          )
        : Promise.resolve({ streams: [], nextCursor: null }),
      state.kickCursor
        ? fetchKickCategoryStreams(categoryName, state.kickLang, state.tier, 50, state.kickCursor)
        : Promise.resolve({ streams: [], nextCursor: null }),
    ]);

    if (
      isDisposed ||
      ctxVersion !== categoryContextVersion ||
      categoryRequestVersions.get(catKey) !== reqVersion
    ) {
      return [];
    }

    categoryCursors.set(catKey, {
      ...state,
      twitchCursor: twitchNext.nextCursor,
      kickCursor: kickNext.nextCursor,
    });

    return interleave(twitchNext.streams, kickNext.streams);
  };

  const toggleDiscoveryScope = () => {
    discoveryScope.value = discoveryScope.value === "locale" ? "global" : "locale";
    invalidateCategoryContext();
    if (isOnline.value) {
      void refreshSuggestions(true);
    } else {
      pendingScopeRefresh = true;
    }
  };

  const __test_resetState = () => {
    statuses.value = {};
    previousStatuses.value = {};
    hasCompletedFirstCheck.value = false;
    discoveryScope.value = "locale";
    offlineCounters.clear();
    youtubeTracker.clear();
    clearTwitchClientCaches();
    clearKickClientCaches();
    feedTwitchCursor = null;
    feedKickCursor = null;
    hasMoreSuggestions.value = false;
    invalidateCategoryContext();
    pendingRecheck = false;
    pendingScopeRefresh = false;
    isDisposed = false;
    suggestionsVersion++;
  };

  return {
    statuses,
    suggestedStreams,
    lastSuggestionsFetch,
    isChecking,
    isLoadingSuggestions,
    isLoadingMoreSuggestions,
    hasMoreSuggestions,
    discoveryScope,
    getStatus,
    refreshYouTubeChannels,
    startPolling,
    stopPolling,
    checkAll,
    refreshSuggestions,
    loadMoreSuggestions,
    toggleDiscoveryScope,
    fetchStreamsForCategory,
    hasMoreCategoryStreams,
    loadMoreCategoryStreams,
    __test_resetState,
  };
};

export const useLiveStatus = createSharedComposable(_useLiveStatus);

import { createSharedComposable, useStorage } from "@vueuse/core";
import { computed, reactive, ref, watch, onScopeDispose } from "vue";
import { toast } from "@/composables/useToast";
import { useI18n } from "vue-i18n";
import { useRecents } from "./useRecents";
import { useFocusedStream } from "./useFocusedStream";
import { useMediaCodecs } from "./useMediaCodecs";
import { useRecording } from "./useRecording";
import { useTabs, MAX_GLOBAL_STREAMS } from "./useTabs";
import { usePreferences } from "./usePreferences";
import { WATCH_TIME_CONFIG } from "@/config/watchTime";

export type Platform = "kick" | "twitch" | "youtube" | "custom";

const LEAVE_ANIMATION_MS = 250;

export interface Stream {
  id: string;
  channel: string;
  platform: Platform;
  iframeUrl?: string;
  displayName?: string;
  handle?: string;
}

const _useStreams = () => {
  const { t } = useI18n();
  const { beforeClose } = useRecording();
  const {
    activeTab,
    activeTabId,
    allStreams,
    mountedStreams,
    findTabByStream,
    setActiveTabStreams,
    removeStreamFromAnyTab,
    switchTab,
  } = useTabs();
  const { addRecent } = useRecents();
  const { clearFocus, focusedStreamId } = useFocusedStream();
  const { checkVideoCodecs } = useMediaCodecs();
  const { backgroundTabAudioEnabled } = usePreferences();

  const streams = computed<Stream[]>({
    get: () => activeTab.value.streams,
    set: (next) => setActiveTabStreams(next),
  });

  // tracks streams currently animating out (two-phase removal)
  // prevents iframe destruction caused by immediate DOM removal/reflow
  const leavingIds = reactive(new Set<string>());

  // Session watch time tracking
  const sessionStartTimes = reactive<Record<string, number>>({});

  // Reactively track changes to mounted streams to manage session start times without crediting dormant tabs
  watch(
    mountedStreams,
    (newStreams) => {
      newStreams.forEach((s) => {
        if (!sessionStartTimes[s.id]) {
          sessionStartTimes[s.id] = Date.now();
        }
      });
      const newIds = new Set(newStreams.map((s) => s.id));
      for (const id in sessionStartTimes) {
        if (!newIds.has(id)) {
          delete sessionStartTimes[id];
        }
      }
    },
    { immediate: true, deep: true, flush: "sync" }
  );

  const now = ref(Date.now());

  // Historical watch time tracking
  const watchHistory = useStorage<Record<string, number>>("watch-history", {});
  const memoryAccumulator = reactive<Record<string, number>>({});
  let lastTickTime = Date.now();
  let lastSyncTime = Date.now();

  const flushStreamWatchTime = (stream: Stream) => {
    const key = `${stream.platform}:${stream.channel.toLowerCase()}`;
    const val = memoryAccumulator[key];
    const history = watchHistory.value;
    if (val !== undefined && history) {
      history[key] = (history[key] || 0) + val;
      delete memoryAccumulator[key];
    }
  };

  const flushAllWatchTime = () => {
    const history = watchHistory.value;
    if (!history) return;
    for (const key in memoryAccumulator) {
      const val = memoryAccumulator[key];
      if (val !== undefined) {
        history[key] = (history[key] || 0) + val;
      }
      delete memoryAccumulator[key];
    }
  };

  const tick = (currentNow: number) => {
    now.value = currentNow;

    const trackedStreams = backgroundTabAudioEnabled.value ? mountedStreams.value : streams.value;

    if (trackedStreams.length === 0) {
      lastSyncTime = currentNow;
      lastTickTime = currentNow;
      return;
    }

    const delta = Math.max(0, currentNow - lastTickTime);

    trackedStreams.forEach((s) => {
      // Only accumulate for streams that are not currently animating out/leaving
      if (!leavingIds.has(s.id)) {
        const key = `${s.platform}:${s.channel.toLowerCase()}`;
        memoryAccumulator[key] = (memoryAccumulator[key] || 0) + delta;
      }
    });

    if (currentNow - lastSyncTime >= WATCH_TIME_CONFIG.syncIntervalMs) {
      flushAllWatchTime();
      lastSyncTime = currentNow;
    }

    lastTickTime = currentNow;
  };

  // Single background ticker for both session timer and historical accumulation
  const intervalId = setInterval(() => {
    tick(Date.now());
  }, WATCH_TIME_CONFIG.tickIntervalMs);

  onScopeDispose(() => {
    clearInterval(intervalId);
  });

  /**
   * @brief Add a stream
   *
   * Checks if the stream is already added, showing a warning toast if so.
   * Otherwise, the new entry is appended to the bottom of the list,
   * a success toast is displayed, and it is added to the recent channels list.
   *
   * @param channel The channel name
   * @param platform The platform
   * @param iframeUrl The iframe URL (optional)
   * @return void
   */
  const addStream = (
    channel: string,
    platform: Platform,
    iframeUrl?: string,
    displayName?: string,
    handle?: string
  ) => {
    const cleanHandle = handle ? handle.replace(/^@+/, "").trim() : undefined;
    const streamName = displayName || cleanHandle || channel;

    const existingTab = findTabByStream(channel, platform, iframeUrl);
    if (existingTab) {
      if (existingTab.id === activeTabId.value) {
        toast.warning(t("toasts.add.alreadyAdded"));
        return;
      }
      switchTab(existingTab.id);
      toast.info(t("tabs.switchedToExisting", { channel: streamName }));
      return;
    }

    if (allStreams.value.length >= MAX_GLOBAL_STREAMS) {
      toast.warning(t("toasts.add.maxStreams"));
      return;
    }

    checkVideoCodecs();

    const newId = crypto.randomUUID();
    streams.value = [
      ...streams.value,
      {
        id: newId,
        channel,
        platform,
        ...(iframeUrl && { iframeUrl }),
        ...(displayName && { displayName }),
        ...(cleanHandle && { handle: cleanHandle }),
      },
    ];

    now.value = Date.now();

    toast.success(`${streamName} ${t("toasts.add.added")}`);
    addRecent(channel, platform, iframeUrl, displayName, cleanHandle);
  };

  const cleanupRemovedStreams = (removedStreams: Stream[]) => {
    removedStreams.forEach((s) => {
      leavingIds.delete(s.id);
      flushStreamWatchTime(s);
    });
  };

  /**
   * @brief Remove a stream
   *
   * Removes a stream from the list of streams.
   *
   * @param id The stream ID
   * @return void
   */
  const finishRemoval = (id: string) => {
    const stream = removeStreamFromAnyTab(id);
    if (!stream) return;

    if (focusedStreamId.value === id) {
      clearFocus();
    }

    flushStreamWatchTime(stream);
  };

  /**
   * @brief Request stream removal with animation
   *
   * Two-phase removal: first marks the stream as "leaving" to trigger
   * a CSS fade-out animation, then removes it from the array after
   * the animation completes. This prevents cross-origin iframes from
   * being destroyed by TransitionGroup DOM manipulation / grid reflow.
   *
   * @param id The stream ID
   * @return void
   */
  const removeStream = async (id: string, animate = false) => {
    const stream = allStreams.value.find((s) => s.id === id);
    if (!stream || leavingIds.has(id)) return;
    const allowed = beforeClose([stream]);
    if (allowed !== true && !(await allowed)) return;
    if (!animate) return finishRemoval(id);
    if (leavingIds.has(id)) return;
    leavingIds.add(id);

    setTimeout(() => {
      leavingIds.delete(id);
      finishRemoval(id);
    }, LEAVE_ANIMATION_MS);
  };

  const requestRemoveStream = (id: string) => removeStream(id, true);

  const isLeaving = (id: string) => leavingIds.has(id);

  /**
   * @brief Get unique Vue render key for a stream
   */
  const getStreamKey = (stream: Stream) => stream.id;

  /**
   * @brief Clear all streams
   *
   * Clears all streams from the list.
   *
   * @return void
   */
  const clearStreams = async () => {
    const target = streams.value;
    const allowed = beforeClose(target);
    if (allowed !== true && !(await allowed)) return false;
    if (target !== streams.value) return false;
    flushAllWatchTime();
    streams.value = [];
    leavingIds.clear();
    clearFocus();
    return true;
  };

  /**
   * @brief Grid class
   *
   * Returns the grid class based on the number of streams.
   *
   * @return string
   */
  const gridClass = computed(() => {
    const count = streams.value.length;

    if (count === 1) return "grid-cols-1 grid-rows-1";
    if (count === 2) return "grid-cols-1 grid-rows-2";
    if (count === 3) return "grid-cols-2 grid-rows-2";
    if (count === 4) return "grid-cols-2 grid-rows-2";
    if (count <= 6) return "grid-cols-3 grid-rows-2";
    if (count <= 9) return "grid-cols-3 grid-rows-3";

    return "grid-cols-4 grid-rows-3";
  });

  const resetTimerState = () => {
    lastTickTime = Date.now();
    lastSyncTime = Date.now();
    for (const key in memoryAccumulator) {
      delete memoryAccumulator[key];
    }
  };

  return {
    streams,
    allStreams,
    mountedStreams,
    addStream,
    removeStream,
    requestRemoveStream,
    isLeaving,
    getStreamKey,
    clearStreams,
    cleanupRemovedStreams,
    gridClass,
    sessionStartTimes,
    now,
    watchHistory,
    resetTimerState,
    tick,
  };
};

export const useStreams = createSharedComposable(_useStreams);

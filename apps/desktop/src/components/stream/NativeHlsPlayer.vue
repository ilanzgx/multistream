<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from "vue";
import { onClickOutside, useStorage } from "@vueuse/core";
import Hls from "hls.js";
import { invoke } from "@tauri-apps/api/core";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { useI18n } from "vue-i18n";
import {
  Play,
  Pause,
  Volume2,
  Volume1,
  VolumeX,
  Maximize,
  Minimize,
  Settings,
  Users,
  VideoOff,
  Loader2,
  RotateCw,
  Check,
  Activity,
  X,
} from "@lucide/vue";
import { KickIcon, TwitchIcon } from "@/components/icons";
import { useNetworkStatus } from "@/composables/useNetworkStatus";

const props = withDefaults(
  defineProps<{
    platform?: "twitch" | "kick";
    channel: string;
    displayName?: string;
    gameName?: string;
    channelid?: string;
    title?: string;
    viewerCount?: number;
    avatarUrl?: string | null;
    isFocused?: boolean;
    backgroundMuted?: boolean;
  }>(),
  {
    platform: "twitch",
  }
);

const hlsCommand = computed(() =>
  props.platform === "kick" ? "kick_get_hls_url" : "twitch_get_hls_url"
);

const { t } = useI18n();
const { isOnline } = useNetworkStatus();

const isCompact = computed(() => !props.isFocused && !isFullscreen.value);
const videoRef = ref<HTMLVideoElement | null>(null);
const containerRef = ref<HTMLDivElement | null>(null);
const isLoading = ref(true);
const isBuffering = ref(false);
const hasError = ref(false);
const isOffline = ref(false);
const errorDetails = ref("");
let hls: Hls | null = null;
let retryCount = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let isDisposed = false;
const MAX_RETRIES = 3;

function retryLoad() {
  retryCount = 0;
  hasError.value = false;
  isOffline.value = false;
  errorDetails.value = "";
  loadStream();
}

const isPlaying = ref(true);
const isMuted = ref(true);
const effectiveMuted = computed(() => isMuted.value || Boolean(props.backgroundMuted));
const storedVolume = useStorage<number>("nativePlayer.volume", 50);
const volume = computed({
  get: () => [storedVolume.value],
  set: (val: number[]) => {
    storedVolume.value = val[0] ?? 50;
  },
});

const volumeFeedback = ref<string | null>(null);
let volumeFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

function showVolumeFeedback(text: string) {
  volumeFeedback.value = text;
  if (volumeFeedbackTimer) clearTimeout(volumeFeedbackTimer);
  volumeFeedbackTimer = setTimeout(() => {
    volumeFeedback.value = null;
    volumeFeedbackTimer = null;
  }, 900);
}

watch(effectiveMuted, (muted) => {
  if (videoRef.value) {
    videoRef.value.muted = muted;
  }
});

watch(storedVolume, (v) => {
  if (videoRef.value) {
    videoRef.value.volume = Math.max(0, Math.min(100, v)) / 100;
  }
});
const isFullscreen = ref(false);
const showControls = ref(true);
const qualityMenuOpen = ref(false);
const qualityMenuRef = ref<HTMLDivElement | null>(null);
const showStats = ref(false);
const liveDriftSec = ref<number | null>(null);
const stats = ref({
  resolution: "-",
  bitrate: "-",
  latency: "-",
  buffer: "-",
  dropped: "0 / 0",
});
let statsInterval: ReturnType<typeof setInterval> | null = null;

onClickOutside(qualityMenuRef, () => {
  qualityMenuOpen.value = false;
});
const availableLevels = ref<
  { index: number; height: number; fps: number; bitrate: number; label: string }[]
>([]);
const sortedLevels = computed(() =>
  availableLevels.value.toSorted((a, b) => b.height - a.height || b.fps - a.fps)
);
const currentLevelIndex = ref(-1);
const activeLevelIndex = ref(-1);
let hideTimer: ReturnType<typeof setTimeout> | null = null;

const volumeIcon = computed(() => {
  const v = volume.value[0] ?? 0;
  if (effectiveMuted.value || v === 0) return VolumeX;
  if (v < 50) return Volume1;
  return Volume2;
});

const currentQualityLabel = computed(() => {
  if (currentLevelIndex.value === -1) {
    const active = availableLevels.value[activeLevelIndex.value];
    if (!isCompact.value && active?.label) {
      return `${t("nativePlayer.quality.auto")} (${active.label})`;
    }
    return t("nativePlayer.quality.auto");
  }
  return availableLevels.value[currentLevelIndex.value]?.label || t("nativePlayer.quality.auto");
});

const isBehindLive = computed(
  () => isPlaying.value && liveDriftSec.value !== null && liveDriftSec.value > 10
);

function resetHideTimer() {
  if (hideTimer) clearTimeout(hideTimer);
  showControls.value = true;
  if (!isPlaying.value) return;
  hideTimer = setTimeout(() => {
    if (!qualityMenuOpen.value && isPlaying.value) showControls.value = false;
  }, 2500);
}

function onMouseMove() {
  resetHideTimer();
}

function onMouseLeave() {
  if (hideTimer) clearTimeout(hideTimer);
  if (!qualityMenuOpen.value && isPlaying.value) showControls.value = false;
}

function togglePlay() {
  const video = videoRef.value;
  if (!video) return;
  if (video.paused) {
    if (hls && hls.liveSyncPosition) {
      video.currentTime = hls.liveSyncPosition;
    }
    video.play().catch(() => {});
  } else {
    video.pause();
  }
}

function toggleMute(withFeedback = false) {
  if (!videoRef.value) return;
  isMuted.value = !isMuted.value;
  videoRef.value.muted = effectiveMuted.value;
  if (withFeedback) {
    showVolumeFeedback(isMuted.value ? "0%" : `${storedVolume.value}%`);
  }
}

function onVolumeChange(val: number[] | undefined, withFeedback = false) {
  if (!val) return;
  const v = Math.max(0, Math.min(100, Math.round(val[0] ?? 0)));
  volume.value = [v];
  if (!videoRef.value) return;
  videoRef.value.volume = v / 100;
  if (v > 0 && isMuted.value) {
    isMuted.value = false;
    videoRef.value.muted = effectiveMuted.value;
  }
  if (v === 0) {
    isMuted.value = true;
    videoRef.value.muted = true;
  }
  if (withFeedback) {
    showVolumeFeedback(`${v}%`);
  }
}

function adjustVolume(delta: number) {
  const current = isMuted.value ? 0 : storedVolume.value;
  const next = Math.max(0, Math.min(100, current + delta));
  onVolumeChange([next], true);
}

function onWheelVolume(e: WheelEvent) {
  if (qualityMenuOpen.value || isLoading.value || hasError.value || isOffline.value) return;
  e.preventDefault();
  adjustVolume(e.deltaY < 0 ? 5 : -5);
}

function onKeydown(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.isContentEditable ||
      target.closest('button, [role="slider"]'))
  ) {
    return;
  }
  if (isLoading.value || hasError.value || isOffline.value) return;

  switch (e.key) {
    case " ":
    case "k":
    case "K":
      e.preventDefault();
      togglePlay();
      break;
    case "m":
    case "M":
      e.preventDefault();
      toggleMute(true);
      break;
    case "f":
    case "F":
      e.preventDefault();
      toggleFullscreen();
      break;
    case "ArrowUp":
      e.preventDefault();
      adjustVolume(5);
      break;
    case "ArrowDown":
      e.preventDefault();
      adjustVolume(-5);
      break;
  }
}

function snapToLive() {
  const video = videoRef.value;
  if (!video) return;
  if (hls && hls.liveSyncPosition) {
    video.currentTime = hls.liveSyncPosition;
  } else if (video.seekable && video.seekable.length > 0) {
    video.currentTime = video.seekable.end(video.seekable.length - 1);
  }
  if (video.paused) {
    video.play().catch(() => {});
  }
}

function setQuality(index: number) {
  if (!hls) return;
  hls.currentLevel = index;
  currentLevelIndex.value = index;
  qualityMenuOpen.value = false;
}

function toggleQualityMenu() {
  qualityMenuOpen.value = !qualityMenuOpen.value;
  if (qualityMenuOpen.value) {
    if (hideTimer) clearTimeout(hideTimer);
  } else {
    resetHideTimer();
  }
}

async function toggleFullscreen() {
  if (!containerRef.value) return;
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    isFullscreen.value = false;
  } else {
    await containerRef.value.requestFullscreen();
    isFullscreen.value = true;
  }
}

function onFullscreenChange() {
  isFullscreen.value = document.fullscreenElement === containerRef.value;
}

function buildLevelLabel(level: { height: number; attrs?: Record<string, string> }) {
  if (!level.height) return t("nativePlayer.quality.audio");
  const fps = level.attrs?.["FRAME-RATE"];
  const fpsNum = fps ? Math.round(parseFloat(fps)) : null;
  const suffix = fpsNum && fpsNum > 30 ? fpsNum.toString() : "";
  return `${level.height}p${suffix}`;
}

function scheduleRetry() {
  if (isDisposed) return;
  if (!isOnline.value) {
    // Avoid exhausting retry attempts while the host is disconnected; will auto-recover upon reconnect
    return;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
  }
  retryCount++;
  const delay = Math.min(1000 * 2 ** retryCount, 10000);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    loadStream();
  }, delay);
}

let currentLoadId = 0;

async function loadStream() {
  if (isDisposed) return;
  const loadId = ++currentLoadId;

  isLoading.value = true;
  isBuffering.value = false;
  hasError.value = false;
  isOffline.value = false;
  errorDetails.value = "";

  try {
    const url = await invoke<string>(hlsCommand.value, { channel: props.channel });
    if (isDisposed || currentLoadId !== loadId) return;

    await nextTick();
    if (!videoRef.value) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (isDisposed || currentLoadId !== loadId) return;

    if (!videoRef.value) {
      hasError.value = true;
      errorDetails.value = t("settings.nativePlayer.videoRefError");
      isLoading.value = false;
      return;
    }

    const v = volume.value[0] ?? 50;
    videoRef.value.volume = v / 100;
    videoRef.value.muted = effectiveMuted.value || v === 0;

    if (hls) {
      hls.destroy();
      hls = null;
    }

    if (Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        backBufferLength: 30,
        capLevelToPlayerSize: true,
      });

      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        if (isDisposed) return;
        isLoading.value = false;
        retryCount = 0;

        availableLevels.value = data.levels.map((l, idx) => {
          const fpsRaw = l.attrs?.["FRAME-RATE"];
          const fpsNum = fpsRaw ? Math.round(parseFloat(fpsRaw)) : 0;
          return {
            index: idx,
            height: l.height,
            fps: fpsNum,
            bitrate: l.bitrate || 0,
            label: buildLevelLabel(l),
          };
        });
        currentLevelIndex.value = hls!.currentLevel;
        activeLevelIndex.value = hls!.currentLevel;

        videoRef.value?.play().catch(() => {});
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
        activeLevelIndex.value = data.level;
        if (currentLevelIndex.value === -1) return;
        currentLevelIndex.value = data.level;
      });

      let networkRetryCount = 0;

      // Reset network retry counter on successful fragment load
      hls.on(Hls.Events.FRAG_LOADED, () => {
        networkRetryCount = 0;
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (isDisposed) return;

        if (!data.fatal) return;

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (!isOnline.value) {
            isLoading.value = false;
            return;
          }

          if (data.response && data.response.code === 404) {
            isOffline.value = true;
            isLoading.value = false;
            hasError.value = false;
            return;
          }

          // If token expired (403), immediately get a fresh URL instead of startLoad()
          if (data.response && data.response.code === 403) {
            if (retryCount < MAX_RETRIES) {
              scheduleRetry();
            } else {
              hasError.value = true;
              errorDetails.value = t("nativePlayer.errors.tokenExpired");
              isLoading.value = false;
            }
            return;
          }

          if (networkRetryCount < 3) {
            networkRetryCount++;
            hls?.startLoad();
            return;
          }
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls?.recoverMediaError();
          return;
        }

        // If we reach here, it's a fatal error that Hls.js can't recover from natively.
        if (!isOnline.value) {
          isLoading.value = false;
          return;
        }

        // Pragmatic fix: fetch a new URL instead of freezing/dying.
        if (retryCount < MAX_RETRIES) {
          scheduleRetry();
        } else {
          hasError.value = true;
          errorDetails.value = t("nativePlayer.errors.hlsError", {
            type: data.type,
            details: data.details,
          });
          isLoading.value = false;
        }
      });

      hls.loadSource(url);
      hls.attachMedia(videoRef.value);
    } else if (videoRef.value.canPlayType("application/vnd.apple.mpegurl")) {
      videoRef.value.src = url;
      videoRef.value.addEventListener(
        "loadedmetadata",
        () => {
          if (isDisposed) return;
          isLoading.value = false;
          videoRef.value?.play().catch(() => {});
        },
        { once: true }
      );
      videoRef.value.addEventListener(
        "error",
        (_err) => {
          if (isDisposed) return;
          if (retryCount < MAX_RETRIES) {
            scheduleRetry();
          } else {
            hasError.value = true;
            errorDetails.value = t("nativePlayer.errors.playbackError");
            isLoading.value = false;
          }
        },
        { once: true }
      );
    } else {
      hasError.value = true;
      errorDetails.value = t("settings.nativePlayer.notSupportedError");
      isLoading.value = false;
    }
  } catch (err) {
    if (isDisposed || currentLoadId !== loadId) return;
    console.error(`[NativeHlsPlayer:${props.platform}] Failed to load stream:`, err);

    if (!isOnline.value) {
      isLoading.value = false;
      return;
    }

    const errStr = String(err).toLowerCase();
    if (errStr.includes("offline")) {
      isOffline.value = true;
      isLoading.value = false;
      hasError.value = false;
      return;
    }

    errorDetails.value = String(err);
    if (retryCount < MAX_RETRIES) {
      scheduleRetry();
    } else {
      hasError.value = true;
      isLoading.value = false;
    }
  }
}

watch(qualityMenuOpen, (open) => {
  if (!open) {
    resetHideTimer();
  }
});

let clickCount = 0;
let clickTimer: ReturnType<typeof setTimeout> | null = null;

function handleVideoClick() {
  clickCount++;
  if (clickCount === 1) {
    clickTimer = setTimeout(() => {
      clickCount = 0;
      togglePlay();
    }, 250);
  } else if (clickCount === 2) {
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
    clickCount = 0;
    toggleFullscreen();
  }
}

let stallWatchdog: ReturnType<typeof setTimeout> | null = null;
let offlinePollingTimer: ReturnType<typeof setInterval> | null = null;

function clearWatchdog() {
  if (stallWatchdog) {
    clearTimeout(stallWatchdog);
    stallWatchdog = null;
  }
}

function startOfflinePolling() {
  if (offlinePollingTimer) return;
  // Poll silently every 30 seconds to see if stream is back online
  offlinePollingTimer = setInterval(async () => {
    if (isDisposed) return;
    try {
      const url = await invoke<string>(hlsCommand.value, { channel: props.channel });
      if (url && !isDisposed) {
        stopOfflinePolling();
        loadStream();
      }
    } catch {
      // Still offline
    }
  }, 30000);
}

function stopOfflinePolling() {
  if (offlinePollingTimer) {
    clearInterval(offlinePollingTimer);
    offlinePollingTimer = null;
  }
}

watch(isOffline, (offline) => {
  if (offline) {
    startOfflinePolling();
  } else {
    stopOfflinePolling();
  }
});

function onVideoPlaying() {
  isPlaying.value = true;
  isBuffering.value = false;
  clearWatchdog();
  resetHideTimer();
}

function onVideoPaused() {
  isPlaying.value = false;
  isBuffering.value = false;
  clearWatchdog();
  if (hideTimer) clearTimeout(hideTimer);
  showControls.value = true;
}

function onVideoWaiting() {
  if (!isPlaying.value) return;
  isBuffering.value = true;
  clearWatchdog();
  // Auto-recover if stuck in buffering for 4 seconds
  stallWatchdog = setTimeout(() => {
    if (isBuffering.value && isPlaying.value && videoRef.value) {
      // Simulate manual pause
      videoRef.value.pause();
      // Simulate quality switch to force buffer flush
      if (hls) {
        hls.nextLoadLevel = hls.currentLevel;
      }
      // Resume playback at live edge
      snapToLive();
    }
  }, 4000);
}

function onVideoEnded() {
  isOffline.value = true;
  isLoading.value = false;
  isBuffering.value = false;
  hasError.value = false;
  clearWatchdog();
}

function onStreamReloadEvent(e: Event) {
  const customEvent = e as CustomEvent<{ channel?: string; channelid?: string }>;
  if (!customEvent.detail) {
    retryLoad();
    return;
  }
  if (customEvent.detail.channelid && props.channelid) {
    if (customEvent.detail.channelid === props.channelid) {
      retryLoad();
    }
  } else if (customEvent.detail.channel === props.channel) {
    retryLoad();
  }
}

function updateTelemetry() {
  const video = videoRef.value;
  if (!video || isLoading.value || hasError.value || isOffline.value) {
    liveDriftSec.value = null;
    return;
  }

  liveDriftSec.value =
    hls?.liveSyncPosition && video.currentTime > 0
      ? Math.max(0, hls.liveSyncPosition - video.currentTime)
      : null;

  if (!showStats.value) return;

  let latency: number | null = null;
  if (hls) {
    if (typeof hls.latency === "number" && Number.isFinite(hls.latency) && hls.latency >= 0) {
      latency = hls.latency;
    } else if (liveDriftSec.value !== null) {
      latency = liveDriftSec.value;
    }
  }

  const active = availableLevels.value[activeLevelIndex.value];
  const fpsSuffix = active?.fps && active.fps > 0 ? ` @${active.fps}fps` : "";
  const resolution =
    video.videoWidth > 0 ? `${video.videoWidth}x${video.videoHeight}${fpsSuffix}` : "-";

  let bufferSec = 0;
  for (let i = 0; i < video.buffered.length; i++) {
    const start = video.buffered.start(i);
    const end = video.buffered.end(i);
    if (video.currentTime >= start - 0.5 && video.currentTime <= end) {
      bufferSec = Math.max(0, end - video.currentTime);
      break;
    }
  }

  const quality = video.getVideoPlaybackQuality?.();
  const dropped = quality ? `${quality.droppedVideoFrames} / ${quality.totalVideoFrames}` : "0 / 0";

  const bitrateBps = active?.bitrate || hls?.bandwidthEstimate || 0;
  const bitrate =
    bitrateBps >= 1_000_000
      ? `${(bitrateBps / 1_000_000).toFixed(1)} Mbps`
      : bitrateBps > 0
        ? `${Math.round(bitrateBps / 1000)} kbps`
        : "-";

  stats.value = {
    resolution,
    bitrate,
    latency: latency !== null ? `${latency.toFixed(1)}s` : "-",
    buffer: `${bufferSec.toFixed(1)}s`,
    dropped,
  };
}

function toggleStats() {
  showStats.value = !showStats.value;
  qualityMenuOpen.value = false;
  if (showStats.value) {
    updateTelemetry();
  }
}

onMounted(() => {
  loadStream();
  statsInterval = setInterval(updateTelemetry, 1000);
  document.addEventListener("fullscreenchange", onFullscreenChange);
  window.addEventListener("multistream-reload-stream", onStreamReloadEvent);
});

onBeforeUnmount(() => {
  isDisposed = true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (clickTimer) {
    clearTimeout(clickTimer);
    clickTimer = null;
  }
  if (volumeFeedbackTimer) {
    clearTimeout(volumeFeedbackTimer);
    volumeFeedbackTimer = null;
  }
  if (statsInterval) {
    clearInterval(statsInterval);
    statsInterval = null;
  }
  clearWatchdog();
  stopOfflinePolling();
  if (hls) {
    hls.destroy();
    hls = null;
  }
  document.removeEventListener("fullscreenchange", onFullscreenChange);
  window.removeEventListener("multistream-reload-stream", onStreamReloadEvent);
});
</script>

<template>
  <div
    ref="containerRef"
    tabindex="0"
    class="relative w-full h-full bg-black group select-none focus:outline-none"
    @mousemove="onMouseMove"
    @mouseleave="onMouseLeave"
    @wheel="onWheelVolume"
    @keydown="onKeydown"
    @click.self="togglePlay"
  >
    <Skeleton v-if="isLoading" class="absolute inset-0 bg-[#1e2127]" />
    <div
      v-if="hasError"
      class="absolute inset-0 flex flex-col items-center justify-center bg-[#0f1115] p-4 text-center z-10"
    >
      <p class="text-red-400 font-medium text-sm mb-1">
        {{ t("settings.nativePlayer.loadError") }}
      </p>
      <p
        v-if="errorDetails"
        class="text-gray-400 text-xs font-mono max-w-xs wrap-break-word opacity-80"
      >
        {{ errorDetails }}
      </p>
      <button
        class="mt-3 px-3 py-1.5 text-xs font-medium rounded-md bg-[#1e2127] hover:bg-[#2a2d33] border border-[#2a2d33] text-zinc-300 hover:text-white transition-colors cursor-pointer flex items-center gap-1.5"
        @click="retryLoad"
      >
        <RotateCw class="size-3" />
        {{ t("nativePlayer.retry") }}
      </button>
    </div>

    <!-- Offline Overlay -->
    <div
      v-if="isOffline"
      class="absolute inset-0 flex flex-col items-center justify-center bg-[#0f1115]/90 p-4 text-center z-10 backdrop-blur-sm"
    >
      <div class="relative mb-3">
        <img
          v-if="props.avatarUrl"
          :src="props.avatarUrl"
          :alt="props.channel"
          class="size-16 rounded-full object-cover ring-4 ring-white/5"
        />
        <div
          v-else
          class="size-16 rounded-full bg-white/5 flex items-center justify-center ring-4 ring-white/5"
        >
          <VideoOff class="size-8 text-gray-500" />
        </div>

        <!-- Platform badge -->
        <div
          class="absolute -bottom-1 -right-1 rounded-full p-1 border-[2.5px] border-[#0f1115] flex items-center justify-center shadow-md"
          :class="props.platform === 'kick' ? 'bg-[#53FC18]' : 'bg-[#9146FF]'"
        >
          <KickIcon v-if="props.platform === 'kick'" class="size-3 text-[#0f1115]" />
          <TwitchIcon v-else class="size-3 text-white" />
        </div>
      </div>
      <p class="text-white font-semibold text-lg tracking-wide mb-1">
        {{ props.displayName || props.channel }}
      </p>
      <p class="text-gray-400 text-sm font-medium">
        {{ t("nativePlayer.offline.title") }}
      </p>
    </div>

    <div
      v-if="isBuffering && !isLoading && !hasError && !isOffline"
      class="absolute inset-0 flex items-center justify-center pointer-events-none z-10"
    >
      <Loader2 class="size-8 text-white animate-spin opacity-75" />
    </div>

    <video
      ref="videoRef"
      class="w-full h-full object-contain cursor-pointer"
      :class="{ 'opacity-0': isLoading }"
      autoplay
      playsinline
      :muted="effectiveMuted"
      @play="onVideoPlaying"
      @playing="onVideoPlaying"
      @pause="onVideoPaused"
      @waiting="onVideoWaiting"
      @ended="onVideoEnded"
      @click="handleVideoClick"
    />

    <!-- Paused center Play indicator -->
    <Transition name="hud-fade">
      <button
        v-if="!isPlaying && !isLoading && !hasError && !isOffline && !isBuffering"
        class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 rounded-full bg-black/60 hover:bg-black/75 border border-white/15 backdrop-blur-sm text-white transition-colors cursor-pointer shadow-lg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
        :class="isCompact ? 'p-2.5' : 'p-3.5'"
        :aria-label="t('common.play')"
        @click.stop="togglePlay"
      >
        <Play :class="isCompact ? 'size-5 translate-x-0.5' : 'size-6 translate-x-0.5'" />
      </button>
    </Transition>

    <!-- Transient Volume Feedback Pill -->
    <Transition name="hud-fade">
      <div
        v-if="volumeFeedback"
        class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-20 pointer-events-none flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0f1115]/85 border border-white/10 backdrop-blur-md text-white text-xs font-medium shadow-lg"
      >
        <component :is="volumeIcon" class="size-3.5 text-zinc-300" />
        <span class="tabular-nums">{{ volumeFeedback }}</span>
      </div>
    </Transition>

    <!-- Stats for Nerds Overlay -->
    <Transition name="hud-fade">
      <div
        v-if="showStats && !isLoading && !hasError && !isOffline"
        class="absolute z-20 bg-[#0f1115]/85 backdrop-blur-md border border-white/10 rounded-lg font-mono text-zinc-300 shadow-xl transition-[top] duration-200"
        :class="[
          isCompact
            ? 'left-2 px-2 py-1.5 text-[9px] min-w-36'
            : 'left-3 px-2.5 py-2 text-[10px] min-w-44',
          showControls ? (isCompact ? 'top-11' : 'top-14') : isCompact ? 'top-2' : 'top-3',
        ]"
      >
        <div
          class="flex items-center justify-between gap-3 border-b border-white/10"
          :class="isCompact ? 'pb-0.5 mb-1' : 'pb-1 mb-1.5'"
        >
          <span
            class="text-zinc-400 uppercase tracking-wider font-semibold"
            :class="isCompact ? 'text-[8px]' : 'text-[9px]'"
          >
            {{ t("nativePlayer.stats.title") }}
          </span>
          <button
            class="text-zinc-400 hover:text-white transition-colors cursor-pointer"
            :aria-label="t('nativePlayer.stats.close')"
            @click.stop="showStats = false"
          >
            <X :class="isCompact ? 'size-2.5' : 'size-3'" />
          </button>
        </div>
        <div
          class="grid grid-cols-[max-content_1fr]"
          :class="isCompact ? 'gap-x-2.5 gap-y-0.5' : 'gap-x-3 gap-y-0.5'"
        >
          <span class="text-zinc-500">{{ t("nativePlayer.stats.resolution") }}</span>
          <span class="text-right tabular-nums text-white">{{ stats.resolution }}</span>
          <span class="text-zinc-500">{{ t("nativePlayer.stats.bitrate") }}</span>
          <span class="text-right tabular-nums">{{ stats.bitrate }}</span>
          <span class="text-zinc-500">{{ t("nativePlayer.stats.latency") }}</span>
          <span class="text-right tabular-nums">{{ stats.latency }}</span>
          <span class="text-zinc-500">{{ t("nativePlayer.stats.buffer") }}</span>
          <span class="text-right tabular-nums">{{ stats.buffer }}</span>
          <span class="text-zinc-500">{{ t("nativePlayer.stats.droppedFrames") }}</span>
          <span class="text-right tabular-nums">{{ stats.dropped }}</span>
        </div>
      </div>
    </Transition>

    <!-- HUD Overlay -->
    <Transition name="hud-fade">
      <div
        v-show="showControls && !isLoading && !hasError && !isOffline"
        class="absolute inset-0 pointer-events-none"
      >
        <!-- Top gradient + channel info -->
        <div
          class="absolute top-0 left-0 right-0 bg-linear-to-b from-black/75 to-transparent"
          :class="isCompact ? 'px-2.5 pt-2 pb-5' : 'px-3 pt-3 pb-8'"
        >
          <div class="flex items-center gap-2.5 max-w-[65%]">
            <div v-if="props.avatarUrl" class="relative shrink-0">
              <img
                :src="props.avatarUrl"
                :alt="props.channel"
                class="rounded-full object-cover ring-1 ring-white/15"
                :class="isCompact ? 'size-7' : 'size-8'"
              />
              <div
                class="absolute -bottom-0.5 -right-0.5 rounded-full p-0.5 border border-[#0f1115] flex items-center justify-center"
                :class="props.platform === 'kick' ? 'bg-[#53FC18]' : 'bg-[#9146FF]'"
              >
                <KickIcon v-if="props.platform === 'kick'" class="size-2 text-[#0f1115]" />
                <TwitchIcon v-else class="size-2 text-white" />
              </div>
            </div>
            <div class="min-w-0 flex flex-col justify-center">
              <div class="flex items-center gap-2 min-w-0">
                <p class="text-white text-sm font-semibold leading-tight truncate shrink-0">
                  {{ props.displayName || props.channel }}
                </p>
                <span
                  v-if="props.viewerCount !== undefined"
                  class="flex items-center gap-1 text-[10px] text-rose-400 font-bold bg-black/45 px-1.5 py-0.5 rounded-md shrink-0 tabular-nums"
                >
                  <Users class="size-3" />
                  {{ props.viewerCount.toLocaleString() }}
                </span>
              </div>
              <p
                v-if="props.gameName || props.title"
                class="text-zinc-400 text-xs leading-tight truncate mt-0.5"
              >
                <span v-if="props.gameName" class="text-zinc-300 font-medium">{{
                  props.gameName
                }}</span>
                <span v-if="props.gameName && props.title" class="text-zinc-500 mx-1.5">—</span>
                <span v-if="props.title">{{ props.title }}</span>
              </p>
            </div>
          </div>
        </div>

        <!-- Bottom gradient + controls -->
        <div
          class="absolute bottom-0 left-0 right-0 bg-linear-to-t from-black/80 to-transparent pointer-events-auto"
          :class="isCompact ? 'px-2 pt-5 pb-1.5' : 'px-3 pt-8 pb-2'"
        >
          <div class="flex items-center" :class="isCompact ? 'gap-1' : 'gap-1.5'">
            <!-- Play/Pause -->
            <button
              class="text-white/90 hover:text-white hover:bg-white/10 rounded-md transition-colors cursor-pointer p-1.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
              :aria-label="isPlaying ? t('common.pause') : t('common.play')"
              @click="togglePlay"
            >
              <Pause v-if="isPlaying" :class="isCompact ? 'size-4' : 'size-4.5'" />
              <Play v-else :class="isCompact ? 'size-4' : 'size-4.5'" />
            </button>

            <!-- Volume -->
            <button
              class="text-white/90 hover:text-white hover:bg-white/10 rounded-md transition-colors cursor-pointer p-1.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
              :aria-label="isMuted ? t('common.unmute') : t('common.mute')"
              @click="toggleMute()"
            >
              <component :is="volumeIcon" :class="isCompact ? 'size-4' : 'size-4.5'" />
            </button>
            <Slider
              :model-value="isMuted ? [0] : volume"
              :max="100"
              :step="1"
              :class="isCompact ? 'w-12' : 'w-20'"
              :aria-label="t('common.volume')"
              @update:model-value="(val) => onVolumeChange(val)"
            />

            <!-- LIVE badge -->
            <button
              class="flex items-center rounded font-bold uppercase tracking-wider cursor-pointer ml-auto transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
              :class="[
                isBehindLive
                  ? 'text-zinc-300 bg-white/15 hover:bg-white/25'
                  : isPlaying
                    ? 'text-white bg-red-600/80 hover:bg-red-500'
                    : 'text-gray-400 bg-white/10 hover:bg-white/20',
                isCompact ? 'gap-0.5 px-1.5 py-0.5 text-[9px]' : 'gap-1 px-1.5 py-0.5 text-[10px]',
              ]"
              :title="isBehindLive ? t('nativePlayer.catchUpLive') : undefined"
              @click="snapToLive"
            >
              <span
                class="size-1.5 rounded-full"
                :class="isBehindLive ? 'bg-zinc-400' : isPlaying ? 'bg-white' : 'bg-gray-500'"
              />
              <span>{{ t("nativePlayer.live") }}</span>
            </button>

            <!-- Quality & Stats -->
            <div ref="qualityMenuRef" class="relative">
              <button
                class="text-white/90 hover:text-white hover:bg-white/10 rounded-md transition-colors cursor-pointer px-1.5 py-1 flex items-center gap-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
                :aria-label="t('common.settings')"
                @click="toggleQualityMenu"
              >
                <Settings class="size-4" />
                <span
                  class="text-gray-300 tabular-nums"
                  :class="isCompact ? 'text-[10px]' : 'text-xs'"
                  >{{ currentQualityLabel }}</span
                >
              </button>
              <Transition name="hud-fade">
                <div
                  v-if="qualityMenuOpen"
                  class="absolute bottom-full right-0 mb-2 bg-[#14161a]/95 backdrop-blur-md border border-white/10 rounded-lg py-1 min-w-40 whitespace-nowrap overflow-y-auto shadow-xl"
                  :class="isCompact ? 'max-h-36' : 'max-h-56'"
                >
                  <button
                    class="w-full text-left px-3 py-1.5 text-xs cursor-pointer transition-colors flex items-center justify-between gap-2"
                    :class="
                      currentLevelIndex === -1
                        ? 'text-white bg-white/10 font-medium'
                        : 'text-gray-300 hover:bg-white/5 hover:text-white'
                    "
                    @click="setQuality(-1)"
                  >
                    <span>{{ t("nativePlayer.quality.auto") }}</span>
                    <Check v-if="currentLevelIndex === -1" class="size-3.5 text-white shrink-0" />
                  </button>
                  <button
                    v-for="level in sortedLevels"
                    :key="level.index"
                    class="w-full text-left px-3 py-1.5 text-xs cursor-pointer transition-colors flex items-center justify-between gap-2"
                    :class="
                      currentLevelIndex === level.index
                        ? 'text-white bg-white/10 font-medium'
                        : 'text-gray-300 hover:bg-white/5 hover:text-white'
                    "
                    @click="setQuality(level.index)"
                  >
                    <span class="tabular-nums">{{ level.label }}</span>
                    <Check
                      v-if="currentLevelIndex === level.index"
                      class="size-3.5 text-white shrink-0"
                    />
                  </button>
                  <div class="border-t border-white/10 my-1" />
                  <button
                    class="w-full text-left px-3 py-1.5 text-xs cursor-pointer transition-colors flex items-center justify-between gap-2"
                    :class="
                      showStats
                        ? 'text-white bg-white/10 font-medium'
                        : 'text-gray-300 hover:bg-white/5 hover:text-white'
                    "
                    @click="toggleStats"
                  >
                    <span class="flex items-center gap-1.5">
                      <Activity class="size-3.5 shrink-0" />
                      {{ t("nativePlayer.stats.title") }}
                    </span>
                    <Check v-if="showStats" class="size-3.5 text-white shrink-0" />
                  </button>
                </div>
              </Transition>
            </div>

            <!-- Fullscreen -->
            <button
              class="text-white/90 hover:text-white hover:bg-white/10 rounded-md transition-colors cursor-pointer p-1.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
              :aria-label="isFullscreen ? t('common.exitFullscreen') : t('common.fullscreen')"
              @click="toggleFullscreen"
            >
              <Minimize v-if="isFullscreen" :class="isCompact ? 'size-4' : 'size-4.5'" />
              <Maximize v-else :class="isCompact ? 'size-4' : 'size-4.5'" />
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.hud-fade-enter-active,
.hud-fade-leave-active {
  transition: opacity 0.25s ease;
}
.hud-fade-enter-from,
.hud-fade-leave-to {
  opacity: 0;
}
</style>

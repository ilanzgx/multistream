import { createSharedComposable } from "@vueuse/core";
import { reactive, ref, onScopeDispose, h, markRaw } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "@/composables/useToast";
import { useI18n } from "vue-i18n";
import type { Stream } from "./useStreams";
import { usePreferences } from "./usePreferences";
import RemuxProgressToast from "@/components/ui/toast/RemuxProgressToast.vue";

export interface RecordingState {
  streamId: string;
  channel: string;
  platform: string;
  status: "idle" | "starting" | "recording" | "stopping" | "remuxing" | "error";
  startedAt?: number;
  elapsed: number;
  quality: string;
  error?: string;
}

export interface OrphanRecording {
  id: string;
  channel: string;
  filename: string;
  sizeBytes: number;
  isRecovering?: boolean;
}

export const remuxProgressMap = reactive(new Map<string, { bytes: number; totalBytes: number }>());

const recordings = reactive(new Map<string, RecordingState>());
const orphans = ref<OrphanRecording[]>([]);
let orphanScanVersion = 0;
let orphanScanRequest = 0;

const isDependenciesInstalled = ref(false);
const isDownloadingDependencies = ref(false);
const downloadDependenciesProgress = ref(0);
const downloadDependenciesStep = ref("");

let tickerHandle: ReturnType<typeof setInterval> | null = null;
let listenerGeneration = 0;
let activeUnlisteners: (() => void)[] = [];

function cleanupListeners() {
  listenerGeneration++;
  const fns = activeUnlisteners;
  activeUnlisteners = [];
  for (const unlisten of fns) {
    unlisten();
  }
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    cleanupListeners();
  });
}

function ensureTicker() {
  if (tickerHandle !== null) return;
  tickerHandle = setInterval(() => {
    for (const entry of recordings.values()) {
      if (entry.status === "recording" && entry.startedAt !== undefined) {
        entry.elapsed = Math.floor((Date.now() - entry.startedAt) / 1000);
      }
    }
  }, 1000);
}

function stopTickerIfIdle() {
  const anyRecording = [...recordings.values()].some((e) => e.status === "recording");
  if (!anyRecording && tickerHandle !== null) {
    clearInterval(tickerHandle);
    tickerHandle = null;
  }
}

export function __test_resetState() {
  cleanupListeners();
  recordings.clear();
  orphans.value = [];
  orphanScanRequest++;
  remuxProgressMap.clear();
  isDependenciesInstalled.value = false;
  isDownloadingDependencies.value = false;
  downloadDependenciesProgress.value = 0;
  downloadDependenciesStep.value = "";
  if (tickerHandle !== null) {
    clearInterval(tickerHandle);
    tickerHandle = null;
  }
}

const _useRecording = () => {
  const { t } = useI18n();

  cleanupListeners();
  const currentGeneration = listenerGeneration;

  function registerListener<T>(event: string, handler: (event: { payload: T }) => void) {
    void listen<T>(event, handler).then((unlisten) => {
      if (currentGeneration !== listenerGeneration) {
        unlisten();
        return;
      }
      activeUnlisteners.push(unlisten);
    });
  }

  registerListener<{ streamId: string; channel: string; platform: string }>(
    "recording:started",
    ({ payload }) => {
      const entry = recordings.get(payload.streamId);
      if (entry) {
        entry.status = "recording";
        entry.startedAt = Date.now();
        entry.elapsed = 0;
      } else {
        recordings.set(payload.streamId, {
          streamId: payload.streamId,
          channel: payload.channel,
          platform: payload.platform,
          status: "recording",
          startedAt: Date.now(),
          elapsed: 0,
          quality: "best",
        });
      }
      ensureTicker();
    }
  );

  registerListener<{ streamId: string }>("recording:stopping", ({ payload }) => {
    const entry = recordings.get(payload.streamId);
    if (entry) entry.status = "stopping";
  });

  registerListener<{ streamId: string }>("recording:remux-started", ({ payload }) => {
    let channelName = payload.streamId;
    const entry = recordings.get(payload.streamId);
    if (entry) {
      entry.status = "remuxing";
      channelName = entry.channel;
    } else {
      const orphan = orphans.value.find((o) => o.id === payload.streamId);
      if (orphan) {
        orphan.isRecovering = true;
        orphanScanVersion++;
        channelName = orphan.channel;
      }
    }

    remuxProgressMap.set(payload.streamId, { bytes: 0, totalBytes: 0 });

    toast.dismiss(`stop-${payload.streamId}`);

    toast.custom(
      h(markRaw(RemuxProgressToast), { streamId: payload.streamId, channel: channelName }),
      {
        id: `remux-${payload.streamId}`,
        duration: Infinity,
      }
    );
  });

  registerListener<{ streamId: string }>("recording:remux-finished", ({ payload }) => {
    let channelName = payload.streamId;
    const entry = recordings.get(payload.streamId);
    if (entry) {
      channelName = entry.channel;
    } else {
      const orphan = orphans.value.find((o) => o.id === payload.streamId);
      if (orphan) channelName = orphan.channel;
    }

    const progress = remuxProgressMap.get(payload.streamId);
    let sizeDesc = "";
    if (progress && progress.totalBytes > 0) {
      const mb = (progress.totalBytes / 1024 / 1024).toFixed(1);
      sizeDesc = `${mb} MB`;
    }

    recordings.delete(payload.streamId);
    remuxProgressMap.delete(payload.streamId);
    orphanScanVersion++;
    orphans.value = orphans.value.filter((o) => o.id !== payload.streamId);
    stopTickerIfIdle();

    const { recordingPath } = usePreferences();

    toast.dismiss(`remux-${payload.streamId}`);
    toast.success(t("settings.recording.saved"), {
      id: `saved-${payload.streamId}`,
      duration: 6000,
      description: sizeDesc ? `${channelName} — ${sizeDesc}` : channelName,
      action: {
        label: t("settings.recording.openFolder"),
        onClick: () => {
          invoke("open_recording_folder", {
            streamId: payload.streamId,
            outputDir: recordingPath.value || null,
          });
        },
      },
    });
  });

  registerListener<{ streamId: string; error: string }>("recording:remux-failed", ({ payload }) => {
    let channelName = payload.streamId;
    const entry = recordings.get(payload.streamId);
    if (entry) {
      channelName = entry.channel;
      recordings.delete(payload.streamId);
    } else {
      const orphan = orphans.value.find((o) => o.id === payload.streamId);
      orphanScanVersion++;
      if (orphan) {
        orphan.isRecovering = false;
        channelName = orphan.channel;
      }
    }

    remuxProgressMap.delete(payload.streamId);
    stopTickerIfIdle();
    toast.dismiss(`remux-${payload.streamId}`);
    toast.warning(t("settings.recording.remuxFailed"), {
      id: `remux-failed-${payload.streamId}`,
      duration: 8000,
      description: `${channelName} — ${payload.error || "Unknown error"}`,
      action: {
        label: t("settings.recording.openFolder"),
        onClick: () => {
          const { recordingPath } = usePreferences();
          invoke("open_recording_folder", {
            streamId: payload.streamId,
            outputDir: recordingPath.value || null,
          });
        },
      },
    });
  });

  registerListener<{ streamId: string; bytes: number; totalBytes: number }>(
    "recording:remux-progress",
    ({ payload }) => {
      remuxProgressMap.set(payload.streamId, {
        bytes: payload.bytes,
        totalBytes: payload.totalBytes,
      });
    }
  );

  registerListener<{ streamId: string; channel: string }>(
    "recording:stream-ended",
    ({ payload }) => {
      const entry = recordings.get(payload.streamId);
      if (entry) entry.status = "stopping";
      toast.info(t("settings.recording.streamEnded"));
    }
  );

  registerListener<{ streamId: string }>("recording:cancelled", ({ payload }) => {
    recordings.delete(payload.streamId);
    remuxProgressMap.delete(payload.streamId);
    stopTickerIfIdle();
    toast.dismiss(`stop-${payload.streamId}`);
    toast.info(t("settings.recording.cancelled"), {
      id: `cancelled-${payload.streamId}`,
    });
  });

  registerListener<{ streamId: string; error: string }>("recording:error", ({ payload }) => {
    const entry = recordings.get(payload.streamId);
    if (entry) {
      recordings.delete(payload.streamId);
    }
    stopTickerIfIdle();
    toast.dismiss(`stop-${payload.streamId}`);
    toast.error(t("settings.recording.streamError", { error: payload.error }));
  });

  registerListener<{ orphans: OrphanRecording[] }>("recording:orphans-found", ({ payload }) => {
    orphans.value = payload.orphans;
    toast.info(t("settings.recording.orphanFound", { count: payload.orphans.length }), {
      duration: Infinity,
    });
  });

  registerListener<{ step: string; progress: number }>(
    "recording-install-progress",
    ({ payload }) => {
      downloadDependenciesStep.value = payload.step;
      downloadDependenciesProgress.value = payload.progress;
    }
  );

  onScopeDispose(() => {
    if (currentGeneration === listenerGeneration) {
      cleanupListeners();
    }
  });

  async function startRecording(stream: Stream, quality: string = "best"): Promise<void> {
    if (stream.platform === "custom") {
      toast.error(t("settings.recording.customNotSupported"));
      return;
    }

    if (recordings.has(stream.id)) return;

    recordings.set(stream.id, {
      streamId: stream.id,
      channel: stream.channel,
      platform: stream.platform,
      status: "starting",
      elapsed: 0,
      quality,
    });
    const tKey = `settings.recording.quality${quality.charAt(0).toUpperCase() + quality.slice(1)}`;
    const qualityLabel = t(tKey) !== tKey ? t(tKey) : quality;
    const prefix = t("settings.recording.qualityPrefix");
    const prefixText = prefix !== "settings.recording.qualityPrefix" ? prefix : "Quality: ";
    toast.info(`${t("settings.recording.starting")} ${prefixText}${qualityLabel}`);
    try {
      const { recordingPath } = usePreferences();
      const outputDir = recordingPath.value || null;
      await invoke("start_recording", {
        streamId: stream.id,
        channel: stream.channel,
        platform: stream.platform,
        quality,
        outputDir,
      });
    } catch (e) {
      recordings.delete(stream.id);
      toast.error(String(e));
    }
  }

  async function stopRecording(streamId: string): Promise<void> {
    const entry = recordings.get(streamId);
    if (!entry || entry.status === "stopping" || entry.status === "remuxing") return;

    entry.status = "stopping";

    toast.info(t("settings.recording.stopping"), { id: `stop-${streamId}` });
    try {
      await invoke("stop_recording", { streamId });
    } catch (e) {
      toast.dismiss(`stop-${streamId}`);
      toast.error(String(e));
      if (recordings.has(streamId)) {
        const reverted = recordings.get(streamId);
        if (reverted) reverted.status = "recording";
      }
    }
  }

  function isRecording(streamId: string): boolean {
    const entry = recordings.get(streamId);
    return entry !== undefined && (entry.status === "recording" || entry.status === "starting");
  }

  function getState(streamId: string): RecordingState | undefined {
    return recordings.get(streamId);
  }

  async function openFolder(streamId: string): Promise<void> {
    const { recordingPath } = usePreferences();
    const outputDir = recordingPath.value || null;
    await invoke("open_recording_folder", { streamId, outputDir });
  }

  async function recoverOrphan(orphanId: string): Promise<void> {
    const orphan = orphans.value.find((entry) => entry.id === orphanId);
    if (orphan?.isRecovering) return;
    if (orphan) orphan.isRecovering = true;
    orphanScanVersion++;
    try {
      await invoke("recover_orphan_recording", { orphanId });
    } catch (e) {
      const current = orphans.value.find((entry) => entry.id === orphanId);
      if (current) current.isRecovering = false;
      orphanScanVersion++;
      toast.error(String(e));
    }
  }

  async function dismissOrphan(orphanId: string): Promise<void> {
    try {
      await invoke("dismiss_orphan_recording", { orphanId });
      orphanScanVersion++;
      orphans.value = orphans.value.filter((o) => o.id !== orphanId);
    } catch (e) {
      toast.error(String(e));
    }
  }

  async function checkDependencies(): Promise<boolean> {
    try {
      isDependenciesInstalled.value = await invoke<boolean>("recording_check_dependencies");
      if (isDependenciesInstalled.value) {
        const { recordingPath } = usePreferences();
        const request = ++orphanScanRequest;
        let version: number;
        let scanned: OrphanRecording[];
        do {
          version = orphanScanVersion;
          scanned = await invoke<OrphanRecording[]>("scan_orphans", {
            outputDir: recordingPath.value || null,
          });
          if (request !== orphanScanRequest) return isDependenciesInstalled.value;
        } while (version !== orphanScanVersion);
        orphans.value = scanned;
      }
      return isDependenciesInstalled.value;
    } catch (e) {
      console.error("Failed to check recording dependencies:", e);
      return false;
    }
  }

  async function installDependencies(): Promise<void> {
    if (isDownloadingDependencies.value) return;
    isDownloadingDependencies.value = true;
    downloadDependenciesProgress.value = 0;
    downloadDependenciesStep.value = "Starting download...";

    try {
      await invoke("recording_install_dependencies");
      isDependenciesInstalled.value = true;
      toast.success(t("settings.recording.installSuccess", "Dependencies installed successfully"));
    } catch (e) {
      toast.error(t("settings.recording.installError", { error: String(e) }));
    } finally {
      isDownloadingDependencies.value = false;
    }
  }

  async function uninstallDependencies(): Promise<void> {
    try {
      await invoke("recording_uninstall_dependencies");
      isDependenciesInstalled.value = false;
      orphanScanRequest++;
      orphans.value = [];
      toast.success(
        t("settings.recording.uninstallSuccess", "Dependencies uninstalled successfully")
      );
    } catch (e) {
      toast.error(t("settings.recording.uninstallError", { error: String(e) }));
    }
  }

  async function getEnvSize(): Promise<number> {
    try {
      return await invoke<number>("recording_get_env_size");
    } catch (e) {
      console.error("Failed to get env size:", e);
      return 0;
    }
  }

  return {
    recordings,
    orphans,
    isDependenciesInstalled,
    isDownloadingDependencies,
    downloadDependenciesProgress,
    downloadDependenciesStep,
    startRecording,
    stopRecording,
    isRecording,
    getState,
    openFolder,
    recoverOrphan,
    dismissOrphan,
    checkDependencies,
    installDependencies,
    uninstallDependencies,
    getEnvSize,
  };
};

export const useRecording = createSharedComposable(_useRecording);

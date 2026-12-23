import { knownFolders, rememberFolder } from "@/lib/gallery";
import { createSharedComposable, useStorage } from "@vueuse/core";
import { computed, reactive, ref, onScopeDispose, h, markRaw } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "@/composables/useToast";
import { useI18n } from "vue-i18n";
import type { Stream } from "./useStreams";
import { useRecordingRules } from "./useRecordingRules";
import { usePreferences } from "./usePreferences";
import RemuxProgressToast from "@/components/ui/toast/RemuxProgressToast.vue";

export interface RecordingState {
  streamId: string;
  channel: string;
  platform: string;
  status: "idle" | "starting" | "reconnecting" | "recording" | "stopping" | "remuxing" | "error";
  startedAt?: number;
  elapsed: number;
  bytes?: number;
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

export function remuxPercent(bytes: number, totalBytes: number) {
  // Output and input containers differ in size. Only publication confirms completion.
  return totalBytes > 0 ? Math.min(99, Math.floor((bytes * 100) / totalBytes)) : 0;
}

export const remuxProgressMap = reactive(new Map<string, { bytes: number; totalBytes: number }>());

interface SavedRecording {
  streamId: string;
  resultId: string;
  filename: string;
  sizeBytes: number;
  partial: boolean;
}
const recent = ref<SavedRecording[]>([]);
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

function isTiming(entry: RecordingState) {
  return (
    entry.status === "starting" || entry.status === "recording" || entry.status === "reconnecting"
  );
}

function ensureTicker() {
  if (tickerHandle !== null) return;
  tickerHandle = setInterval(() => {
    for (const entry of recordings.values()) {
      if (isTiming(entry) && entry.startedAt !== undefined) {
        entry.elapsed = Math.floor((Date.now() - entry.startedAt) / 1000);
      }
    }
  }, 1000);
}

function stopTickerIfIdle() {
  const anyRecording = [...recordings.values()].some(isTiming);
  if (!anyRecording && tickerHandle !== null) {
    clearInterval(tickerHandle);
    tickerHandle = null;
  }
}

export function __test_resetState() {
  cleanupListeners();
  recordings.clear();
  recent.value = [];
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
  const { rules, report, outcomes } = useRecordingRules();

  const activeCaptureCount = computed(
    () => [...recordings.values()].filter((entry) => isRecording(entry.streamId)).length
  );
  const recordingBusy = computed(
    () =>
      recordings.size > 0 ||
      remuxProgressMap.size > 0 ||
      orphans.value.some((item) => item.isRecovering)
  );
  const recordingError = (reason: string) => {
    if (reason?.startsWith("Insufficient disk space")) return t("settings.recording.diskFull");
    if (["captureEmpty", "captureFailed", "captureRead", "recordingBusy"].includes(reason)) {
      return t(`settings.recording.${reason}`);
    }
    return reason;
  };

  cleanupListeners();
  const managerTab = ref<"active" | "automaticRules" | "recent" | "incomplete" | null>(null);
  const currentGeneration = listenerGeneration;
  const subscriptions: Promise<void>[] = [];
  let revision = 0;

  function registerListener<T>(event: string, handler: (event: { payload: T }) => void) {
    const subscription = listen<T>(event, (message) => {
      if (currentGeneration !== listenerGeneration) return;
      if (event !== "recording:remux-progress" && event !== "recording:progress") revision++;
      handler(message);
    }).then((unlisten) => {
      if (currentGeneration !== listenerGeneration) {
        unlisten();
        return;
      }
      activeUnlisteners.push(unlisten);
    });
    subscriptions.push(subscription);
  }

  const restored = ref(false);
  async function restoreRecordings() {
    type Snapshot = Pick<
      RecordingState,
      "streamId" | "channel" | "platform" | "quality" | "elapsed"
    > & {
      status: "starting" | "reconnecting" | "recording" | "stopping" | "remuxing";
    };
    try {
      await Promise.all(subscriptions);
      while (currentGeneration === listenerGeneration) {
        const version = revision;
        const active = await invoke<Snapshot[]>("list_recordings");
        if (currentGeneration !== listenerGeneration) return;
        // A lifecycle event may have overtaken this IPC response.
        if (version !== revision) continue;
        for (const item of active) {
          const existing = recordings.get(item.streamId);
          if (existing?.status === "stopping" || existing?.status === "starting") continue;
          recordings.set(item.streamId, {
            ...item,
            startedAt: Date.now() - item.elapsed * 1000,
          });
          if (isTiming(item)) ensureTicker();
        }
        restored.value = true;
        return;
      }
    } catch (error) {
      console.error("Failed to restore recordings", error);
    }
  }

  registerListener<{ streamId: string; channel: string; platform: string }>(
    "recording:started",
    ({ payload }) => {
      const entry = recordings.get(payload.streamId);
      if (entry?.status === "stopping" || entry?.status === "remuxing") return;
      if (entry) {
        entry.status = "recording";
        entry.startedAt ??= Date.now();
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

  registerListener<{ streamId: string }>("recording:reconnecting", ({ payload }) => {
    const entry = recordings.get(payload.streamId);
    if (entry && isTiming(entry)) entry.status = "reconnecting";
  });

  registerListener<{ streamId: string }>("recording:separate", () => {
    toast.warning(t("settings.recording.separate"));
  });

  registerListener<{ streamId: string }>("recording:low-space", ({ payload }) => {
    toast.warning(t("settings.recording.lowSpace"), {
      description: recordings.get(payload.streamId)?.channel,
    });
  });

  registerListener<{ streamId: string }>("recording:disk-stop", ({ payload }) => {
    report(payload.streamId, "diskFull");
    toast.warning(t("settings.recording.diskStop"), {
      description: recordings.get(payload.streamId)?.channel,
    });
  });

  registerListener<{ streamId: string }>("recording:stopping", ({ payload }) => {
    const entry = recordings.get(payload.streamId);
    if (entry && entry.status !== "remuxing") {
      if (entry.status !== "stopping" && !outcomes.value[payload.streamId])
        report(payload.streamId, "durationReached");
      entry.status = "stopping";
    }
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

  registerListener<{ streamId: string; bytes: number }>("recording:progress", ({ payload }) => {
    const entry = recordings.get(payload.streamId);
    if (entry) entry.bytes = payload.bytes;
  });

  registerListener<SavedRecording>("recording:remux-finished", ({ payload }) => {
    recent.value = [
      payload,
      ...recent.value.filter((item) => item.resultId !== payload.resultId),
    ].slice(0, 50);
    let channelName = payload.streamId;
    const entry = recordings.get(payload.streamId);
    if (entry) {
      channelName = entry.channel;
    } else {
      const orphan = orphans.value.find((o) => o.id === payload.streamId);
      if (orphan) channelName = orphan.channel;
    }

    const size = new Intl.NumberFormat(undefined, {
      style: "unit",
      unit: "megabyte",
      maximumFractionDigits: 2,
    }).format(payload.sizeBytes / 1_000_000);
    recordings.delete(payload.streamId);
    remuxProgressMap.delete(payload.streamId);
    orphanScanVersion++;
    orphans.value = orphans.value.filter((o) => o.id !== payload.streamId);
    stopTickerIfIdle();

    toast.dismiss(`remux-${payload.streamId}`);
    const notify = payload.partial ? toast.warning : toast.success;
    notify(t(payload.partial ? "settings.recording.partial" : "settings.recording.saved"), {
      id: `saved-${payload.streamId}`,
      duration: 6000,
      description: payload.filename ? `${payload.filename} — ${size}` : channelName,
      action: {
        label: t("recordings.open"),
        onClick: () => {
          managerTab.value = "recent";
        },
      },
    });
  });

  registerListener<{ streamId: string; resultId: string; error: string }>(
    "recording:remux-failed",
    ({ payload }) => {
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
        description: `${channelName} — ${recordingError(payload.error)}`,
        action: {
          label: t("settings.recording.openFolder"),
          onClick: () => {
            void invoke("open_recording_folder", {
              streamId: payload.resultId,
              outputDir: null,
            }).catch((error) => toast.error(String(error)));
          },
        },
      });
    }
  );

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
      if (entry && entry.status !== "remuxing") entry.status = "stopping";
      toast.info(t("settings.recording.streamEnded"));
    }
  );

  registerListener<{ streamId: string }>("recording:cancelled", ({ payload }) => {
    recordings.delete(payload.streamId);
    remuxProgressMap.delete(payload.streamId);
    stopTickerIfIdle();
    toast.dismiss(`stop-${payload.streamId}`);
    toast.dismiss(`remux-${payload.streamId}`);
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
    report(payload.streamId, "captureFailed");
    toast.error(t("settings.recording.streamError", { error: recordingError(payload.error) }));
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
      downloadDependenciesStep.value = t(
        payload.step === "done"
          ? "settings.recording.installSuccess"
          : `settings.recording.${payload.step}`
      );
      downloadDependenciesProgress.value = payload.progress;
    }
  );

  onScopeDispose(() => {
    if (currentGeneration === listenerGeneration) {
      cleanupListeners();
    }
  });

  const closeChoice = useStorage("preferences.recordingClose", "ask");
  const optionsStream = ref<Stream | null>(null);
  const pendingClose = ref<{ names: string[]; resolve: (action: string) => void } | null>(null);

  function recordingFor(stream: Pick<Stream, "channel" | "platform">) {
    for (const item of recordings.values()) {
      if (item.platform !== stream.platform) continue;
      if (
        stream.platform === "youtube"
          ? item.channel === stream.channel
          : item.channel.toLowerCase() === stream.channel.toLowerCase()
      )
        return item;
    }
  }

  function beforeClose(streams: Stream[]): true | Promise<boolean> {
    const active = streams
      .map(recordingFor)
      .filter((row): row is RecordingState => !!row && isRecording(row.streamId));
    if (!active.length) return true;
    if (pendingClose.value) return Promise.resolve(false);
    const decision = ["stop", "background"].includes(closeChoice.value)
      ? Promise.resolve(closeChoice.value)
      : new Promise<string>((resolve) => {
          pendingClose.value = { names: active.map((row) => row.channel), resolve };
        });
    return decision.then(async (action) => {
      if (action === "stop") {
        await Promise.all(active.map((row) => stopRecording(row.streamId)));
        return !active.some((row) => isRecording(row.streamId));
      }
      return action === "background";
    });
  }

  function decideClose(action: "stop" | "background" | "cancel", remember = false) {
    if (!pendingClose.value) return;
    if (remember && action !== "cancel") closeChoice.value = action;
    pendingClose.value.resolve(action);
    pendingClose.value = null;
  }

  async function startRecording(
    stream: Stream,
    quality: string = "best",
    options?: { outputDir?: string; durationSeconds?: number }
  ): Promise<void> {
    if (stream.platform === "custom") {
      toast.error(t("settings.recording.customNotSupported"));
      return;
    }

    if (recordings.has(stream.id) || recordingFor(stream)) return;

    recordings.set(stream.id, {
      streamId: stream.id,
      channel: stream.channel,
      platform: stream.platform,
      status: "starting",
      startedAt: Date.now(),
      elapsed: 0,
      quality,
    });
    ensureTicker();
    const qualityKey = `settings.recording.quality${quality.charAt(0).toUpperCase() + quality.slice(1)}`;
    const label = t(qualityKey, quality);
    toast.info(
      `${t("settings.recording.starting")} ${t("settings.recording.qualityPrefix")}${label}`
    );
    try {
      const { recordingPath } = usePreferences();
      const outputDir = options?.outputDir || recordingPath.value || null;
      await invoke("start_recording", {
        streamId: stream.id,
        channel: stream.channel,
        platform: stream.platform,
        quality,
        outputDir,
        ...(options?.durationSeconds ? { durationSeconds: options.durationSeconds } : {}),
      });
      if (outputDir) rememberFolder(outputDir);
    } catch (e) {
      report(
        stream.id,
        String(e).startsWith("Insufficient disk space") ? "diskFull" : "captureFailed"
      );
      recordings.delete(stream.id);
      stopTickerIfIdle();
      toast.error(recordingError(String(e)));
    }
  }

  async function stopRecording(streamId: string): Promise<void> {
    const entry = recordings.get(streamId);
    if (!entry || entry.status === "stopping" || entry.status === "remuxing") return;

    const previousStatus = entry.status;
    report(streamId, "manualStop");
    entry.status = "stopping";

    toast.info(t("settings.recording.stopping"), { id: `stop-${streamId}` });
    try {
      await invoke("stop_recording", { streamId });
    } catch (e) {
      toast.dismiss(`stop-${streamId}`);
      toast.error(recordingError(String(e)));
      if (recordings.has(streamId)) {
        const reverted = recordings.get(streamId);
        if (reverted?.status === "stopping") {
          if (outcomes.value[streamId] === "manualStop") delete outcomes.value[streamId];
          reverted.status = previousStatus;
          if (isTiming(reverted)) ensureTicker();
        }
      }
    }
  }

  function isRecording(streamId: string): boolean {
    const entry = recordings.get(streamId);
    return entry !== undefined && isTiming(entry);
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
      toast.error(recordingError(String(e)));
    }
  }

  async function dismissOrphan(orphanId: string): Promise<void> {
    try {
      await invoke("dismiss_orphan_recording", { orphanId });
      orphanScanVersion++;
      orphans.value = orphans.value.filter((o) => o.id !== orphanId);
    } catch (e) {
      toast.error(recordingError(String(e)));
    }
  }

  async function checkDependencies(): Promise<boolean> {
    try {
      isDependenciesInstalled.value = await invoke<boolean>("recording_check_dependencies");
      if (isDependenciesInstalled.value) {
        const { recordingPath, recordingPaths } = usePreferences();
        const request = ++orphanScanRequest;
        let version: number;
        let scanned: OrphanRecording[];
        do {
          version = orphanScanVersion;
          scanned = await invoke<OrphanRecording[]>("scan_orphans", {
            outputDir: recordingPath.value || null,
            folders: [
              ...new Set(
                [
                  ...recordingPaths.value,
                  ...knownFolders(),
                  ...Object.values(rules.value).map((rule) => rule.folder),
                ].filter(Boolean)
              ),
            ],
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
    downloadDependenciesStep.value = t("settings.recording.download");

    try {
      await invoke("recording_install_dependencies");
      isDependenciesInstalled.value = true;
      toast.success(t("settings.recording.installSuccess", "Dependencies installed successfully"));
    } catch (e) {
      toast.error(t("settings.recording.installError", { error: recordingError(String(e)) }));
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
      toast.error(t("settings.recording.uninstallError", { error: recordingError(String(e)) }));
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
    recent,
    managerTab,
    recordingBusy,
    activeCaptureCount,
    restoreRecordings,
    restored,
    orphans,
    isDependenciesInstalled,
    isDownloadingDependencies,
    downloadDependenciesProgress,
    downloadDependenciesStep,
    closeChoice,
    optionsStream,
    pendingClose,
    recordingFor,
    beforeClose,
    decideClose,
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

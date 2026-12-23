import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as recordingRules from "../useRecordingRules";
import { useRecording, __test_resetState, remuxPercent, remuxProgressMap } from "../useRecording";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "@/composables/useToast";
import type { Stream } from "../useStreams";
import { nextTick, effectScope } from "vue";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("@/composables/useToast", () => {
  const toastMock = vi.fn();
  Object.assign(toastMock, {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    custom: vi.fn(),
    dismiss: vi.fn(),
  });
  return { toast: toastMock };
});

vi.mock("vue-i18n", () => ({
  useI18n: () => ({
    t: (key: string, _params?: any) => key,
  }),
}));

describe("useRecording", () => {
  beforeEach(() => {
    // Arrange
    localStorage.removeItem("gallery.recordingFolders");
    __test_resetState();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts remux empty and reserves completion for publication", () => {
    // Arrange
    const samples = [
      [0, 0],
      [10, 0],
      [100, 200],
      [201, 200],
    ] as const;
    // Act
    const values = samples.map(([bytes, total]) => remuxPercent(bytes, total));
    // Assert
    expect(values).toEqual([0, 0, 50, 99]);
  });

  const mockStream: Stream = {
    id: "stream1",
    channel: "testchannel",
    platform: "twitch",
  };

  const mockCustomStream: Stream = {
    id: "stream2",
    channel: "customchannel",
    platform: "custom",
  };

  it("reattaches a reopened player and preserves a timed capture on cancel or background", async () => {
    // Arrange
    const scope = effectScope();
    const rec = scope.run(() => useRecording())!;
    rec.closeChoice.value = "ask";
    const reopened = { ...mockStream, id: "new", channel: "TestChannel" };
    await rec.startRecording(mockStream, "360p", { durationSeconds: 600, outputDir: "Videos" });

    // Act
    await rec.startRecording(reopened);
    const cancelled = rec.beforeClose([reopened]);
    rec.decideClose("cancel", true);
    const kept = rec.beforeClose([reopened]);
    rec.decideClose("background");

    // Assert
    expect(await cancelled).toBe(false);
    expect(await kept).toBe(true);
    expect(rec.closeChoice.value).toBe("ask");
    expect(rec.recordingFor(reopened)?.streamId).toBe(mockStream.id);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      "start_recording",
      expect.objectContaining({ durationSeconds: 600, outputDir: "Videos" })
    );
    scope.stop();
  });

  it("stops only the selected YouTube video and remembers the decision", async () => {
    // Arrange
    const scope = effectScope();
    const rec = scope.run(() => useRecording())!;
    const video = { ...mockStream, platform: "youtube" as const };
    const other = { ...video, id: "other", channel: video.channel.toUpperCase() };
    await rec.startRecording(video);
    await rec.startRecording(other);

    // Act
    const result = rec.beforeClose([video]);
    rec.decideClose("stop", true);

    // Assert
    expect(await result).toBe(true);
    expect(rec.closeChoice.value).toBe("stop");
    expect(rec.isRecording(other.id)).toBe(true);
    expect(invoke).toHaveBeenCalledWith("stop_recording", { streamId: video.id });
    rec.closeChoice.value = "ask";
    scope.stop();
  });

  const snapshot = {
    streamId: mockStream.id,
    channel: mockStream.channel,
    platform: mockStream.platform,
    quality: "720p",
    status: "recording",
    elapsed: 123,
  };

  it("restores both timers across reloads without touching the capture processes", async () => {
    // Arrange
    vi.useFakeTimers();
    const scope = effectScope();
    const api = scope.run(() => useRecording())!;
    const active = [snapshot, { ...snapshot, streamId: "second", status: "starting", elapsed: 80 }];
    vi.mocked(invoke).mockResolvedValueOnce(active).mockResolvedValueOnce(active);

    try {
      // Act
      await api.restoreRecordings();
      await api.restoreRecordings();
      vi.advanceTimersByTime(2000);

      // Assert
      expect(api.recordings.size).toBe(2);
      expect(api.getState(mockStream.id)).toMatchObject({ elapsed: 125, quality: "720p" });
      expect(api.getState("second")?.elapsed).toBe(82);
      expect(vi.mocked(invoke).mock.calls).toEqual([["list_recordings"], ["list_recordings"]]);
    } finally {
      scope.stop();
      __test_resetState();
      vi.useRealTimers();
    }
  });

  it("does not restore a capture that finished while listing recordings", async () => {
    // Arrange
    const scope = effectScope();
    const api = scope.run(() => useRecording())!;
    const finished = vi
      .mocked(listen)
      .mock.calls.find(([name]) => name === "recording:remux-finished")![1];
    vi.mocked(invoke)
      .mockImplementationOnce(async () => {
        finished({
          event: "recording:remux-finished",
          id: 1,
          payload: { streamId: mockStream.id },
        });
        return [snapshot];
      })
      .mockResolvedValueOnce([]);

    // Act
    await api.restoreRecordings();

    // Assert
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(api.getState(mockStream.id)).toBeUndefined();
    scope.stop();
  });

  it("should prevent recording custom streams", async () => {
    // Arrange
    const scope = effectScope();
    const { startRecording, isRecording } = scope.run(() => useRecording())!;

    // Act
    await startRecording(mockCustomStream);

    // Assert
    expect(isRecording(mockCustomStream.id)).toBe(false);
    expect(toast.error).toHaveBeenCalledWith("settings.recording.customNotSupported");
    expect(invoke).not.toHaveBeenCalled();
    scope.stop();
  });

  it("should optimistic start recording and call invoke", async () => {
    // Arrange
    const scope = effectScope();
    const { startRecording, isRecording, getState } = scope.run(() => useRecording())!;

    // Act
    await startRecording(mockStream, "1080p");

    // Assert
    expect(isRecording(mockStream.id)).toBe(true);
    expect(getState(mockStream.id)?.status).toBe("starting");
    expect(getState(mockStream.id)?.quality).toBe("1080p");
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith(
      "settings.recording.starting settings.recording.qualityPrefixsettings.recording.quality1080p"
    );
    expect(invoke).toHaveBeenCalledWith("start_recording", {
      streamId: mockStream.id,
      channel: mockStream.channel,
      platform: mockStream.platform,
      quality: "1080p",
      outputDir: null,
    });
    scope.stop();
  });

  it("should revert state if invoke start_recording fails", async () => {
    // Arrange
    const scope = effectScope();
    const { startRecording, isRecording } = scope.run(() => useRecording())!;
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Failed to start"));

    // Act
    await startRecording(mockStream);
    await nextTick(); // Wait for promise rejection

    // Assert
    expect(isRecording(mockStream.id)).toBe(false);
    expect(toast.error).toHaveBeenCalledWith("Error: Failed to start");
    scope.stop();
  });

  it("should prevent double startRecording IPC calls", async () => {
    // Arrange
    const scope = effectScope();
    const { startRecording } = scope.run(() => useRecording())!;

    // Act
    await startRecording(mockStream);
    await startRecording(mockStream); // Second call

    // Assert
    const invokeCalls = vi.mocked(invoke).mock.calls.filter((c) => c[0] === "start_recording");
    expect(invokeCalls.length).toBe(1);
    scope.stop();
  });

  it("should prevent double stopRecording IPC calls", async () => {
    // Arrange
    const scope = effectScope();
    const { startRecording, stopRecording } = scope.run(() => useRecording())!;
    await startRecording(mockStream);

    // Act
    await stopRecording(mockStream.id);
    await stopRecording(mockStream.id); // Second call

    // Assert
    const invokeCalls = vi.mocked(invoke).mock.calls.filter((c) => c[0] === "stop_recording");
    expect(invokeCalls.length).toBe(1);
    scope.stop();
  });

  it("should call invoke when stopRecording is called", async () => {
    // Arrange
    const scope = effectScope();
    const { startRecording, stopRecording } = scope.run(() => useRecording())!;
    await startRecording(mockStream);

    // Act
    await scope.run(async () => {
      await stopRecording("stream1");
    });

    // Assert
    expect(toast.info).toHaveBeenCalledWith("settings.recording.stopping", {
      id: "stop-stream1",
    });
    expect(invoke).toHaveBeenCalledWith("stop_recording", { streamId: "stream1" });
    scope.stop();
  });

  it("should call invoke when openFolder is called", async () => {
    // Arrange
    const scope = effectScope();
    const { openFolder } = scope.run(() => useRecording())!;
    vi.mocked(invoke).mockResolvedValueOnce(null);

    // Act
    await scope.run(async () => {
      await openFolder("stream1");
    });

    // Assert
    expect(invoke).toHaveBeenCalledWith("open_recording_folder", {
      streamId: "stream1",
      outputDir: null,
    });
    scope.stop();
  });

  it("should recover orphan recording", async () => {
    // Arrange
    const scope = effectScope();
    const { recoverOrphan } = scope.run(() => useRecording())!;

    // Act
    await scope.run(async () => {
      await recoverOrphan("orphan1");
    });

    // Assert
    expect(invoke).toHaveBeenCalledWith("recover_orphan_recording", { orphanId: "orphan1" });
    scope.stop();
  });

  it("should dismiss orphan recording and update state", async () => {
    // Arrange
    const scope = effectScope();
    const { dismissOrphan, orphans } = scope.run(() => useRecording())!;
    orphans.value = [{ id: "orphan1", channel: "test", filename: "test.ts", sizeBytes: 100 }];

    // Act
    await dismissOrphan("orphan1");

    // Assert
    expect(invoke).toHaveBeenCalledWith("dismiss_orphan_recording", { orphanId: "orphan1" });
    expect(orphans.value).toHaveLength(0);
    scope.stop();
  });
  it("should check dependencies and update state", async () => {
    // Arrange
    const scope = effectScope();
    const state = scope.run(() => recordingRules.useRecordingRules())!;
    const shared = vi.spyOn(recordingRules, "useRecordingRules").mockReturnValue(state);
    const { checkDependencies, isDependenciesInstalled } = scope.run(() => useRecording())!;
    shared.mockRestore();
    localStorage.setItem("gallery.recordingFolders", JSON.stringify(["previous", "previous"]));
    const { rules } = state;
    rules.value.test = { enabled: true, folder: "rule", quality: "best", minutes: 0, limit: 1 };
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "recording_check_dependencies") return true;
      if (cmd === "scan_orphans") return [];
      return null;
    });

    // Act
    const result = await checkDependencies();

    // Assert
    expect(result).toBe(true);
    expect(isDependenciesInstalled.value).toBe(true);
    expect(invoke).toHaveBeenCalledWith("recording_check_dependencies");
    expect(invoke).toHaveBeenCalledWith("scan_orphans", {
      outputDir: null,
      folders: ["previous", "rule"],
    });
    delete rules.value.test;
    localStorage.removeItem("gallery.recordingFolders");
    scope.stop();
  });

  it("should handle installDependencies success", async () => {
    // Arrange
    const scope = effectScope();
    const { installDependencies, isDependenciesInstalled } = scope.run(() => useRecording())!;
    vi.mocked(invoke).mockResolvedValueOnce(undefined);

    // Act
    await installDependencies();

    // Assert
    expect(isDependenciesInstalled.value).toBe(true);
    expect(toast.success).toHaveBeenCalledWith("settings.recording.installSuccess");
    expect(invoke).toHaveBeenCalledWith("recording_install_dependencies");
    scope.stop();
  });

  it("should handle installDependencies error", async () => {
    // Arrange
    const scope = effectScope();
    const { installDependencies, isDependenciesInstalled } = scope.run(() => useRecording())!;
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Network error"));

    // Act
    await installDependencies();

    // Assert
    expect(isDependenciesInstalled.value).toBe(false);
    expect(toast.error).toHaveBeenCalledWith("settings.recording.installError");
    expect(invoke).toHaveBeenCalledWith("recording_install_dependencies");
    scope.stop();
  });

  it("should uninstall dependencies successfully", async () => {
    // Arrange
    const scope = effectScope();
    const { uninstallDependencies, isDependenciesInstalled, orphans } = scope.run(() =>
      useRecording()
    )!;
    isDependenciesInstalled.value = true;
    orphans.value = [{ id: "orphan1", channel: "test", filename: "test.ts", sizeBytes: 100 }];
    vi.mocked(invoke).mockResolvedValueOnce(undefined);

    // Act
    await uninstallDependencies();

    // Assert
    expect(isDependenciesInstalled.value).toBe(false);
    expect(orphans.value).toHaveLength(0);
    expect(toast.success).toHaveBeenCalledWith("settings.recording.uninstallSuccess");
    expect(invoke).toHaveBeenCalledWith("recording_uninstall_dependencies");
    scope.stop();
  });

  it("should get env size", async () => {
    // Arrange
    const scope = effectScope();
    const { getEnvSize } = scope.run(() => useRecording())!;
    vi.mocked(invoke).mockResolvedValueOnce(184000000);

    // Act
    const size = await getEnvSize();

    // Assert
    expect(size).toBe(184000000);
    expect(invoke).toHaveBeenCalledWith("recording_get_env_size");
    scope.stop();
  });

  describe("IPC Event Listeners", () => {
    function getListener(eventName: string): ((...args: any[]) => any) | undefined {
      const call = vi.mocked(listen).mock.calls.find((c) => c[0] === eventName);
      return call ? call[1] : undefined;
    }

    it("updates only the active capture and remembers completed outputs once", async () => {
      // Arrange
      const scope = effectScope();
      const api = scope.run(() => useRecording())!;
      await api.startRecording(mockStream);
      const payload = {
        streamId: mockStream.id,
        resultId: "output",
        filename: "capture.mp4",
        sizeBytes: 30,
        partial: false,
      };

      // Act
      getListener("recording:progress")?.({ payload: { streamId: mockStream.id, bytes: 42 } });
      const size = api.getState(mockStream.id)?.bytes;
      getListener("recording:remux-finished")?.({ payload });
      getListener("recording:remux-finished")?.({ payload });
      getListener("recording:progress")?.({ payload: { streamId: mockStream.id, bytes: 70 } });

      // Assert
      expect(size).toBe(42);
      expect(api.recordings.size).toBe(0);
      expect(api.recent.value).toEqual([payload]);
      scope.stop();
    });
    it("keeps the manager open when the last capture starts remuxing", async () => {
      // Arrange
      const scope = effectScope();
      const api = scope.run(() => useRecording())!;
      api.managerTab.value = "active";
      await api.startRecording(mockStream);
      const count = api.activeCaptureCount.value;

      // Act
      getListener("recording:remux-started")?.({ payload: { streamId: mockStream.id } });

      // Assert
      expect(count).toBe(1);
      expect(api.activeCaptureCount.value).toBe(0);
      expect(api.recordingBusy.value).toBe(true);
      expect(api.managerTab.value).toBe("active");
      scope.stop();
    });

    it("should handle recording:remux-started", async () => {
      // Arrange
      const scope = effectScope();
      scope.run(() => useRecording());
      const listener = getListener("recording:remux-started");
      expect(listener).toBeDefined();

      if (listener) {
        // Act
        listener({ payload: { streamId: "stream1" } });

        // Assert
        expect(toast.dismiss).toHaveBeenCalledWith("stop-stream1");
        expect(toast.custom).toHaveBeenCalled();
      }
      scope.stop();
    });

    it("should handle recording:remux-finished", async () => {
      // Arrange
      const scope = effectScope();
      const { orphans, managerTab } = scope.run(() => useRecording())!;
      orphans.value = [{ id: "stream1", channel: "test", filename: "test.ts", sizeBytes: 100 }];
      const listener = getListener("recording:remux-finished");
      expect(listener).toBeDefined();

      if (listener) {
        // Act
        listener({
          payload: {
            streamId: "stream1",
            resultId: "saved-file",
            filename: "test-recovered.mp4",
            sizeBytes: 4500000,
            partial: false,
          },
        });

        const beforeClick = managerTab.value;
        vi.mocked(toast.success).mock.calls.at(-1)?.[1]?.action?.onClick();

        // Assert
        expect(beforeClick).toBeNull();
        expect(managerTab.value).toBe("recent");
        expect(toast.dismiss).toHaveBeenCalledWith("remux-stream1");
        expect(toast.success).toHaveBeenCalledWith(
          "settings.recording.saved",
          expect.objectContaining({ id: "saved-stream1" })
        );
        expect(orphans.value).toHaveLength(0);
      }
      scope.stop();
    });

    it("shows the actual partial output and opens completed recordings", async () => {
      // Arrange
      const scope = effectScope();
      const api = scope.run(() => useRecording())!;
      await api.startRecording(mockStream);
      const busy = api.recordingBusy.value;

      // Act
      getListener("recording:remux-finished")?.({
        payload: {
          streamId: mockStream.id,
          resultId: "published",
          filename: "capture-recovered.mp4",
          sizeBytes: 12000000,
          partial: true,
        },
      });
      api.managerTab.value = "active";
      vi.mocked(toast.warning).mock.calls.at(-1)?.[1]?.action?.onClick();

      // Assert
      expect(busy).toBe(true);
      expect(api.recordingBusy.value).toBe(false);
      expect(toast.warning).toHaveBeenCalledWith(
        "settings.recording.partial",
        expect.objectContaining({ description: expect.stringMatching(/capture-recovered.mp4.*12/) })
      );
      expect(toast.success).not.toHaveBeenCalled();
      expect(api.managerTab.value).toBe("recent");
      expect(api.recent.value[0]?.resultId).toBe("published");
      expect(invoke).not.toHaveBeenCalledWith("open_recording_folder", expect.anything());
      scope.stop();
    });

    it.each([
      ["manualStop", "manual"],
      ["durationReached", "timed"],
      ["diskFull", "disk"],
      ["captureFailed", "failed"],
    ])("tracks %s only for a managed broadcast", async (reason, event) => {
      // Arrange
      const scope = effectScope();
      // VueUse does not share composables in the Node test environment.
      const state = scope.run(() => recordingRules.useRecordingRules())!;
      const shared = vi.spyOn(recordingRules, "useRecordingRules").mockReturnValue(state);
      const api = scope.run(() => useRecording())!;
      const { handled, outcomes } = state;
      const streamId = mockStream.id;
      handled.value = { favorite: { live: streamId } };
      outcomes.value = {};
      const message = { payload: { streamId, error: "captureEmpty" } };
      try {
        await api.startRecording(mockStream);
        // Act
        if (event === "manual") await api.stopRecording(streamId);
        if (event === "disk") getListener("recording:disk-stop")?.(message);
        if (event === "failed") getListener("recording:error")?.(message);
        else getListener("recording:stopping")?.(message);
        getListener("recording:disk-stop")?.({ payload: { streamId: "unmanaged" } });
        // Assert
        expect(outcomes.value).toEqual({ [streamId]: reason });
      } finally {
        shared.mockRestore();
        handled.value = {};
        outcomes.value = {};
        scope.stop();
      }
    });

    it("keeps a reconnecting capture stoppable and preserves its clock", async () => {
      // Arrange
      const scope = effectScope();
      const api = scope.run(() => useRecording())!;
      await api.startRecording(mockStream);
      const event = { payload: { ...snapshot, streamId: mockStream.id } };
      const initial = api.getState(mockStream.id)?.startedAt;

      // Act
      getListener("recording:reconnecting")?.(event);
      const waiting = api.getState(mockStream.id)?.status;
      const active = api.activeCaptureCount.value;
      getListener("recording:started")?.(event);
      const resumed = api.getState(mockStream.id)?.startedAt;
      getListener("recording:reconnecting")?.(event);
      await api.stopRecording(mockStream.id);
      getListener("recording:reconnecting")?.(event);

      // Assert
      expect(waiting).toBe("reconnecting");
      expect(active).toBe(1);
      expect(resumed).toBe(initial);
      expect(api.getState(mockStream.id)?.status).toBe("stopping");
      scope.stop();
    });

    it("allows cancellation while connecting without restarting the timer on late confirmation", async () => {
      // Arrange
      const scope = effectScope();
      const api = scope.run(() => useRecording())!;
      await api.startRecording(mockStream);
      const pending = api.activeCaptureCount.value;
      const initial = api.getState(mockStream.id)?.startedAt;

      // Act
      await api.stopRecording(mockStream.id);
      getListener("recording:started")?.({ payload: snapshot });

      // Assert
      expect(pending).toBe(1);
      expect(invoke).toHaveBeenCalledWith("stop_recording", { streamId: mockStream.id });
      expect(api.activeCaptureCount.value).toBe(0);
      expect(api.getState(mockStream.id)?.startedAt).toBe(initial);
      expect(api.getState(mockStream.id)?.status).toBe("stopping");
      scope.stop();
    });

    it("counts from the click through confirmation and ignores a late start", async () => {
      // Arrange
      vi.useFakeTimers();
      const scope = effectScope();
      const api = scope.run(() => useRecording())!;
      const event = { payload: snapshot };
      try {
        const click = Date.now();
        const request = api.startRecording(mockStream);
        const initial = api.getState(mockStream.id)?.startedAt;

        // Act
        vi.advanceTimersByTime(5000);
        const connecting = api.getState(mockStream.id)?.elapsed;
        await request;
        getListener("recording:started")?.(event);
        vi.advanceTimersByTime(1000);
        const confirmed = api.getState(mockStream.id)?.elapsed;
        await api.stopRecording(mockStream.id);
        getListener("recording:started")?.(event);
        vi.advanceTimersByTime(2000);

        // Assert
        expect(initial).toBe(click);
        expect(connecting).toBe(5);
        expect(confirmed).toBe(6);
        expect(api.getState(mockStream.id)).toMatchObject({
          startedAt: click,
          elapsed: 6,
          status: "stopping",
        });
      } finally {
        scope.stop();
        __test_resetState();
        vi.useRealTimers();
      }
    });

    it("keeps a recovering orphan visible after a rescan and permits retry on failure", async () => {
      // Arrange
      const scope = effectScope();
      const { orphans, recoverOrphan, checkDependencies } = scope.run(() => useRecording())!;
      const orphan = { id: "orphan1", channel: "test", filename: "test.ts", sizeBytes: 100 };
      orphans.value = [orphan];
      vi.mocked(invoke).mockImplementation(async (command) => {
        if (command === "recording_check_dependencies") return true;
        if (command === "scan_orphans") return [{ ...orphan, isRecovering: true }];
        return null;
      });

      // Act
      await recoverOrphan(orphan.id);
      await checkDependencies();
      const recoveringStatus = orphans.value[0]?.isRecovering;
      await recoverOrphan(orphan.id);
      getListener("recording:remux-failed")?.({ payload: { streamId: orphan.id, error: "remux" } });
      const failedStatus = orphans.value[0]?.isRecovering;
      await recoverOrphan(orphan.id);

      // Assert
      expect(recoveringStatus).toBe(true);
      expect(failedStatus).toBe(false);
      expect(orphans.value.map((entry) => entry.id)).toEqual([orphan.id]);
      expect(
        vi.mocked(invoke).mock.calls.filter(([command]) => command === "recover_orphan_recording")
      ).toHaveLength(2);
      scope.stop();
    });

    it("should handle recording:remux-failed", async () => {
      // Arrange
      const scope = effectScope();
      scope.run(() => useRecording());
      const listener = getListener("recording:remux-failed");
      expect(listener).toBeDefined();

      if (listener) {
        // Act
        listener({ payload: { streamId: "stream1", error: "OOM" } });

        // Assert
        expect(toast.dismiss).toHaveBeenCalledWith("remux-stream1");
        expect(toast.warning).toHaveBeenCalledWith(
          "settings.recording.remuxFailed",
          expect.any(Object)
        );
      }
      scope.stop();
    });

    it("should handle recording:remux-progress", async () => {
      // Arrange
      const scope = effectScope();
      scope.run(() => useRecording());
      const listener = getListener("recording:remux-progress");
      expect(listener).toBeDefined();

      if (listener) {
        // Act
        listener({ payload: { streamId: "stream1", bytes: 100, totalBytes: 200 } });

        // Assert
        expect(remuxProgressMap.get("stream1")).toEqual({ bytes: 100, totalBytes: 200 });
      }
      scope.stop();
    });

    it("should handle recording:stream-ended", async () => {
      // Arrange
      const scope = effectScope();
      scope.run(() => useRecording());
      const listener = getListener("recording:stream-ended");
      expect(listener).toBeDefined();

      if (listener) {
        // Act
        listener({ payload: { streamId: "stream1", channel: "test" } });

        // Assert
        expect(toast.info).toHaveBeenCalledWith("settings.recording.streamEnded");
      }
      scope.stop();
    });

    it("should handle recording:cancelled cleanly without showing an error", async () => {
      // Arrange
      const scope = effectScope();
      const { startRecording, isRecording } = scope.run(() => useRecording())!;
      await startRecording({ id: "stream1", channel: "test", platform: "twitch" });
      const listener = getListener("recording:cancelled");
      expect(listener).toBeDefined();

      // Act
      listener?.({ payload: { streamId: "stream1" } });

      // Assert
      expect(isRecording("stream1")).toBe(false);
      expect(toast.dismiss).toHaveBeenCalledWith("stop-stream1");
      expect(toast.dismiss).toHaveBeenCalledWith("remux-stream1");
      expect(toast.info).toHaveBeenCalledWith("settings.recording.cancelled", {
        id: "cancelled-stream1",
      });
      expect(toast.error).not.toHaveBeenCalled();
      scope.stop();
    });

    it("should dismiss the stopping toast when recording:error arrives", async () => {
      // Arrange
      const scope = effectScope();
      const { startRecording, isRecording } = scope.run(() => useRecording())!;
      await startRecording({ id: "stream1", channel: "test", platform: "twitch" });
      const listener = getListener("recording:error");
      expect(listener).toBeDefined();

      // Act
      listener?.({ payload: { streamId: "stream1", error: "Streamlink failed" } });

      // Assert
      expect(isRecording("stream1")).toBe(false);
      expect(toast.dismiss).toHaveBeenCalledWith("stop-stream1");
      expect(toast.error).toHaveBeenCalledWith("settings.recording.streamError");
      scope.stop();
    });

    it("unsubscribes deferred listen() resolutions from an obsolete generation exactly once", async () => {
      // Arrange
      const deferredResolvers: Array<(unlisten: () => void) => void> = [];
      vi.mocked(listen).mockImplementation(
        () =>
          new Promise<() => void>((resolve) => {
            deferredResolvers.push(resolve);
          })
      );

      const scope = effectScope();
      scope.run(() => useRecording());
      scope.stop();

      const obsoleteUnlisteners = deferredResolvers.map(() => vi.fn());

      // Act
      deferredResolvers.forEach((resolve, index) => resolve(obsoleteUnlisteners[index]!));
      await Promise.resolve();
      await nextTick();

      // Assert
      expect(obsoleteUnlisteners.length).toBeGreaterThan(0);
      for (const unlisten of obsoleteUnlisteners) {
        expect(unlisten).toHaveBeenCalledTimes(1);
      }
    });

    it("does not unsubscribe current listeners when a stale generation is superseded", async () => {
      // Arrange
      const firstUnlisteners: ReturnType<typeof vi.fn>[] = [];
      const secondUnlisteners: ReturnType<typeof vi.fn>[] = [];
      let callPhase = 1;

      vi.mocked(listen).mockImplementation(async () => {
        const unlisten = vi.fn();
        if (callPhase === 1) {
          firstUnlisteners.push(unlisten);
        } else {
          secondUnlisteners.push(unlisten);
        }
        return unlisten;
      });

      const firstScope = effectScope();
      firstScope.run(() => useRecording());
      await Promise.resolve();

      // Simulate HMR/reset superseding the active generation before the first scope disposes
      callPhase = 2;
      __test_resetState();
      const secondScope = effectScope();
      secondScope.run(() => useRecording());
      await Promise.resolve();

      // Act
      firstScope.stop();
      await nextTick();

      // Assert
      expect(firstUnlisteners.length).toBeGreaterThan(0);
      expect(secondUnlisteners.length).toBeGreaterThan(0);
      for (const unlisten of firstUnlisteners) {
        expect(unlisten).toHaveBeenCalledTimes(1);
      }
      for (const unlisten of secondUnlisteners) {
        expect(unlisten).not.toHaveBeenCalled();
      }
      secondScope.stop();
    });
  });
});

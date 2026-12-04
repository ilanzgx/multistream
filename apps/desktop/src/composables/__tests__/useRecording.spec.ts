import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useRecording, __test_resetState } from "../useRecording";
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
    __test_resetState();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
    expect(toast.info).toHaveBeenCalledWith("settings.recording.starting Quality: 1080p");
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
    const { checkDependencies, isDependenciesInstalled } = scope.run(() => useRecording())!;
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
    expect(invoke).toHaveBeenCalledWith("scan_orphans", { outputDir: null });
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
      const { orphans } = scope.run(() => useRecording())!;
      orphans.value = [{ id: "stream1", channel: "test", filename: "test.ts", sizeBytes: 100 }];
      const listener = getListener("recording:remux-finished");
      expect(listener).toBeDefined();

      if (listener) {
        // Act
        listener({ payload: { streamId: "stream1" } });

        // Assert
        expect(toast.dismiss).toHaveBeenCalledWith("remux-stream1");
        expect(toast.success).toHaveBeenCalledWith(
          "settings.recording.saved",
          expect.objectContaining({ id: "saved-stream1" })
        );
        expect(orphans.value).toHaveLength(0);
      }
      scope.stop();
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
        // State updates are internal, we just assert it doesn't crash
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

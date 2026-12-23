import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { effectScope } from "vue";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@/lib/http", () => ({ isTauri: vi.fn(() => false) }));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@/lib/http";
import { _useNetworkStatus, __setTestProbeOverride, probeConnectivity } from "../useNetworkStatus";

describe("useNetworkStatus composable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isTauri).mockReturnValue(false);
    vi.mocked(listen).mockResolvedValue(vi.fn());
    vi.useFakeTimers();
  });

  afterEach(() => {
    __setTestProbeOverride(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("should initialize with online status by default", () => {
    // Arrange & Act
    const { isOnline, wasOffline, reconnectCount } = _useNetworkStatus();

    // Assert
    expect(isOnline.value).toBe(true);
    expect(wasOffline.value).toBe(false);
    expect(reconnectCount.value).toBe(0);
  });

  it("should update state to offline immediately when offline is triggered", () => {
    // Arrange
    const { isOnline, wasOffline, __test_triggerOffline } = _useNetworkStatus();

    // Act
    __test_triggerOffline();

    // Assert
    expect(isOnline.value).toBe(false);
    expect(wasOffline.value).toBe(true);
  });

  it("should debounce reconnect and trigger registered callbacks upon returning online", () => {
    // Arrange
    const network = _useNetworkStatus();
    const reconnectCallback = vi.fn();
    network.onReconnect(reconnectCallback);

    // Act - go offline
    network.__test_triggerOffline();
    expect(network.isOnline.value).toBe(false);

    // Act - trigger online
    network.__test_triggerOnline();

    // Assert - during debounce, still not marked online and callback not yet executed
    expect(network.isOnline.value).toBe(false);
    expect(reconnectCallback).not.toHaveBeenCalled();

    // Act - advance timers past debounce (1200ms)
    vi.advanceTimersByTime(1200);

    // Assert
    expect(network.isOnline.value).toBe(true);
    expect(network.wasOffline.value).toBe(false);
    expect(network.reconnectCount.value).toBe(1);
    expect(reconnectCallback).toHaveBeenCalledTimes(1);
  });

  it("should cancel online debounce if offline event occurs before timer finishes", () => {
    // Arrange
    const network = _useNetworkStatus();
    const reconnectCallback = vi.fn();
    network.onReconnect(reconnectCallback);

    // Act
    network.__test_triggerOffline();
    network.__test_triggerOnline();
    vi.advanceTimersByTime(500); // 500ms elapsed
    network.__test_triggerOffline(); // Network flaps back offline
    vi.advanceTimersByTime(1000); // Exceeds original 1200ms

    // Assert
    expect(network.isOnline.value).toBe(false);
    expect(reconnectCallback).not.toHaveBeenCalled();
    expect(network.reconnectCount.value).toBe(0);
  });

  it("should allow unsubscribing from onReconnect callback", () => {
    // Arrange
    const network = _useNetworkStatus();
    const reconnectCallback = vi.fn();
    const unsubscribe = network.onReconnect(reconnectCallback);

    // Act
    unsubscribe();
    network.__test_triggerOffline();
    network.__test_triggerOnline();
    vi.advanceTimersByTime(1200);

    // Assert
    expect(network.isOnline.value).toBe(true);
    expect(reconnectCallback).not.toHaveBeenCalled();
  });

  it("should automatically unsubscribe onReconnect callback when caller effectScope is disposed", () => {
    // Arrange
    const network = _useNetworkStatus();
    const reconnectCallback = vi.fn();
    const scope = effectScope();

    scope.run(() => {
      network.onReconnect(reconnectCallback);
    });

    // Act - dispose caller scope (simulating component unmount / HMR reload)
    scope.stop();
    network.__test_triggerOffline();
    network.__test_triggerOnline();
    vi.advanceTimersByTime(1200);

    // Assert
    expect(network.isOnline.value).toBe(true);
    expect(reconnectCallback).not.toHaveBeenCalled();
  });

  it("should trigger offline state when checkConnectivity resolves to false", async () => {
    // Arrange
    const network = _useNetworkStatus();
    expect(network.isOnline.value).toBe(true);
    __setTestProbeOverride(async () => false);

    // Act
    const result = await network.checkConnectivity();

    // Assert
    expect(result).toBe(false);
    expect(network.isOnline.value).toBe(false);
    expect(network.wasOffline.value).toBe(true);
  });

  it("should trigger online transition when checkConnectivity resolves to true after offline", async () => {
    // Arrange
    const network = _useNetworkStatus();
    const reconnectCallback = vi.fn();
    network.onReconnect(reconnectCallback);
    network.__test_triggerOffline();
    expect(network.isOnline.value).toBe(false);
    expect(network.wasOffline.value).toBe(true);
    __setTestProbeOverride(async () => true);

    // Act
    const result = await network.checkConnectivity();
    vi.advanceTimersByTime(1200);

    // Assert
    expect(result).toBe(true);
    expect(network.isOnline.value).toBe(true);
    expect(network.wasOffline.value).toBe(false);
    expect(reconnectCallback).toHaveBeenCalledTimes(1);
  });

  it("should ignore stale online probe result if an offline event occurs while probing", async () => {
    // Arrange
    const network = _useNetworkStatus();
    const reconnectCallback = vi.fn();
    network.onReconnect(reconnectCallback);

    let resolveProbe!: (value: boolean) => void;
    __setTestProbeOverride(
      () =>
        new Promise<boolean>((resolve) => {
          resolveProbe = resolve;
        })
    );

    // Act - start probing while online, then go offline before probe resolves
    const probePromise = network.checkConnectivity();
    network.__test_triggerOffline();
    expect(network.isOnline.value).toBe(false);

    // Resolve stale probe with true
    resolveProbe(true);
    const result = await probePromise;
    vi.advanceTimersByTime(1500);

    // Assert - must remain offline and not trigger reconnect
    expect(result).toBe(false);
    expect(network.isOnline.value).toBe(false);
    expect(network.wasOffline.value).toBe(true);
    expect(reconnectCallback).not.toHaveBeenCalled();
  });

  it("should ignore stale offline probe result if an online transition occurs while probing", async () => {
    // Arrange
    const network = _useNetworkStatus();
    const reconnectCallback = vi.fn();
    network.onReconnect(reconnectCallback);
    network.__test_triggerOffline();

    let resolveProbe!: (value: boolean) => void;
    __setTestProbeOverride(
      () =>
        new Promise<boolean>((resolve) => {
          resolveProbe = resolve;
        })
    );

    // Act - start probing while offline, then transition online before probe resolves
    const probePromise = network.checkConnectivity();
    network.__test_triggerOnline();
    vi.advanceTimersByTime(1200);
    expect(network.isOnline.value).toBe(true);
    expect(reconnectCallback).toHaveBeenCalledTimes(1);

    // Resolve stale probe with false
    resolveProbe(false);
    const result = await probePromise;

    // Assert - must remain online and not revert to offline
    expect(result).toBe(true);
    expect(network.isOnline.value).toBe(true);
    expect(network.wasOffline.value).toBe(false);
  });

  it("should use Tauri IPC in probeConnectivity and return false when invoke fails", async () => {
    // Arrange
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("ipc offline"));

    // Act
    const ok = await probeConnectivity();
    const failed = await probeConnectivity();

    // Assert
    expect(invoke).toHaveBeenCalledWith("check_network_connectivity");
    expect(ok).toBe(true);
    expect(failed).toBe(false);
  });

  it("should react to Tauri network-status-changed events and unlisten on scope dispose", async () => {
    // Arrange
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.mocked(isTauri).mockReturnValue(true);
    let eventHandler: ((event: { payload: boolean }) => void) | undefined;
    const unlisten = vi.fn();
    vi.mocked(listen).mockImplementationOnce(async (_event, cb) => {
      eventHandler = cb as (event: { payload: boolean }) => void;
      return unlisten;
    });

    const scope = effectScope();
    const network = scope.run(() => _useNetworkStatus())!;
    await Promise.resolve();

    // Act - backend emits offline then online
    eventHandler!({ payload: false });
    expect(network.isOnline.value).toBe(false);

    eventHandler!({ payload: true });
    vi.advanceTimersByTime(1200);

    // Assert
    expect(network.isOnline.value).toBe(true);
    expect(network.reconnectCount.value).toBe(1);

    // Act - dispose scope
    scope.stop();

    // Assert
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("should isolate errors thrown by a reconnect callback so other callbacks still run", () => {
    // Arrange
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const network = _useNetworkStatus();
    const failingCallback = vi.fn(() => {
      throw new Error("boom");
    });
    const healthyCallback = vi.fn();
    network.onReconnect(failingCallback);
    network.onReconnect(healthyCallback);

    // Act
    network.__test_triggerOffline();
    network.__test_triggerOnline();
    vi.advanceTimersByTime(1200);

    // Assert
    expect(failingCallback).toHaveBeenCalledTimes(1);
    expect(healthyCallback).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
  });

  it("should skip duplicate concurrent checkConnectivity probes while one is in flight", async () => {
    // Arrange
    const network = _useNetworkStatus();
    let resolveProbe!: (value: boolean) => void;
    const probeSpy = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveProbe = resolve;
        })
    );
    __setTestProbeOverride(probeSpy);

    // Act
    const first = network.checkConnectivity();
    const second = await network.checkConnectivity();
    resolveProbe(true);
    const firstResult = await first;

    // Assert
    expect(probeSpy).toHaveBeenCalledTimes(1);
    expect(second).toBe(true);
    expect(firstResult).toBe(true);
  });
});

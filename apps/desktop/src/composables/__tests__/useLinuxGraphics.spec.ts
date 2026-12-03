import { describe, it, expect, beforeEach, vi } from "vitest";
import { effectScope } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { useLinuxGraphics, type LinuxGraphicsStatus } from "../useLinuxGraphics";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: vi.fn(),
}));

vi.mock("vue-i18n", () => ({
  useI18n: () => ({
    t: (key: string) => key,
  }),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("../useToast", () => ({
  toast: toastMocks,
}));

const isTauriMock = vi.hoisted(() => vi.fn(() => true));

vi.mock("../useUpdater", () => ({
  isTauri: isTauriMock,
}));

function makeStatus(overrides: Partial<LinuxGraphicsStatus> = {}): LinuxGraphicsStatus {
  return {
    supported: true,
    hardwareAcceleration: false,
    activeForSession: false,
    needsConfirmation: false,
    wasAutoReverted: false,
    overriddenByEnv: false,
    restartRequired: false,
    ...overrides,
  };
}

describe("useLinuxGraphics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isTauriMock.mockReturnValue(true);

    const scope = effectScope();
    scope.run(() => {
      useLinuxGraphics().resetState();
    });
    scope.stop();
  });

  it("should stay unsupported outside Tauri without calling invoke", async () => {
    // Arrange
    isTauriMock.mockReturnValue(false);
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;

    // Act
    await sut.initLinuxGraphics();

    // Assert
    expect(invoke).not.toHaveBeenCalled();
    expect(sut.isSupported.value).toBe(false);
    expect(sut.isLoaded.value).toBe(true);
    scope.stop();
  });

  it("should fallback to default unsupported status when invoke resolves to undefined", async () => {
    // Arrange
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;

    // Act
    await sut.initLinuxGraphics();

    // Assert
    expect(sut.isSupported.value).toBe(false);
    expect(sut.hardwareAcceleration.value).toBe(false);
    expect(sut.needsConfirmation.value).toBe(false);
    expect(sut.wasAutoReverted.value).toBe(false);
    expect(sut.isLoaded.value).toBe(true);
    scope.stop();
  });

  it("should load Linux graphics status from backend", async () => {
    // Arrange
    const expected = makeStatus({
      hardwareAcceleration: true,
      activeForSession: true,
      needsConfirmation: true,
    });
    vi.mocked(invoke).mockResolvedValueOnce(expected);
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;

    // Act
    await sut.initLinuxGraphics();

    // Assert
    expect(invoke).toHaveBeenCalledWith("linux_get_graphics_status");
    expect(sut.isSupported.value).toBe(true);
    expect(sut.hardwareAcceleration.value).toBe(true);
    expect(sut.needsConfirmation.value).toBe(true);
    scope.stop();
  });

  it("should update hardware acceleration and mark restart required", async () => {
    // Arrange
    vi.mocked(invoke)
      .mockResolvedValueOnce(makeStatus())
      .mockResolvedValueOnce(
        makeStatus({
          hardwareAcceleration: true,
          activeForSession: false,
          restartRequired: true,
        })
      );
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;
    await sut.initLinuxGraphics();

    // Act
    const ok = await sut.setHardwareAcceleration(true);

    // Assert
    expect(ok).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("linux_set_hardware_acceleration", {
      enabled: true,
      autoReverted: false,
    });
    expect(sut.hardwareAcceleration.value).toBe(true);
    expect(sut.restartRequired.value).toBe(true);
    scope.stop();
  });

  it("should confirm trial boot and display success toast", async () => {
    // Arrange
    vi.mocked(invoke)
      .mockResolvedValueOnce(
        makeStatus({
          hardwareAcceleration: true,
          activeForSession: true,
          needsConfirmation: true,
        })
      )
      .mockResolvedValueOnce(
        makeStatus({
          hardwareAcceleration: true,
          activeForSession: true,
          needsConfirmation: false,
        })
      );
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;
    await sut.initLinuxGraphics();

    // Act
    const ok = await sut.confirmHardwareAcceleration();

    // Assert
    expect(ok).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("linux_confirm_hardware_acceleration");
    expect(sut.needsConfirmation.value).toBe(false);
    expect(toastMocks.success).toHaveBeenCalledWith(
      "settings.hardwareAcceleration.confirmedToast",
      { duration: 3000 }
    );
    scope.stop();
  });

  it("should revert setting and invoke linux_restart_app", async () => {
    // Arrange
    vi.mocked(invoke)
      .mockResolvedValueOnce(
        makeStatus({
          hardwareAcceleration: true,
          activeForSession: true,
          needsConfirmation: true,
        })
      )
      .mockResolvedValueOnce(makeStatus({ wasAutoReverted: true }))
      .mockResolvedValueOnce(undefined);
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;
    await sut.initLinuxGraphics();

    // Act
    await sut.revertAndRestart(true);

    // Assert
    expect(invoke).toHaveBeenNthCalledWith(2, "linux_set_hardware_acceleration", {
      enabled: false,
      autoReverted: true,
    });
    expect(invoke).toHaveBeenNthCalledWith(3, "linux_restart_app");
    scope.stop();
  });

  it("should fallback to relaunch and manual notice if restart fails", async () => {
    // Arrange
    vi.mocked(invoke)
      .mockResolvedValueOnce(makeStatus())
      .mockRejectedValueOnce(new Error("restart failed"));
    vi.mocked(relaunch).mockRejectedValueOnce(new Error("relaunch failed"));
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;
    await sut.initLinuxGraphics();

    // Act
    await sut.restartApp();

    // Assert
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith(
      "settings.hardwareAcceleration.manualRestartNotice",
      { duration: 6000 }
    );
    expect(sut.isRestarting.value).toBe(false);
    scope.stop();
  });

  it("should return false from revertAndRestart and skip restart when saving fails", async () => {
    // Arrange
    vi.mocked(invoke)
      .mockResolvedValueOnce(
        makeStatus({
          hardwareAcceleration: true,
          activeForSession: true,
          needsConfirmation: true,
        })
      )
      .mockRejectedValueOnce(new Error("disk full"));
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;
    await sut.initLinuxGraphics();

    // Act
    const ok = await sut.revertAndRestart(true);

    // Assert
    expect(ok).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(relaunch).not.toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith("settings.hardwareAcceleration.saveError");
    scope.stop();
  });

  it("should expose activeForSession when overridden by environment variable", async () => {
    // Arrange
    vi.mocked(invoke).mockResolvedValueOnce(
      makeStatus({
        hardwareAcceleration: false,
        activeForSession: true,
        overriddenByEnv: true,
      })
    );
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;

    // Act
    await sut.initLinuxGraphics();

    // Assert
    expect(sut.overriddenByEnv.value).toBe(true);
    expect(sut.hardwareAcceleration.value).toBe(false);
    expect(sut.activeForSession.value).toBe(true);
    scope.stop();
  });

  it("should acknowledge auto-revert once and clear flag", async () => {
    // Arrange
    vi.mocked(invoke)
      .mockResolvedValueOnce(makeStatus({ wasAutoReverted: true }))
      .mockResolvedValueOnce(undefined);
    const scope = effectScope();
    const sut = scope.run(() => useLinuxGraphics())!;
    await sut.initLinuxGraphics();

    // Act
    await sut.acknowledgeRevert();

    // Assert
    expect(sut.wasAutoReverted.value).toBe(false);
    expect(invoke).toHaveBeenLastCalledWith("linux_acknowledge_graphics_revert");
    scope.stop();
  });
});

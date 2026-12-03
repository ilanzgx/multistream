import { computed, ref } from "vue";
import { createSharedComposable } from "@vueuse/core";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { isTauri } from "./useUpdater";
import { toast } from "./useToast";
import { useI18n } from "vue-i18n";

export interface LinuxGraphicsStatus {
  supported: boolean;
  hardwareAcceleration: boolean;
  activeForSession: boolean;
  needsConfirmation: boolean;
  wasAutoReverted: boolean;
  overriddenByEnv: boolean;
  restartRequired: boolean;
}

const DEFAULT_STATUS: LinuxGraphicsStatus = {
  supported: false,
  hardwareAcceleration: false,
  activeForSession: false,
  needsConfirmation: false,
  wasAutoReverted: false,
  overriddenByEnv: false,
  restartRequired: false,
};

function normalizeStatus(raw: unknown): LinuxGraphicsStatus {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_STATUS };
  }
  return { ...DEFAULT_STATUS, ...(raw as Partial<LinuxGraphicsStatus>) };
}

const _useLinuxGraphics = () => {
  const { t } = useI18n();

  const status = ref<LinuxGraphicsStatus>({ ...DEFAULT_STATUS });
  const isLoaded = ref(false);
  const isUpdating = ref(false);
  const isRestarting = ref(false);

  const isSupported = computed(() => status.value.supported);
  const hardwareAcceleration = computed(() => status.value.hardwareAcceleration);
  const activeForSession = computed(() => status.value.activeForSession);
  const needsConfirmation = computed(() => status.value.needsConfirmation);
  const wasAutoReverted = computed(() => status.value.wasAutoReverted);
  const overriddenByEnv = computed(() => status.value.overriddenByEnv);
  const restartRequired = computed(() => status.value.restartRequired);

  const initLinuxGraphics = async () => {
    if (!isTauri()) {
      status.value = { ...DEFAULT_STATUS };
      isLoaded.value = true;
      return;
    }

    try {
      const fetched = await invoke<LinuxGraphicsStatus | undefined>("linux_get_graphics_status");
      status.value = normalizeStatus(fetched);
    } catch (err) {
      console.warn("Failed to load Linux graphics status:", err);
      status.value = { ...DEFAULT_STATUS };
    } finally {
      isLoaded.value = true;
    }
  };

  const setHardwareAcceleration = async (enabled: boolean, autoReverted = false) => {
    if (!isTauri() || !status.value.supported) return false;

    isUpdating.value = true;
    try {
      const updated = await invoke<LinuxGraphicsStatus | undefined>(
        "linux_set_hardware_acceleration",
        {
          enabled,
          autoReverted,
        }
      );
      status.value = normalizeStatus(updated);
      return true;
    } catch (err) {
      console.error("Failed to update Linux hardware acceleration setting:", err);
      toast.error(t("settings.hardwareAcceleration.saveError"));
      return false;
    } finally {
      isUpdating.value = false;
    }
  };

  const confirmHardwareAcceleration = async () => {
    if (!isTauri() || !status.value.supported) return false;

    isUpdating.value = true;
    try {
      const updated = await invoke<LinuxGraphicsStatus | undefined>(
        "linux_confirm_hardware_acceleration"
      );
      status.value = normalizeStatus(updated);
      toast.success(t("settings.hardwareAcceleration.confirmedToast"), {
        duration: 3000,
      });
      return true;
    } catch (err) {
      console.error("Failed to confirm Linux hardware acceleration:", err);
      toast.error(t("settings.hardwareAcceleration.saveError"));
      return false;
    } finally {
      isUpdating.value = false;
    }
  };

  const acknowledgeRevert = async () => {
    if (!isTauri() || !status.value.wasAutoReverted) return;

    status.value = { ...status.value, wasAutoReverted: false };
    try {
      await invoke("linux_acknowledge_graphics_revert");
    } catch (err) {
      console.warn("Failed to acknowledge Linux graphics revert:", err);
    }
  };

  const restartApp = async () => {
    if (!isTauri() || isRestarting.value) return;

    isRestarting.value = true;
    try {
      await invoke("linux_restart_app");
    } catch {
      try {
        await relaunch();
      } catch (err) {
        console.error("Failed to restart application:", err);
        toast.info(t("settings.hardwareAcceleration.manualRestartNotice"), {
          duration: 6000,
        });
        isRestarting.value = false;
      }
    }
  };

  const revertAndRestart = async (autoReverted = false): Promise<boolean> => {
    const saved = await setHardwareAcceleration(false, autoReverted);
    if (!saved) return false;
    await restartApp();
    return true;
  };

  const resetState = () => {
    status.value = { ...DEFAULT_STATUS };
    isLoaded.value = false;
    isUpdating.value = false;
    isRestarting.value = false;
  };

  return {
    status,
    isLoaded,
    isUpdating,
    isRestarting,
    isSupported,
    hardwareAcceleration,
    activeForSession,
    needsConfirmation,
    wasAutoReverted,
    overriddenByEnv,
    restartRequired,
    initLinuxGraphics,
    setHardwareAcceleration,
    confirmHardwareAcceleration,
    acknowledgeRevert,
    restartApp,
    revertAndRestart,
    resetState,
  };
};

export const useLinuxGraphics = createSharedComposable(_useLinuxGraphics);

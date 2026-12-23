import { createSharedComposable, useStorage } from "@vueuse/core";
import { forgetFolder } from "@/lib/gallery";

export function normalizeFolderKey(path: string): string {
  return path
    .trim()
    .replace(/[\\/]+$/, "")
    .toLowerCase();
}

export function isSameFolderPath(a: string, b: string): boolean {
  return normalizeFolderKey(a) === normalizeFolderKey(b);
}

export interface Preferences {
  selectedChat: string;
  sidebarOpen: boolean;
  followedSidebarOpen: boolean;
  notificationsEnabled: boolean;
  onboardingCompleted: boolean;
  pendingChangelogVersion: string;

  recordingQuality: string;
  recordingPath: string;
  recordingPaths: string[];
  nativePlayerEnabled: boolean;
  kickNativePlayerEnabled: boolean;
  adblockEnabled: boolean;
  immersiveModeEnabled: boolean;
  alwaysShowTabBar: boolean;
  backgroundTabAudioEnabled: boolean;
}

const defaultPreferences: Preferences = {
  selectedChat: "",
  sidebarOpen: true,
  followedSidebarOpen: false,
  notificationsEnabled: true,
  onboardingCompleted: false,
  pendingChangelogVersion: "",

  recordingQuality: "best",
  recordingPath: "",
  recordingPaths: [],
  nativePlayerEnabled: false,
  kickNativePlayerEnabled: false,
  adblockEnabled: true,
  immersiveModeEnabled: false,
  alwaysShowTabBar: false,
  backgroundTabAudioEnabled: false,
};

const _usePreferences = () => {
  /**
   * @brief Selected chat
   */
  const selectedChat = useStorage<string>(
    "preferences.selectedChat",
    defaultPreferences.selectedChat
  );

  /**
   * @brief Sidebar open state
   */
  const sidebarOpen = useStorage<boolean>(
    "preferences.sidebarOpen",
    defaultPreferences.sidebarOpen
  );

  /**
   * @brief Followed channels sidebar open state
   */
  const followedSidebarOpen = useStorage<boolean>(
    "preferences.followedSidebarOpen",
    defaultPreferences.followedSidebarOpen
  );

  /**
   * @brief Notifications enabled
   */
  const notificationsEnabled = useStorage<boolean>(
    "preferences.notificationsEnabled",
    defaultPreferences.notificationsEnabled
  );

  /**
   * @brief Onboarding completed state
   */
  const onboardingCompleted = useStorage<boolean>(
    "preferences.onboardingCompleted",
    defaultPreferences.onboardingCompleted
  );

  const pendingChangelogVersion = useStorage<string>(
    "preferences.pendingChangelogVersion",
    defaultPreferences.pendingChangelogVersion
  );

  const recordingQuality = useStorage<string>(
    "preferences.recordingQuality",
    defaultPreferences.recordingQuality
  );

  const recordingPath = useStorage<string>(
    "preferences.recordingPath",
    defaultPreferences.recordingPath
  );

  const recordingPaths = useStorage<string[]>(
    "preferences.recordingPaths",
    defaultPreferences.recordingPaths
  );

  if (
    recordingPath.value &&
    !recordingPaths.value.some((p) => isSameFolderPath(p, recordingPath.value))
  ) {
    recordingPaths.value = [...recordingPaths.value, recordingPath.value];
  }

  const addRecordingPath = (path: string, makePrimary = false) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    const existing = recordingPaths.value.find((p) => isSameFolderPath(p, trimmed));
    if (!existing) {
      recordingPaths.value = [...recordingPaths.value, trimmed];
    }
    if (makePrimary) {
      recordingPath.value = existing ?? trimmed;
    }
  };

  const removeRecordingPath = (path: string) => {
    recordingPaths.value = recordingPaths.value.filter((p) => !isSameFolderPath(p, path));
    forgetFolder(path);
    if (isSameFolderPath(recordingPath.value, path)) {
      recordingPath.value = recordingPaths.value[0] ?? "";
    }
  };

  const nativePlayerEnabled = useStorage<boolean>(
    "preferences.nativePlayerEnabled",
    defaultPreferences.nativePlayerEnabled
  );

  const kickNativePlayerEnabled = useStorage<boolean>(
    "preferences.kickNativePlayerEnabled",
    defaultPreferences.kickNativePlayerEnabled
  );

  const adblockEnabled = useStorage<boolean>(
    "preferences.adblockEnabled",
    defaultPreferences.adblockEnabled
  );

  const immersiveModeEnabled = useStorage<boolean>(
    "preferences.immersiveModeEnabled",
    defaultPreferences.immersiveModeEnabled
  );

  const alwaysShowTabBar = useStorage<boolean>(
    "preferences.alwaysShowTabBar",
    defaultPreferences.alwaysShowTabBar
  );

  const backgroundTabAudioEnabled = useStorage<boolean>(
    "preferences.backgroundTabAudioEnabled",
    defaultPreferences.backgroundTabAudioEnabled
  );

  /**
   * @brief Set the selected chat
   *
   * @param chatId The chat ID
   * @return void
   */
  const setSelectedChat = (chatId: string) => {
    selectedChat.value = chatId;
  };

  const setRecordingQuality = (quality: string) => {
    recordingQuality.value = quality;
  };

  const setRecordingPath = (path: string) => {
    recordingPath.value = path;
  };

  const setAdblockEnabled = (enabled: boolean) => {
    adblockEnabled.value = enabled;
  };

  const setImmersiveModeEnabled = (enabled: boolean) => {
    immersiveModeEnabled.value = enabled;
  };

  const toggleImmersiveMode = () => {
    immersiveModeEnabled.value = !immersiveModeEnabled.value;
  };

  const setAlwaysShowTabBar = (enabled: boolean) => {
    alwaysShowTabBar.value = enabled;
  };

  const setBackgroundTabAudioEnabled = (enabled: boolean) => {
    backgroundTabAudioEnabled.value = enabled;
  };

  /**
   * @brief Toggle the sidebar
   *
   * @return void
   */
  const toggleSidebar = () => {
    sidebarOpen.value = !sidebarOpen.value;
  };

  /**
   * @brief Set the sidebar open state
   *
   * @param open The open state
   * @return void
   */
  const setSidebarOpen = (open: boolean) => {
    sidebarOpen.value = open;
  };

  /**
   * @brief Toggle the followed channels sidebar
   *
   * @return void
   */
  const toggleFollowedSidebar = () => {
    followedSidebarOpen.value = !followedSidebarOpen.value;
  };

  /**
   * @brief Set the followed channels sidebar open state
   *
   * @param open The open state
   * @return void
   */
  const setFollowedSidebarOpen = (open: boolean) => {
    followedSidebarOpen.value = open;
  };

  /**
   * @brief Set the onboarding completed state
   *
   * @param completed The completed state
   * @return void
   */
  const setOnboardingCompleted = (completed: boolean) => {
    onboardingCompleted.value = completed;
  };

  const setPendingChangelogVersion = (version: string) => {
    pendingChangelogVersion.value = version;
  };

  /**
   * @brief Reset the preferences to default
   *
   * @return void
   */
  const resetPreferences = () => {
    selectedChat.value = defaultPreferences.selectedChat;
    sidebarOpen.value = defaultPreferences.sidebarOpen;
    followedSidebarOpen.value = defaultPreferences.followedSidebarOpen;
    notificationsEnabled.value = defaultPreferences.notificationsEnabled;
    onboardingCompleted.value = defaultPreferences.onboardingCompleted;
    pendingChangelogVersion.value = defaultPreferences.pendingChangelogVersion;

    recordingQuality.value = defaultPreferences.recordingQuality;
    recordingPath.value = defaultPreferences.recordingPath;
    recordingPaths.value = [...defaultPreferences.recordingPaths];
    nativePlayerEnabled.value = defaultPreferences.nativePlayerEnabled;
    kickNativePlayerEnabled.value = defaultPreferences.kickNativePlayerEnabled;
    adblockEnabled.value = defaultPreferences.adblockEnabled;
    immersiveModeEnabled.value = defaultPreferences.immersiveModeEnabled;
    alwaysShowTabBar.value = defaultPreferences.alwaysShowTabBar;
    backgroundTabAudioEnabled.value = defaultPreferences.backgroundTabAudioEnabled;
  };

  return {
    // state
    selectedChat,
    sidebarOpen,
    followedSidebarOpen,
    notificationsEnabled,
    onboardingCompleted,
    pendingChangelogVersion,

    recordingQuality,
    recordingPath,
    recordingPaths,
    nativePlayerEnabled,
    kickNativePlayerEnabled,
    adblockEnabled,
    immersiveModeEnabled,
    alwaysShowTabBar,
    backgroundTabAudioEnabled,

    // actions
    setSelectedChat,
    toggleSidebar,
    setSidebarOpen,
    toggleFollowedSidebar,
    setFollowedSidebarOpen,
    setOnboardingCompleted,
    setPendingChangelogVersion,
    setRecordingQuality,
    setRecordingPath,
    addRecordingPath,
    removeRecordingPath,
    setAdblockEnabled,
    setImmersiveModeEnabled,
    toggleImmersiveMode,
    setAlwaysShowTabBar,
    setBackgroundTabAudioEnabled,
    resetPreferences,
  };
};

export const usePreferences = createSharedComposable(_usePreferences);

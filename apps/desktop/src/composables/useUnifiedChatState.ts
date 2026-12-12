import { computed } from "vue";
import { createSharedComposable } from "@vueuse/core";
import { useStreams } from "./useStreams";
import { useTwitchAuth } from "./useTwitchAuth";

import { isTauri } from "./useUpdater";

const _useUnifiedChatState = () => {
  const { streams } = useStreams();
  const { authenticated } = useTwitchAuth();

  const unifiedChatState = computed(() => {
    const nativeStreams = isTauri() ? streams.value : [];
    const twitchCount = nativeStreams.filter((stream) => stream.platform === "twitch").length;
    const kickCount = nativeStreams.filter((stream) => stream.platform === "kick").length;
    const youtubeCount = nativeStreams.filter((stream) => stream.platform === "youtube").length;
    const totalStreams = twitchCount + kickCount + youtubeCount;

    const twitchReadableCount = authenticated.value ? twitchCount : 0;
    const kickReadableCount = kickCount;
    const youtubeReadableCount = youtubeCount;
    const showUnifiedChat = totalStreams >= 2;

    const activePlatforms: ("twitch" | "kick" | "youtube")[] = [];
    if (twitchReadableCount > 0) activePlatforms.push("twitch");
    if (kickReadableCount > 0) activePlatforms.push("kick");
    if (youtubeReadableCount > 0) activePlatforms.push("youtube");

    let warningMessage = "";
    let warningType: "none" | "banner" | "full" = "none";

    if (twitchCount > 0 && !authenticated.value) {
      if (kickCount > 0 || youtubeCount > 0) {
        warningType = "banner";
        warningMessage = "chat.unified.warningTwitchLoginToMerge";
      } else {
        warningType = "full";
        warningMessage = "chat.unified.warningTwitchLogin";
      }
    }

    return {
      showUnifiedChat,
      activePlatforms,
      warningMessage,
      warningType,
      totalReadable: twitchReadableCount + kickReadableCount + youtubeReadableCount,
    };
  });

  return { unifiedChatState };
};

export const useUnifiedChatState = createSharedComposable(_useUnifiedChatState);

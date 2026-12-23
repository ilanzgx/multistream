import { reactive } from "vue";
import { createSharedComposable, useStorage, useSessionStorage } from "@vueuse/core";
import type { FavoriteChannel } from "./useFavorites";

export interface RecordingRule {
  enabled: boolean;
  newOnly?: boolean;
  quality: string;
  folder: string;
  minutes: number;
  limit: number;
}

export function ruleKey(favorite: FavoriteChannel) {
  return [favorite.platform, favorite.channel, favorite.addedAt].join(":");
}

export const useRecordingRules = createSharedComposable(() => {
  const rules = useStorage<Record<string, RecordingRule>>("recording.favoriteRules", {});
  const initiallyLive = reactive(new Map<string, Set<string>>());
  const handled = useSessionStorage<Record<string, Record<string, string>>>(
    "recording.handledBroadcasts",
    {}
  );
  const outcomes = useSessionStorage<
    Record<string, "manualStop" | "durationReached" | "diskFull" | "captureFailed">
  >("recording.ruleOutcomes", {});
  function report(id: string, reason: (typeof outcomes.value)[string]) {
    if (Object.values(handled.value).some((group) => Object.values(group).includes(id)))
      outcomes.value[id] = reason;
  }
  return { rules, handled, outcomes, report, initiallyLive };
});

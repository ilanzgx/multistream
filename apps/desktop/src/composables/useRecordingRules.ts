import { reactive } from "vue";
import { createSharedComposable, useStorage, useSessionStorage } from "@vueuse/core";
import type { FavoriteChannel } from "./useFavorites";

export type RecordingRuleOutcome = "manualStop" | "durationReached" | "diskFull" | "captureFailed";

export interface RecordingRule {
  enabled: boolean;
  newOnly?: boolean;
  quality: string;
  folder: string;
  minutes: number;
  limit: number;
}

export function ruleKey(favorite: FavoriteChannel): string {
  return [favorite.platform, favorite.channel, favorite.addedAt].join(":");
}

export const useRecordingRules = createSharedComposable(() => {
  const rules = useStorage<Record<string, RecordingRule>>("recording.favoriteRules", {});
  const latestBroadcast = useSessionStorage<Record<string, string>>(
    "recording.latestBroadcast",
    {}
  );
  const initiallyLive = reactive(new Map<string, Set<string>>());
  const handled = useSessionStorage<Record<string, Record<string, string>>>(
    "recording.handledBroadcasts",
    {}
  );
  const outcomes = useSessionStorage<Record<string, RecordingRuleOutcome>>(
    "recording.ruleOutcomes",
    {}
  );

  function report(streamId: string, reason: RecordingRuleOutcome): void {
    const isManaged = Object.values(handled.value).some((group) =>
      Object.values(group).includes(streamId)
    );
    if (isManaged) outcomes.value[streamId] = reason;
  }

  return { rules, handled, outcomes, report, initiallyLive, latestBroadcast };
});

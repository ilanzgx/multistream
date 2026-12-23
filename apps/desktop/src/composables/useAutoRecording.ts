import { watchEffect } from "vue";
import { isYouTubeVideoId } from "@/lib/youtubeStatus";
import { useFavorites, type FavoriteChannel } from "./useFavorites";
import { useLiveStatus, type LiveStatus } from "./useLiveStatus";
import { usePreferences } from "./usePreferences";
import { useNetworkStatus } from "./useNetworkStatus";
import { useRecording } from "./useRecording";
import { ruleKey, useRecordingRules } from "./useRecordingRules";

export function sources(favorite: FavoriteChannel, status: LiveStatus) {
  if (favorite.platform !== "youtube") {
    const channel = favorite.channel.trim().replace(/^@+/, "").toLowerCase();
    return [{ channel, id: status.broadcastId || channel }];
  }
  const ids = isYouTubeVideoId(favorite.channel)
    ? [favorite.channel]
    : [...(status.liveStreams ?? []).map((s) => s.videoId), status.videoId];
  return [...new Set(ids)]
    .filter((id): id is string => !!id && isYouTubeVideoId(id))
    .map((channel) => ({ channel, id: channel }));
}

export function useAutoRecording() {
  const { favorites } = useFavorites();
  const { rules, handled, outcomes, initiallyLive } = useRecordingRules();
  const { getStatus } = useLiveStatus();
  const { isOnline } = useNetworkStatus();
  const { recordingQuality } = usePreferences();
  const { restored, recordings, recordingFor, startRecording, isDependenciesInstalled } =
    useRecording();
  watchEffect(() => {
    const present = new Set(favorites.value.map(ruleKey));
    for (const key of Object.keys(rules.value)) if (!present.has(key)) delete rules.value[key];
    for (const key of Object.keys(handled.value))
      if (!rules.value[key]?.enabled) delete handled.value[key];
    for (const key of initiallyLive.keys())
      if (!rules.value[key]?.enabled || !rules.value[key]?.newOnly) initiallyLive.delete(key);
    const retained = new Set(Object.values(handled.value).flatMap((group) => Object.values(group)));
    for (const id of Object.keys(outcomes.value)) if (!retained.has(id)) delete outcomes.value[id];
    if (!restored.value || !isOnline.value || !isDependenciesInstalled.value) return;
    for (const favorite of favorites.value) {
      const key = ruleKey(favorite);
      const rule = rules.value[key];
      const { platform } = favorite;
      if (!rule?.enabled || platform === "custom") continue;
      const status = getStatus(favorite.channel, platform);
      if (!status) continue;
      const candidates = status.isLive ? sources(favorite, status) : [];
      // Only the first known status establishes which broadcasts predate this rule or session.
      if (rule.newOnly && !initiallyLive.has(key) && (!status.isLive || candidates.length))
        initiallyLive.set(key, new Set(candidates.map(({ id }) => id)));
      const skipped = initiallyLive.get(key);
      if (!status.isLive) {
        // A single false offline observation must not re-arm a stopped broadcast.
        if (platform !== "youtube") {
          const channel = favorite.channel.trim().replace(/^@+/, "").toLowerCase();
          delete handled.value[key]?.[channel];
          skipped?.delete(channel);
        }
        continue;
      }
      handled.value[key] ??= {};
      const seen = handled.value[key]!;
      const busy = new Set<string>();
      for (const [id, streamId] of Object.entries(seen)) {
        if (recordings.has(streamId)) busy.add(streamId);
        else if (platform !== "youtube" && !candidates.some((item) => item.id === id))
          delete seen[id];
      }
      for (const { id, channel } of candidates) {
        const existing = recordingFor({ platform, channel });
        if (existing) {
          if (
            platform !== "youtube" &&
            existing.status === "remuxing" &&
            busy.has(existing.streamId) &&
            !Object.hasOwn(seen, id)
          )
            continue;
          seen[id] = existing.streamId;
          busy.add(existing.streamId);
        }
      }
      const limit =
        platform === "youtube" && Number.isInteger(rule.limit)
          ? Math.max(1, Math.min(25, rule.limit))
          : 1;
      for (const { id, channel } of candidates) {
        if (busy.size >= limit) break;
        if (Object.hasOwn(seen, id) || skipped?.has(id)) continue;
        const streamId = crypto.randomUUID();
        seen[id] = streamId;
        busy.add(streamId);
        void startRecording(
          { id: streamId, platform, channel, displayName: favorite.displayName },
          rule.quality || recordingQuality.value || "best",
          {
            outputDir: rule.folder,
            durationSeconds: rule.minutes ? rule.minutes * 60 : undefined,
          }
        );
      }
    }
  });
}

import { watchEffect } from "vue";
import { isYouTubeVideoId } from "@/lib/youtubeStatus";
import { useFavorites, type FavoriteChannel } from "./useFavorites";
import { useLiveStatus, type LiveStatus } from "./useLiveStatus";
import { usePreferences } from "./usePreferences";
import { useNetworkStatus } from "./useNetworkStatus";
import { useRecording } from "./useRecording";
import { ruleKey, useRecordingRules, type RecordingRule } from "./useRecordingRules";

export interface BroadcastCandidate {
  channel: string;
  id: string;
}

const MAX_YOUTUBE_CONCURRENT_LIMIT = 25;

function normalizeChannel(raw: string): string {
  return raw.trim().replace(/^@+/, "").toLowerCase();
}

export function sources(
  favorite: FavoriteChannel,
  status: LiveStatus,
  latestId?: string
): BroadcastCandidate[] {
  if (favorite.platform !== "youtube") {
    const channel = normalizeChannel(favorite.channel);
    return [{ channel, id: status.broadcastId || latestId || channel }];
  }

  const videoIds = isYouTubeVideoId(favorite.channel)
    ? [favorite.channel]
    : [...(status.liveStreams ?? []).map((stream) => stream.videoId), status.videoId];

  return [...new Set(videoIds)]
    .filter((id): id is string => typeof id === "string" && isYouTubeVideoId(id))
    .map((channel) => ({ channel, id: channel }));
}

function resolveCaptureLimit(platform: FavoriteChannel["platform"], rule: RecordingRule): number {
  if (platform !== "youtube" || !Number.isInteger(rule.limit)) return 1;
  return Math.max(1, Math.min(MAX_YOUTUBE_CONCURRENT_LIMIT, rule.limit));
}

function migrateLateBroadcastId(
  seen: Record<string, string>,
  skipped: Set<string> | undefined,
  candidate: BroadcastCandidate
): void {
  const { channel, id } = candidate;
  const previousStreamId = seen[channel];
  if (channel !== id && previousStreamId !== undefined) {
    seen[id] = previousStreamId;
    delete seen[channel];
  }
  if (skipped?.delete(channel)) skipped.add(id);
}

export function useAutoRecording(): void {
  const { favorites } = useFavorites();
  const { rules, handled, outcomes, initiallyLive, latestBroadcast } = useRecordingRules();
  const { getStatus } = useLiveStatus();
  const { isOnline } = useNetworkStatus();
  const { recordingQuality } = usePreferences();
  const { restored, recordings, recordingFor, startRecording, isDependenciesInstalled } =
    useRecording();

  function pruneStaleState(): void {
    const present = new Set(favorites.value.map(ruleKey));

    for (const key of Object.keys(rules.value)) {
      if (!present.has(key)) delete rules.value[key];
    }
    for (const key of Object.keys(handled.value)) {
      if (!rules.value[key]?.enabled) delete handled.value[key];
    }
    for (const key of Object.keys(latestBroadcast.value)) {
      if (!rules.value[key]?.enabled) delete latestBroadcast.value[key];
    }
    for (const key of initiallyLive.keys()) {
      if (!rules.value[key]?.enabled || !rules.value[key]?.newOnly) initiallyLive.delete(key);
    }

    const retainedStreamIds = new Set(
      Object.values(handled.value).flatMap((group) => Object.values(group))
    );
    for (const streamId of Object.keys(outcomes.value)) {
      if (!retainedStreamIds.has(streamId)) delete outcomes.value[streamId];
    }
  }

  function collectBusyStreams(
    platform: FavoriteChannel["platform"],
    seen: Record<string, string>,
    candidates: BroadcastCandidate[]
  ): Set<string> {
    const busy = new Set<string>();

    for (const [broadcastId, streamId] of Object.entries(seen)) {
      if (recordings.has(streamId)) {
        busy.add(streamId);
      } else if (platform !== "youtube" && !candidates.some((item) => item.id === broadcastId)) {
        delete seen[broadcastId];
      }
    }

    for (const { id, channel } of candidates) {
      const existing = recordingFor({ platform, channel });
      if (!existing) continue;
      if (platform !== "youtube" && busy.has(existing.streamId) && !Object.hasOwn(seen, id)) {
        continue;
      }
      seen[id] = existing.streamId;
      busy.add(existing.streamId);
    }

    return busy;
  }

  function startPendingCaptures(
    favorite: FavoriteChannel,
    rule: RecordingRule,
    candidates: BroadcastCandidate[],
    seen: Record<string, string>,
    skipped: Set<string> | undefined,
    busy: Set<string>
  ): void {
    const limit = resolveCaptureLimit(favorite.platform, rule);

    for (const { id, channel } of candidates) {
      if (busy.size >= limit) break;
      if (Object.hasOwn(seen, id) || skipped?.has(id)) continue;

      const streamId = crypto.randomUUID();
      seen[id] = streamId;
      busy.add(streamId);

      void startRecording(
        { id: streamId, platform: favorite.platform, channel, displayName: favorite.displayName },
        rule.quality || recordingQuality.value || "best",
        {
          outputDir: rule.folder,
          durationSeconds: rule.minutes ? rule.minutes * 60 : undefined,
        }
      );
    }
  }

  function processFavorite(favorite: FavoriteChannel): void {
    const key = ruleKey(favorite);
    const rule = rules.value[key];
    const { platform } = favorite;
    if (!rule?.enabled || platform === "custom") return;

    const status = getStatus(favorite.channel, platform);
    if (!status) return;

    // The latest live can still be waiting for the previous capture to finish.
    if (platform !== "youtube") {
      if (!status.isLive) delete latestBroadcast.value[key];
      else if (status.broadcastId) latestBroadcast.value[key] = status.broadcastId;
    }

    const candidates = status.isLive ? sources(favorite, status, latestBroadcast.value[key]) : [];

    // Only the first known status establishes which broadcasts predate this rule or session.
    if (rule.newOnly && !initiallyLive.has(key) && (!status.isLive || candidates.length > 0)) {
      initiallyLive.set(key, new Set(candidates.map(({ id }) => id)));
    }

    const skipped = initiallyLive.get(key);
    if (!status.isLive) {
      // A single false offline observation must not re-arm a stopped broadcast.
      if (platform !== "youtube") {
        const channel = normalizeChannel(favorite.channel);
        delete handled.value[key]?.[channel];
        skipped?.delete(channel);
      }
      return;
    }

    const seen = (handled.value[key] ??= {});

    // A late broadcast ID replaces the channel fallback without rearming this live.
    if (platform !== "youtube" && status.broadcastId && candidates[0]) {
      migrateLateBroadcastId(seen, skipped, candidates[0]);
    }

    const busy = collectBusyStreams(platform, seen, candidates);
    if (isDependenciesInstalled.value) {
      startPendingCaptures(favorite, rule, candidates, seen, skipped, busy);
    }
  }

  watchEffect(() => {
    pruneStaleState();
    if (!restored.value || !isOnline.value) return;

    for (const favorite of favorites.value) {
      processFavorite(favorite);
    }
  });
}

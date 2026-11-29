import type { LiveStatus, YouTubeLiveStreamInfo } from "@/composables/useLiveStatus";

const OFFLINE_CONFIRMATIONS = 10;

export function isYouTubeVideoId(query: string): boolean {
  return /^[A-Za-z0-9_-]{11}$/.test(query);
}

function channelKey(query: string): string {
  return "youtube:@" + query.replace(/^@+/, "").toLowerCase();
}

export function youtubeStatusKey(query: string): string {
  return isYouTubeVideoId(query) ? "youtube:" + query : channelKey(query);
}

export interface YouTubeObservation {
  observationId: number;
  channel: string;
  isLive: boolean;
  discoveryComplete?: boolean;
  videoId?: string;
  handle?: string;
  displayName?: string;
  viewerCount?: number;
  title?: string;
  avatarUrl?: string;
  liveStreams?: YouTubeLiveStreamInfo[];
}

function thumbnail(videoId: string) {
  return "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
}

type StatusMap = Record<string, LiveStatus>;

function removeEndedBroadcast(statuses: StatusMap, videoId: string) {
  const updatedParents = new Map<LiveStatus, LiveStatus>();
  for (const [key, parent] of Object.entries(statuses)) {
    if (!key.startsWith("youtube:@") || !parent.isLive) continue;
    const updated = updatedParents.get(parent);
    if (updated) {
      statuses[key] = updated;
      continue;
    }
    const streams = parent.liveStreams?.filter((stream) => stream.videoId !== videoId);
    const removedPrimary = parent.videoId === videoId;
    if (!removedPrimary && streams?.length === parent.liveStreams?.length) continue;

    const remaining = { ...parent, liveStreams: streams };
    if (removedPrimary) {
      const next = streams?.[0];
      remaining.isLive = Boolean(next);
      remaining.videoId = next?.videoId;
      remaining.viewerCount = next?.viewerCount;
      remaining.title = next?.title;
      remaining.thumbnailUrl = next?.thumbnailUrl;
    }
    updatedParents.set(parent, remaining);
    statuses[key] = remaining;
  }
}

export function createYouTubeStatusTracker() {
  const observations = new Map<string, { id: number; misses: number }>();

  function apply(statuses: StatusMap, item: YouTubeObservation) {
    const { channel: query, observationId: id, discoveryComplete, ...status } = item;
    const video = isYouTubeVideoId(query);
    const queryKey = youtubeStatusKey(query);
    const previous = statuses[queryKey];
    const handle = (!status.isLive && previous?.handle) || status.handle || previous?.handle;
    const key = !video && handle ? channelKey(handle) : queryKey;
    const byHandle = observations.get(key);
    const byQuery = observations.get(queryKey);
    if (id <= Math.max(byHandle?.id ?? 0, byQuery?.id ?? 0)) return;
    const last = byHandle ?? byQuery;

    const old = statuses[key] ?? previous;
    const misses = !status.isLive && old?.isLive ? (last?.misses ?? 0) + 1 : 0;
    const observation = { id, misses };
    observations.set(key, observation);
    observations.set(queryKey, observation);
    if (misses > 0 && misses < OFFLINE_CONFIRMATIONS) return;

    const confirmed: LiveStatus = {
      ...status,
      handle,
      displayName: status.displayName || old?.displayName,
      thumbnailUrl: status.videoId ? thumbnail(status.videoId) : undefined,
      liveStreams: status.liveStreams?.map((stream) => ({
        ...stream,
        thumbnailUrl: stream.thumbnailUrl || thumbnail(stream.videoId),
      })),
    };
    if (video) {
      // A watch page describes one broadcast, even when its cache entry came from a channel.
      statuses[key] = { ...confirmed, liveStreams: undefined };
      if (!confirmed.isLive) removeEndedBroadcast(statuses, query);
      return;
    }

    const reportedIds = new Set(status.liveStreams?.map((stream) => stream.videoId));
    if (confirmed.isLive) {
      const newerOffline = (videoId: string) => {
        const videoKey = "youtube:" + videoId;
        return (observations.get(videoKey)?.id ?? 0) > id && statuses[videoKey]?.isLive === false;
      };
      const streams = confirmed.liveStreams ?? [];
      const previousStreams = discoveryComplete === false ? (old?.liveStreams ?? []) : [];
      const retainedStreams = previousStreams.filter(
        (stream) =>
          !reportedIds.has(stream.videoId) &&
          statuses["youtube:" + stream.videoId]?.isLive !== false
      );
      const visibleStreams = [...streams, ...retainedStreams].filter(
        (stream) => !newerOffline(stream.videoId)
      );
      if (confirmed.liveStreams || visibleStreams.length) confirmed.liveStreams = visibleStreams;
      if (confirmed.videoId && newerOffline(confirmed.videoId)) {
        const replacement = visibleStreams[0];
        confirmed.videoId = replacement?.videoId;
        confirmed.viewerCount = replacement?.viewerCount;
        confirmed.title = replacement?.title;
        confirmed.thumbnailUrl = replacement?.thumbnailUrl;
        confirmed.isLive = Boolean(replacement);
      }
    }

    for (const [alias, value] of Object.entries(statuses)) {
      if (
        old &&
        value === old &&
        alias.startsWith("youtube:@") &&
        (observations.get(alias)?.id ?? 0) <= id
      ) {
        statuses[alias] = confirmed;
        observations.set(alias, observation);
      }
    }
    statuses[key] = statuses[queryKey] = confirmed;

    const streams = new Map(confirmed.liveStreams?.map((stream) => [stream.videoId, stream]));
    const ids = new Set([old?.videoId, status.videoId, ...streams.keys()]);
    for (const stream of old?.liveStreams ?? []) ids.add(stream.videoId);
    for (const videoId of ids) {
      if (!videoId) continue;
      const videoKey = "youtube:" + videoId;
      if ((observations.get(videoKey)?.id ?? 0) > id) continue;
      const stream = streams.get(videoId);
      if (stream && !reportedIds.has(videoId) && videoId !== status.videoId) {
        continue;
      }
      if (confirmed.isLive && (videoId === confirmed.videoId || stream)) {
        statuses[videoKey] = { ...confirmed, ...stream, videoId, liveStreams: undefined };
      } else {
        statuses[videoKey] = { isLive: false, handle, displayName: confirmed.displayName };
      }
      observations.set(videoKey, { id, misses: 0 });
    }
  }

  function omittedBroadcasts(statuses: StatusMap, observation: YouTubeObservation): string[] {
    const { channel, discoveryComplete, isLive, observationId } = observation;
    if (!isLive || discoveryComplete !== false || isYouTubeVideoId(channel)) return [];
    if (observations.get(youtubeStatusKey(channel))?.id !== observationId) return [];

    const reported = new Set(observation.liveStreams?.map((stream) => stream.videoId));
    return (getYouTubeStatus(statuses, channel)?.liveStreams ?? [])
      .map((stream) => stream.videoId)
      .filter((id) => id !== observation.videoId && !reported.has(id));
  }

  return { apply, omittedBroadcasts, clear: () => observations.clear() };
}

export function getYouTubeStatus(statuses: StatusMap, query: string): LiveStatus | null {
  const direct = statuses[youtubeStatusKey(query)];
  if (direct) return direct;
  const clean = query.replace(/^@+/, "").toLowerCase();
  let fallback: LiveStatus | null = null;
  let channelMatch: LiveStatus | null = null;
  for (const [key, status] of Object.entries(statuses)) {
    if (!key.startsWith("youtube:")) continue;
    const stream = status.liveStreams?.find((item) => item.videoId === query);
    if (stream)
      return { ...status, ...stream, thumbnailUrl: stream.thumbnailUrl || status.thumbnailUrl };
    if (status.videoId === query) return status;
    if (
      (key.startsWith("youtube:@") && key.slice(9) === clean) ||
      status.handle?.replace(/^@+/, "").toLowerCase() === clean ||
      status.displayName?.replace(/^@+/, "").toLowerCase() === clean
    ) {
      if (key.startsWith("youtube:@")) channelMatch ??= status;
      else fallback ??= status;
    }
  }
  return channelMatch ?? fallback;
}

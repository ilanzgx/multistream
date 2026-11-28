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

export function createYouTubeStatusTracker() {
  const observations = new Map<string, { id: number; misses: number }>();

  function apply(statuses: StatusMap, item: YouTubeObservation) {
    const { channel: query, observationId: id, ...status } = item;
    const video = isYouTubeVideoId(query);
    const queryKey = youtubeStatusKey(query);
    const previous = statuses[queryKey];
    const handle = (!status.isLive && previous?.handle) || status.handle || previous?.handle;
    const key = !video && handle ? channelKey(handle) : queryKey;
    const last = observations.get(key) ?? observations.get(queryKey);
    if (last && id <= last.id) return;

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
      return;
    }

    for (const [alias, value] of Object.entries(statuses)) {
      if (old && value === old && alias.startsWith("youtube:@")) {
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
      if (status.isLive && (videoId === status.videoId || stream)) {
        statuses[videoKey] = { ...confirmed, ...stream, videoId, liveStreams: undefined };
      } else {
        statuses[videoKey] = { isLive: false, handle, displayName: confirmed.displayName };
      }
      observations.set(videoKey, { id, misses: 0 });
    }
  }

  return { apply, clear: () => observations.clear() };
}

export function getYouTubeStatus(statuses: StatusMap, query: string): LiveStatus | null {
  const direct = statuses[youtubeStatusKey(query)];
  if (direct) return direct;
  const clean = query.replace(/^@+/, "").toLowerCase();
  let fallback: LiveStatus | null = null;
  for (const [key, status] of Object.entries(statuses)) {
    if (!key.startsWith("youtube:")) continue;
    const stream = status.liveStreams?.find((item) => item.videoId === query);
    if (stream)
      return { ...status, ...stream, thumbnailUrl: stream.thumbnailUrl || status.thumbnailUrl };
    if (
      status.videoId === query ||
      (!isYouTubeVideoId(query) &&
        (key.slice(8).replace(/^@+/, "").toLowerCase() === clean ||
          status.handle?.replace(/^@+/, "").toLowerCase() === clean ||
          status.displayName?.replace(/^@+/, "").toLowerCase() === clean))
    ) {
      if (key.startsWith("youtube:@") || status.videoId === query) return status;
      fallback ??= status;
    }
  }
  return fallback;
}

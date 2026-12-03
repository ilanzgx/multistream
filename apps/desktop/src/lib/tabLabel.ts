import type { Stream, Platform } from "@/composables/useStreams";
import type { StreamTab } from "@/composables/useTabs";
import type { LiveStatus } from "@/composables/useLiveStatus";

export type LiveStatusLookup = (channel: string, platform: Platform) => LiveStatus | null;

export interface ResolvedTabLabel {
  label: string;
  showCountBadge: boolean;
}

const isYouTubeVideoId = (val?: string): boolean =>
  Boolean(val) && !val!.startsWith("@") && /^[a-zA-Z0-9_-]{11}$/.test(val!);

const lookupStreamStatus = (stream: Stream, getStatus: LiveStatusLookup): LiveStatus | null => {
  if (stream.platform === "custom") return null;
  if (stream.displayName) {
    const byDisplay = getStatus(stream.displayName, stream.platform);
    if (byDisplay) return byDisplay;
  }
  return getStatus(stream.channel, stream.platform);
};

const getStreamDisplayName = (stream: Stream, status: LiveStatus | null): string => {
  if (stream.platform === "youtube") {
    const resolved =
      (!isYouTubeVideoId(stream.displayName) ? stream.displayName : undefined) ||
      status?.displayName ||
      (!isYouTubeVideoId(stream.handle) ? stream.handle : undefined) ||
      status?.handle;
    if (resolved) return resolved.replace(/^@/, "");
  }

  return stream.displayName || stream.handle || stream.channel;
};

const findDominantCategory = (
  streams: Stream[],
  statuses: (LiveStatus | null)[]
): string | null => {
  const counts = new Map<string, { label: string; count: number }>();

  for (let i = 0; i < streams.length; i++) {
    const stream = streams[i]!;
    if (stream.platform !== "twitch" && stream.platform !== "kick") continue;

    const raw = statuses[i]?.category?.trim();
    if (!raw) continue;

    const normalized = raw.toLowerCase();
    const existing = counts.get(normalized);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(normalized, { label: raw, count: 1 });
    }
  }

  let best: { label: string; count: number } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) {
      best = entry;
    }
  }

  if (!best || best.count < 2) return null;
  if (best.count * 2 < streams.length) return null;

  return best.label;
};

export const resolveAutoTabLabel = (
  tab: StreamTab,
  getStatus: LiveStatusLookup,
  fallbackNewTabLabel: string
): ResolvedTabLabel => {
  if (tab.name) {
    return {
      label: tab.name,
      showCountBadge: tab.streams.length > 1,
    };
  }

  if (tab.streams.length === 0) {
    return {
      label: fallbackNewTabLabel,
      showCountBadge: false,
    };
  }

  const statuses = tab.streams.map((s) => lookupStreamStatus(s, getStatus));

  if (tab.streams.length === 1) {
    return {
      label: getStreamDisplayName(tab.streams[0]!, statuses[0] ?? null),
      showCountBadge: false,
    };
  }

  const dominantCategory = findDominantCategory(tab.streams, statuses);
  if (dominantCategory) {
    return {
      label: dominantCategory,
      showCountBadge: true,
    };
  }

  if (tab.focusedStreamId) {
    const focusedIndex = tab.streams.findIndex((s) => s.id === tab.focusedStreamId);
    if (focusedIndex !== -1) {
      const focusedName = getStreamDisplayName(
        tab.streams[focusedIndex]!,
        statuses[focusedIndex] ?? null
      );
      return {
        label: `${focusedName} +${tab.streams.length - 1}`,
        showCountBadge: false,
      };
    }
  }

  const firstName = getStreamDisplayName(tab.streams[0]!, statuses[0] ?? null);
  return {
    label: `${firstName} +${tab.streams.length - 1}`,
    showCountBadge: false,
  };
};

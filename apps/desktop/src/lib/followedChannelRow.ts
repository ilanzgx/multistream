import type { FollowedChannel } from "@/composables/useFollowedChannels";
import type { Stream } from "@/composables/useStreams";

export function isWatching(
  channel: FollowedChannel,
  streams: Pick<Stream, "channel" | "platform">[]
) {
  return streams.some(
    (stream) =>
      stream.platform === channel.platform &&
      (channel.platform === "youtube"
        ? stream.channel === (channel.videoId || channel.id)
        : stream.channel.toLowerCase() === channel.id.toLowerCase())
  );
}

export function channelSubtitle({ game, title, platform }: FollowedChannel) {
  if (game || platform !== "youtube" || !title) return game || title;
  return title.replace(/^\s*(?:🔴\s*)?(?:ao vivo|live)\s*[:|–—-]\s*/i, "") || title;
}

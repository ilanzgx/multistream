import { it, expect } from "vitest";
import { channelSubtitle, isWatching } from "../followedChannelRow";

const channel = {
  platform: "youtube",
  id: "news",
  displayName: "News",
  avatarUrl: "",
  isLive: true,
} as const;

it("matches the exact YouTube broadcast in the active tab", () => {
  // Arrange
  const row = { ...channel, videoId: "AbC" };
  // Act
  const matches = ["abc", "AbC", "news"].map((id) =>
    isWatching(row, [{ platform: "youtube", channel: id }])
  );
  // Assert
  expect(matches).toEqual([false, true, false]);
});

it("ignores channel casing within a platform", () => {
  // Arrange
  const row = { ...channel, platform: "kick" } as const;
  // Act
  const matches = (["kick", "twitch"] as const).map((platform) =>
    isWatching(row, [{ platform, channel: "NEWS" }])
  );
  // Assert
  expect(matches).toEqual([true, false]);
});

it("removes only redundant live prefixes from YouTube subtitles", () => {
  // Arrange
  const titles = ["🔴 AO VIVO: Notícias", "LIVE | News", "SBT ao vivo", "Live music"];
  // Act
  const subtitles = titles.map((title) => channelSubtitle({ ...channel, title }));
  // Assert
  expect(subtitles).toEqual(["Notícias", "News", "SBT ao vivo", "Live music"]);
});

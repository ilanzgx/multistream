import { describe, expect, it } from "vitest";
import type { LiveStatus } from "@/composables/useLiveStatus";
import {
  createYouTubeStatusTracker,
  getYouTubeStatus,
  isYouTubeVideoId,
  youtubeStatusKey,
} from "../youtubeStatus";

const channel = "@Sports";
const game = { videoId: "AbCd-1234_X", title: "Game", viewerCount: 120 };
const preview = { videoId: "AbCd-1234_Y", title: "Preview", viewerCount: 30 };

describe("YouTube status keys", () => {
  it.each([
    [game.videoId, true, "youtube:AbCd-1234_X"],
    ["@@SPORTS", false, "youtube:@sports"],
    ["@abcdefghijk", false, "youtube:@abcdefghijk"],
    ["abcdefghij", false, "youtube:@abcdefghij"],
    ["abcdefghijkl", false, "youtube:@abcdefghijkl"],
    ["abcdefghij!", false, "youtube:@abcdefghij!"],
  ] as const)("classifies and indexes %s", (query, isVideo, key) => {
    // Arrange
    const input = query;
    // Act
    const result = [isYouTubeVideoId(input), youtubeStatusKey(input)];
    // Assert
    expect(result).toEqual([isVideo, key]);
  });
});

describe("createYouTubeStatusTracker", () => {
  it("rejects a response older than the query even when its handle has an older watermark", () => {
    // Arrange
    const tracker = createYouTubeStatusTracker();
    const statuses: Record<string, LiveStatus> = {};
    tracker.apply(statuses, { channel, isLive: true, observationId: 1, viewerCount: 10 });
    tracker.apply(statuses, {
      channel: "@renamed",
      isLive: true,
      observationId: 3,
      viewerCount: 30,
    });

    // Act
    tracker.apply(statuses, {
      channel: "@renamed",
      handle: channel,
      isLive: true,
      observationId: 2,
      viewerCount: 20,
    });

    // Assert
    expect(getYouTubeStatus(statuses, "@renamed")?.viewerCount).toBe(30);
    expect(getYouTubeStatus(statuses, channel)?.viewerCount).toBe(10);
  });

  it("retains unobserved broadcasts during an incomplete discovery until a complete listing", () => {
    // Arrange
    const tracker = createYouTubeStatusTracker();
    const statuses: Record<string, LiveStatus> = {};
    const live = { channel, isLive: true };
    tracker.apply(statuses, { ...live, observationId: 1, liveStreams: [game, preview] });
    const updated = { ...game, viewerCount: 200 };

    // Act
    tracker.apply(statuses, {
      ...live,
      observationId: 2,
      discoveryComplete: false,
      liveStreams: [updated],
    });
    const incomplete = getYouTubeStatus(statuses, channel);
    tracker.apply(statuses, {
      ...live,
      observationId: 3,
      discoveryComplete: true,
      liveStreams: [updated],
    });

    // Assert
    expect(incomplete?.liveStreams?.map((stream) => stream.viewerCount)).toEqual([200, 30]);
    expect(getYouTubeStatus(statuses, channel)?.liveStreams).toHaveLength(1);
    expect(getYouTubeStatus(statuses, preview.videoId)?.isLive).toBe(false);
  });

  it("excludes a newer offline video from an older channel listing", () => {
    // Arrange
    const tracker = createYouTubeStatusTracker();
    const statuses: Record<string, LiveStatus> = {};
    tracker.apply(statuses, { channel: game.videoId, observationId: 3, isLive: false });

    // Act
    tracker.apply(statuses, {
      channel,
      observationId: 2,
      isLive: true,
      videoId: game.videoId,
      liveStreams: [game, preview],
    });

    // Assert
    const status = getYouTubeStatus(statuses, channel);
    expect(status?.liveStreams?.map((stream) => stream.videoId)).toEqual([preview.videoId]);
    expect(status?.videoId).toBe(preview.videoId);
    expect(getYouTubeStatus(statuses, game.videoId)?.isLive).toBe(false);
  });

  it("confirms the tenth distinct offline reading across aliases and retires the video", () => {
    // Arrange
    const tracker = createYouTubeStatusTracker();
    const statuses: Record<string, LiveStatus> = {};
    const live = { channel: "UCabcdefghijklmnopqrstuv", handle: channel, isLive: true, ...game };
    tracker.apply(statuses, { ...live, observationId: 1 });
    const offline = { channel, isLive: false };

    // Act
    for (let id = 2; id <= 10; id++) {
      tracker.apply(statuses, { ...offline, observationId: id });
    }
    tracker.apply(statuses, { ...offline, observationId: 10 });
    tracker.apply(statuses, { ...live, observationId: 1 });
    const before = getYouTubeStatus(statuses, "UCabcdefghijklmnopqrstuv");
    tracker.apply(statuses, { ...offline, channel: "UCabcdefghijklmnopqrstuv", observationId: 11 });

    // Assert
    expect(before).toMatchObject({ isLive: true, viewerCount: 120 });
    for (const query of [channel, "UCabcdefghijklmnopqrstuv", game.videoId]) {
      const status = getYouTubeStatus(statuses, query);
      expect(status?.isLive).toBe(false);
      expect(status?.viewerCount).toBeUndefined();
    }
  });

  it("resets the offline count on recovery and updates the remaining broadcast", () => {
    // Arrange
    const tracker = createYouTubeStatusTracker();
    const statuses: Record<string, LiveStatus> = {};
    const live = { channel, isLive: true };
    tracker.apply(statuses, { ...live, observationId: 1, liveStreams: [game, preview] });
    const offline = { channel, isLive: false };
    for (let id = 2; id <= 10; id++) tracker.apply(statuses, { ...offline, observationId: id });

    // Act
    const updated = { ...game, viewerCount: 200, thumbnailUrl: "custom.jpg" };
    tracker.apply(statuses, { ...live, observationId: 11, liveStreams: [updated] });
    for (let id = 12; id <= 20; id++) tracker.apply(statuses, { ...offline, observationId: id });

    // Assert
    expect(getYouTubeStatus(statuses, channel)?.liveStreams).toEqual([updated]);
    expect(getYouTubeStatus(statuses, game.videoId)).toMatchObject(updated);
    expect(getYouTubeStatus(statuses, preview.videoId)?.isLive).toBe(false);
  });

  it("keeps a newer video observation independent of an older channel batch", () => {
    // Arrange
    const tracker = createYouTubeStatusTracker();
    const statuses: Record<string, LiveStatus> = {};
    const live = { channel, isLive: true, liveStreams: [game, preview] };

    // Act
    tracker.apply(statuses, {
      ...live,
      channel: game.videoId,
      ...game,
      viewerCount: 400,
      observationId: 3,
    });
    tracker.apply(statuses, { ...live, observationId: 2 });

    // Assert
    const video = getYouTubeStatus(statuses, game.videoId);
    expect(video?.viewerCount).toBe(400);
    expect(video?.liveStreams).toBeUndefined();
    expect(getYouTubeStatus(statuses, preview.videoId)?.thumbnailUrl).toBe(
      "https://i.ytimg.com/vi/AbCd-1234_Y/hqdefault.jpg"
    );
  });

  it("publishes an initial offline observation and accepts restarted IDs after clear", () => {
    // Arrange
    const tracker = createYouTubeStatusTracker();
    const statuses: Record<string, LiveStatus> = {};
    tracker.apply(statuses, { channel, observationId: 50, isLive: false });
    const first = getYouTubeStatus(statuses, channel);

    // Act
    tracker.clear();
    tracker.apply(statuses, { channel, observationId: 1, isLive: true, ...game });

    // Assert
    expect(first?.isLive).toBe(false);
    expect(getYouTubeStatus(statuses, channel)?.videoId).toBe(game.videoId);
  });
});

describe("getYouTubeStatus", () => {
  it("finds an 11-character display name and prefers an exact video match", () => {
    // Arrange
    const named = { displayName: game.videoId, isLive: true };
    const statuses = { "youtube:@sports": named };

    // Act
    const byName = getYouTubeStatus(statuses, game.videoId);
    const exact = { isLive: false, videoId: game.videoId };
    const byId = getYouTubeStatus({ ...statuses, "youtube:@other": exact }, game.videoId);

    // Assert
    expect(byName).toEqual(named);
    expect(byId).toEqual(exact);
  });

  it("prefers the channel's confirmed status over a matching historical video", () => {
    // Arrange
    const historical = { handle: channel, displayName: "Sports TV", isLive: true };
    const confirmed = { ...historical, isLive: false };
    const statuses = { "youtube:old": historical, "youtube:@sports": confirmed };

    // Act
    const byHandle = getYouTubeStatus(statuses, "@@SPORTS");
    const byName = getYouTubeStatus(statuses, "Sports TV");

    // Assert
    expect(byHandle).toEqual(confirmed);
    expect(byName).toEqual(confirmed);
  });

  it("resolves a nested broadcast by case-sensitive ID and ignores other platforms", () => {
    // Arrange
    const parent = { isLive: true, liveStreams: [game], thumbnailUrl: "parent.jpg" };
    const statuses = { "youtube:@sports": parent, "twitch:other": { isLive: true } };

    // Act
    const nested = getYouTubeStatus(statuses, game.videoId);

    // Assert
    expect(nested).toMatchObject({ ...game, thumbnailUrl: "parent.jpg" });
    expect(getYouTubeStatus(statuses, game.videoId.toLowerCase())).toBeNull();
    expect(getYouTubeStatus(statuses, "other")).toBeNull();
  });
});

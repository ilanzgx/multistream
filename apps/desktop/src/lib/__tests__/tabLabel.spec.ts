import { describe, it, expect } from "vitest";
import { resolveAutoTabLabel, type LiveStatusLookup } from "../tabLabel";
import type { StreamTab } from "@/composables/useTabs";
import type { LiveStatus } from "@/composables/useLiveStatus";

const makeTab = (overrides: Partial<StreamTab> = {}): StreamTab => ({
  id: "tab-1",
  name: null,
  streams: [],
  focusedStreamId: null,
  selectedChat: "",
  ...overrides,
});

const createLookup = (map: Record<string, LiveStatus>): LiveStatusLookup => {
  return (channel, platform) => map[`${platform}:${channel.toLowerCase()}`] ?? null;
};

describe("resolveAutoTabLabel unit tests", () => {
  it("should prefer custom tab name over automatic naming", () => {
    // Arrange
    const tab = makeTab({
      name: "Finals Watch",
      streams: [
        { id: "1", channel: "gaules", platform: "twitch" },
        { id: "2", channel: "fallen", platform: "twitch" },
      ],
    });
    const lookup = createLookup({
      "twitch:gaules": { isLive: true, category: "Counter-Strike" },
      "twitch:fallen": { isLive: true, category: "Counter-Strike" },
    });

    // Act
    const result = resolveAutoTabLabel(tab, lookup, "New Tab");

    // Assert
    expect(result).toEqual({ label: "Finals Watch", showCountBadge: true });
  });

  it("should return fallback label when tab has no streams", () => {
    // Arrange
    const tab = makeTab({ streams: [] });
    const lookup = createLookup({});

    // Act
    const result = resolveAutoTabLabel(tab, lookup, "New Tab");

    // Assert
    expect(result).toEqual({ label: "New Tab", showCountBadge: false });
  });

  it("should return channel display name when tab has a single stream", () => {
    // Arrange
    const tab = makeTab({
      streams: [{ id: "1", channel: "dQw4w9WgXcQ", platform: "youtube", displayName: "CazéTV" }],
    });
    const lookup = createLookup({});

    // Act
    const result = resolveAutoTabLabel(tab, lookup, "New Tab");

    // Assert
    expect(result).toEqual({ label: "CazéTV", showCountBadge: false });
  });

  it("should name tab after dominant structured category across Twitch and Kick streams", () => {
    // Arrange
    const tab = makeTab({
      streams: [
        { id: "1", channel: "gaules", platform: "twitch" },
        { id: "2", channel: "fallen", platform: "kick" },
        { id: "3", channel: "alanzoka", platform: "twitch" },
      ],
    });
    const lookup = createLookup({
      "twitch:gaules": { isLive: true, category: "Counter-Strike" },
      "kick:fallen": { isLive: true, category: "counter-strike" },
      "twitch:alanzoka": { isLive: true, category: "Just Chatting" },
    });

    // Act
    const result = resolveAutoTabLabel(tab, lookup, "New Tab");

    // Assert
    expect(result).toEqual({ label: "Counter-Strike", showCountBadge: true });
  });

  it("should ignore YouTube generic category and fall back cleanly", () => {
    // Arrange
    const tab = makeTab({
      streams: [
        { id: "1", channel: "vid1", platform: "youtube", displayName: "CazéTV" },
        { id: "2", channel: "vid2", platform: "youtube", displayName: "Goat" },
      ],
    });
    const lookup = createLookup({
      "youtube:cazétv": { isLive: true, category: "Live" },
      "youtube:goat": { isLive: true, category: "Live" },
    });

    // Act
    const result = resolveAutoTabLabel(tab, lookup, "New Tab");

    // Assert
    expect(result).toEqual({ label: "CazéTV +1", showCountBadge: false });
  });

  it("should prioritize focused stream when no dominant category exists", () => {
    // Arrange
    const tab = makeTab({
      focusedStreamId: "2",
      streams: [
        { id: "1", channel: "gaules", platform: "twitch" },
        { id: "2", channel: "alanzoka", platform: "twitch" },
      ],
    });
    const lookup = createLookup({
      "twitch:gaules": { isLive: true, category: "Counter-Strike" },
      "twitch:alanzoka": { isLive: true, category: "Resident Evil" },
    });

    // Act
    const result = resolveAutoTabLabel(tab, lookup, "New Tab");

    // Assert
    expect(result).toEqual({ label: "alanzoka +1", showCountBadge: false });
  });

  it("should fall back to first stream + remaining count when no category or focus matches", () => {
    // Arrange
    const tab = makeTab({
      streams: [
        { id: "1", channel: "gaules", platform: "twitch" },
        { id: "2", channel: "xqc", platform: "kick" },
        { id: "3", channel: "lirik", platform: "twitch" },
      ],
    });
    const lookup = createLookup({});

    // Act
    const result = resolveAutoTabLabel(tab, lookup, "New Tab");

    // Assert
    expect(result).toEqual({ label: "gaules +2", showCountBadge: false });
  });
});

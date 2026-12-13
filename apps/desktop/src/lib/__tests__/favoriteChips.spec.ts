import { describe, expect, it, vi } from "vitest";
import type { FavoriteChannel } from "@/composables/useFavorites";
import { sortFavoriteChips } from "../favoriteChips";

const favorite = (
  channel: string,
  platform: FavoriteChannel["platform"] = "twitch"
): FavoriteChannel => ({ channel, platform, addedAt: 0 });

describe("sortFavoriteChips", () => {
  it("does not query statuses for an empty list", () => {
    // Arrange
    const getStatus = vi.fn();

    // Act
    const chips = sortFavoriteChips([], getStatus);

    // Assert
    expect(chips).toEqual([]);
    expect(getStatus).not.toHaveBeenCalled();
  });

  it("orders live favorites by viewers then name, followed by custom and offline channels", () => {
    // Arrange
    const list = Object.freeze([
      favorite("offline"),
      favorite("beta"),
      favorite("custom", "custom"),
      { ...favorite("id", "youtube"), displayName: "alpha" },
      favorite("popular"),
    ]);
    const getStatus = vi.fn((name: string) => {
      if (name === "offline" || name === "custom") return null;
      return { isLive: true, viewerCount: name === "popular" ? 42 : 1 };
    });

    // Act
    const chips = sortFavoriteChips(list, getStatus);

    // Assert
    expect(chips.map((chip) => chip.favorite.channel)).toEqual([
      "popular",
      "id",
      "beta",
      "custom",
      "offline",
    ]);
    expect(getStatus).toHaveBeenCalledTimes(list.length);
    expect(getStatus).toHaveBeenCalledWith("alpha", "youtube");
    expect(chips[0]?.status).toBe(getStatus.mock.results[4]?.value);
  });

  it("reorders after a status change without retaining stale metadata", () => {
    // Arrange
    const list = [favorite("a"), favorite("b")];
    const before = sortFavoriteChips(list, () => null);

    // Act
    const after = sortFavoriteChips(list, (name) => (name === "b" ? { isLive: true } : null));

    // Assert
    expect(before[0]?.favorite).toBe(list[0]);
    expect(after[0]?.favorite).toBe(list[1]);
  });
});

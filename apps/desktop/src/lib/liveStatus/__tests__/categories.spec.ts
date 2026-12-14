import { describe, it, expect, vi } from "vitest";
import { canonicalizeCategoryName, searchCategoriesAcrossPlatforms } from "../categories";

describe("categories normalization & search unit tests", () => {
  describe("canonicalizeCategoryName", () => {
    it("should unify known cross-platform aliases and strip Kick acronym suffixes", () => {
      // Arrange & Act & Assert
      expect(canonicalizeCategoryName("Counter-Strike")).toBe("Counter-Strike 2");
      expect(canonicalizeCategoryName("Counter-Strike 2 (CS2)")).toBe("Counter-Strike 2");
      expect(canonicalizeCategoryName("Grand Theft Auto V (GTA)")).toBe("Grand Theft Auto V");
      expect(canonicalizeCategoryName("GTA V")).toBe("Grand Theft Auto V");
      expect(canonicalizeCategoryName("Slots")).toBe("Slots & Casino");
      expect(canonicalizeCategoryName("Software and Game Development")).toBe(
        "Software Development"
      );
      expect(canonicalizeCategoryName("Red Dead Redemption II")).toBe("Red Dead Redemption 2");
      expect(canonicalizeCategoryName("Garena Free Fire")).toBe("Free Fire");
      expect(canonicalizeCategoryName("ROBLOX")).toBe("Roblox");
      expect(canonicalizeCategoryName("Valorant")).toBe("VALORANT");
      expect(canonicalizeCategoryName(undefined)).toBe("Just Chatting");
    });
  });

  describe("searchCategoriesAcrossPlatforms", () => {
    it("should merge, canonicalize, and deduplicate Twitch and Kick results", async () => {
      // Arrange
      const searchTwitch = vi.fn().mockResolvedValue([
        { name: "Counter-Strike", slug: "counter-strike" },
        { name: "Path of Exile 2", slug: "path-of-exile-2" },
      ]);
      const searchKick = vi.fn().mockResolvedValue([
        { name: "Counter-Strike 2 (CS2)", slug: "counter-strike-2", viewers: 45000 },
        { name: "Counter-Strike: Source", slug: "counter-strike-source", viewers: 100 },
      ]);

      // Act
      const results = await searchCategoriesAcrossPlatforms(
        "Counter-Strike 2",
        searchTwitch,
        searchKick
      );

      // Assert
      expect(results[0]?.name).toBe("Counter-Strike 2");
      expect(results[0]?.viewers).toBe(45000);
      expect(results.filter((r) => r.name === "Counter-Strike 2")).toHaveLength(1);
    });

    it("should return partial results if one platform rejects", async () => {
      // Arrange
      const searchTwitch = vi.fn().mockRejectedValue(new Error("Twitch down"));
      const searchKick = vi
        .fn()
        .mockResolvedValue([{ name: "Just Chatting", slug: "just-chatting", viewers: 80000 }]);

      // Act
      const results = await searchCategoriesAcrossPlatforms("Just", searchTwitch, searchKick);

      // Assert
      expect(results).toEqual([{ name: "Just Chatting", slug: "just-chatting", viewers: 80000 }]);
    });
  });
});

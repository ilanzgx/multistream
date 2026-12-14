import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  clearTwitchClientCaches,
  fetchTwitchInitialFeed,
  fetchTwitchStreamsByCategory,
} from "../twitchClient";

function makeEdge(login: string, viewersCount: number, language = "PT", game = "Valorant") {
  return {
    cursor: `cursor_${login}`,
    node: {
      broadcaster: { login, broadcastSettings: { language } },
      title: `${login} live`,
      viewersCount,
      game: { displayName: game },
      previewImageURL: `https://img.twitch/${login}.jpg`,
    },
  };
}

describe("twitchClient unit tests", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clearTwitchClientCaches();
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it("should cascade user locale -> EN -> global when feed has few streams", async () => {
    // Arrange
    fetchSpy.mockImplementation(async (_url: string | Request | URL, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes("languages: [HI]")) {
        return {
          ok: true,
          json: async () => ({
            data: { streams: { edges: [makeEdge("hindi_streamer", 500, "HI")] } },
          }),
        } as Response;
      }
      if (body.includes("languages: [EN]")) {
        return {
          ok: true,
          json: async () => ({
            data: { streams: { edges: [makeEdge("en_streamer", 5000, "EN")] } },
          }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({
          data: {
            streams: {
              edges: [
                makeEdge("en_streamer", 5000, "EN"),
                makeEdge("global_streamer", 20000, "ES"),
              ],
            },
          },
        }),
      } as Response;
    });

    // Act
    const { streams } = await fetchTwitchInitialFeed("HI");

    // Assert
    expect(streams.map((s) => [s.channel, s.localeTier])).toEqual([
      ["hindi_streamer", 0],
      ["en_streamer", 1],
      ["global_streamer", 2],
    ]);
  });

  it("should cache resolved category slug and cascade locale fallback for category queries", async () => {
    // Arrange
    let searchCount = 0;
    fetchSpy.mockImplementation(async (_url: string | Request | URL, init?: RequestInit) => {
      const query = typeof init?.body === "string" ? (JSON.parse(init.body).query as string) : "";
      if (query.includes("searchCategories")) {
        searchCount++;
        return {
          ok: true,
          json: async () => ({
            data: { searchCategories: { edges: [{ node: { slug: "counter-strike" } }] } },
          }),
        } as Response;
      }
      if (query.includes('languages: ["pt"]')) {
        return {
          ok: true,
          json: async () => ({
            data: { game: { streams: { edges: [makeEdge("gaules", 40000, "PT", "CS2")] } } },
          }),
        } as Response;
      }
      if (query.includes('languages: ["en"]')) {
        return {
          ok: true,
          json: async () => ({
            data: { game: { streams: { edges: [makeEdge("ohnepixel", 50000, "EN", "CS2")] } } },
          }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({
          data: { game: { streams: { edges: [makeEdge("global_cs", 60000, "RU", "CS2")] } } },
        }),
      } as Response;
    });

    // Act
    const first = await fetchTwitchStreamsByCategory("Counter-Strike 2", "PT");
    await fetchTwitchStreamsByCategory("Counter-Strike 2", "PT");

    // Assert
    expect(searchCount).toBe(1);
    expect(first.map((s) => [s.channel, s.localeTier])).toEqual([
      ["gaules", 0],
      ["ohnepixel", 1],
      ["global_cs", 2],
    ]);
  });
});

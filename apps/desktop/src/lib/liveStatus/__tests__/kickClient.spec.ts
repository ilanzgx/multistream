import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  clearKickClientCaches,
  fetchKickInitialFeed,
  fetchKickLivestreamsPage,
  fetchKickStreamsByCategory,
} from "../kickClient";

function makeKickItem(
  slug: string,
  viewers: number,
  category: { id: number; name: string; slug: string },
  language = "pt"
) {
  return {
    title: `${slug} live`,
    viewer_count: viewers,
    thumbnail: { src: `https://web.kick.com/api/v1/channels/${viewers}/thumbnail.jpeg?height=720` },
    channel: { id: viewers, slug, username: slug.toUpperCase() },
    category,
    language,
  };
}

describe("kickClient unit tests", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clearKickClientCaches();
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it("should parse web.kick.com livestreams, normalize category, and cache category id", async () => {
    // Arrange
    fetchSpy.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          livestreams: [
            makeKickItem("axt", 11890, {
              id: 3737,
              name: "Grand Theft Auto V (GTA)",
              slug: "grand-theft-auto-v",
            }),
          ],
          pagination: { next_cursor: "eyJvIjo1MH0" },
        },
      }),
    } as Response);

    // Act
    const page = await fetchKickLivestreamsPage({ language: "pt", localeTier: 0 });

    // Assert
    expect(page.nextCursor).toBe("eyJvIjo1MH0");
    expect(page.streams).toEqual([
      {
        channel: "axt",
        displayName: "AXT",
        platform: "kick",
        title: "axt live",
        category: "Grand Theft Auto V",
        viewerCount: 11890,
        thumbnail: "https://web.kick.com/api/v1/channels/11890/thumbnail.jpeg?height=720",
        localeTier: 0,
      },
    ]);
  });

  it("should cascade user locale -> EN -> global when Kick feed has few streams", async () => {
    // Arrange
    fetchSpy.mockImplementation(async (url: string | Request | URL) => {
      const urlStr = url.toString();
      if (urlStr.includes("language=zh")) {
        return {
          ok: true,
          json: async () => ({
            data: {
              livestreams: [
                makeKickItem(
                  "zh_host",
                  200,
                  { id: 15, name: "Just Chatting", slug: "just-chatting" },
                  "zh"
                ),
              ],
              pagination: { next_cursor: null },
            },
          }),
        } as Response;
      }
      if (urlStr.includes("language=en")) {
        return {
          ok: true,
          json: async () => ({
            data: {
              livestreams: [
                makeKickItem(
                  "en_host",
                  8000,
                  { id: 15, name: "Just Chatting", slug: "just-chatting" },
                  "en"
                ),
              ],
              pagination: { next_cursor: null },
            },
          }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({
          data: {
            livestreams: [
              makeKickItem(
                "global_host",
                30000,
                { id: 15, name: "Just Chatting", slug: "just-chatting" },
                "es"
              ),
            ],
            pagination: { next_cursor: null },
          },
        }),
      } as Response;
    });

    // Act
    const { streams } = await fetchKickInitialFeed("zh");

    // Assert
    expect(streams.map((s) => [s.channel, s.localeTier])).toEqual([
      ["zh_host", 0],
      ["en_host", 1],
      ["global_host", 2],
    ]);
  });

  it("should resolve category id via subcategories endpoint and query with category_id", async () => {
    // Arrange
    fetchSpy.mockImplementation(async (url: string | Request | URL) => {
      const urlStr = url.toString();
      if (urlStr.includes("/api/v1/subcategories/just-chatting")) {
        return {
          ok: true,
          json: async () => ({ id: 15, name: "Just Chatting", slug: "just-chatting" }),
        } as Response;
      }
      if (urlStr.includes("category_id=15") && urlStr.includes("language=pt")) {
        return {
          ok: true,
          json: async () => ({
            data: {
              livestreams: [
                makeKickItem(
                  "br_chat",
                  500,
                  { id: 15, name: "Just Chatting", slug: "just-chatting" },
                  "pt"
                ),
              ],
              pagination: { next_cursor: null },
            },
          }),
        } as Response;
      }
      if (urlStr.includes("category_id=15") && urlStr.includes("language=en")) {
        return {
          ok: true,
          json: async () => ({
            data: {
              livestreams: [
                makeKickItem(
                  "en_chat",
                  9000,
                  { id: 15, name: "Just Chatting", slug: "just-chatting" },
                  "en"
                ),
              ],
              pagination: { next_cursor: null },
            },
          }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({ data: { livestreams: [], pagination: { next_cursor: null } } }),
      } as Response;
    });

    // Act
    const results = await fetchKickStreamsByCategory("Just Chatting", "pt");

    // Assert
    expect(results.map((s) => [s.channel, s.localeTier])).toEqual([
      ["br_chat", 0],
      ["en_chat", 1],
    ]);
  });

  it("should return empty list when Kick category cannot be resolved", async () => {
    // Arrange
    fetchSpy.mockResolvedValue({ ok: false, status: 404 } as Response);

    // Act
    const results = await fetchKickStreamsByCategory("Nonexistent Game XYZ", "pt");

    // Assert
    expect(results).toEqual([]);
  });
});

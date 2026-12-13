import { afterEach, describe, expect, it, vi } from "vitest";
import { loadChangelog } from "../loadChangelog";

describe("loadChangelog", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps editorial highlights separate from generated commits", async () => {
    // Arrange
    const body =
      "## Features\n- **Tabs** for streams\n### Features\n- Tabs ([abcdef1](https://github.com/ilanzgx/multistream/commit/abcdef1))";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ tag_name: "v1", body })));

    // Act
    const release = await loadChangelog("v1");

    // Assert
    expect(release.highlights).toHaveLength(1);
    expect(release.technical).toHaveLength(1);
    expect(release.highlights[0]?.items[0]?.[0]).toEqual({ type: "bold", content: "Tabs" });
  });

  it("does not fetch the latest release when the installed tag is missing", async () => {
    // Arrange
    const request = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", request);

    // Act
    const result = loadChangelog("v1");

    // Assert
    await expect(result).rejects.toThrow("404");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      expect.stringContaining("/tags/v1"),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("rejects a different tag", async () => {
    // Arrange
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ tag_name: "v2" })));

    // Act
    const result = loadChangelog("v1");

    // Assert
    await expect(result).rejects.toThrow("Unexpected release tag");
  });
});

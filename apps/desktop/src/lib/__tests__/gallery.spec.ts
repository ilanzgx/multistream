import { describe, it, expect } from "vitest";
import { galleryThumbnails, defaults, galleryQuery, pageNumbers, formatBytes } from "../gallery";

describe("gallery filters and pagination", () => {
  it("preserves the complete calendar day in custom ranges", () => {
    // Arrange
    const filters = { ...defaults, period: "custom", start: "2026-11-01", end: "2026-11-01" };
    // Act
    const result = galleryQuery(filters, 2);
    // Assert
    expect(result.from).toBe(new Date(2026, 10, 1).getTime());
    expect(result.until).toBe(new Date(2026, 10, 2).getTime());
    expect(result.page).toBe(2);
  });
  it("spans year boundaries without switching to UTC", () => {
    // Arrange
    const now = new Date(2026, 0, 1, 0, 1);
    // Act
    const result = galleryQuery({ ...defaults, period: "yesterday", size: "medium" }, 1, now);
    // Assert
    expect(result).toMatchObject({
      from: new Date(2025, 11, 31).getTime(),
      until: new Date(2026, 0, 1).getTime(),
      min: 1e7,
      max: 1e9,
    });
  });
  it.each([
    [1, 1, [1]],
    [1, 417, [1, 2, 417]],
    [206, 417, [1, 205, 206, 207, 417]],
    [417, 417, [1, 416, 417]],
  ] as const)("keeps navigation bounded on page %s of %s", (page, last, expected) => {
    // Arrange
    const args = [page, last] as const;
    // Act
    const pages = pageNumbers(...args);
    // Assert
    expect(pages).toEqual(expected);
  });
  it("uses decimal units like the recording manager", () => {
    // Arrange
    const bytes = 1_500_000_000;
    // Act
    const label = formatBytes(bytes, "en");
    // Assert
    expect(label).toMatch(/1.5\s*GB/);
  });
});

it("drops unmounted thumbnails before they enter the backend queue", async () => {
  // Arrange
  const calls: string[] = [];
  const request = galleryThumbnails(async (id) => {
    calls.push(id);
    return { image: id, duration: null, video: null, resolution: null, audio: null, fps: null };
  }, 2);
  const shown: string[] = [];
  const show = () => shown.push("done");
  // Act
  const cancelFirst = request("first", show);
  request("second", show);
  const cancelThird = request("third", show);
  cancelFirst();
  cancelThird();
  await new Promise((resolve) => setTimeout(resolve, 0));
  request("second", show);
  // Assert
  expect(calls).toEqual(["first", "second"]);
  expect(shown).toHaveLength(2);
});

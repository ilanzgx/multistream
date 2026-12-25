import { describe, it, expect } from "vitest";
import dialogContentSource from "../DialogContent.vue?raw";
import dialogHeaderSource from "../DialogHeader.vue?raw";
import dialogFooterSource from "../DialogFooter.vue?raw";

const componentSources = import.meta.glob<string>("../../../**/*.vue", {
  query: "?raw",
  import: "default",
  eager: true,
});

describe("dialog layout WebKit regression guard", () => {
  it("keeps DialogContent free of h-fit and translate centering", () => {
    // Arrange
    const source = dialogContentSource;

    // Act
    const hasFitHeight = /\bh-fit\b|fit-content/.test(source);
    const hasTranslateCenter = /translate-[xy]-\[?-?50%/.test(source);
    const hasCenterWrapper =
      source.includes("pointer-events-none") &&
      source.includes("items-center justify-center") &&
      source.includes("pointer-events-auto");

    // Assert
    expect(hasFitHeight).toBe(false);
    expect(hasTranslateCenter).toBe(false);
    expect(hasCenterWrapper).toBe(true);
  });

  it("prevents DialogHeader and DialogFooter from shrinking in flex-col dialogs", () => {
    // Arrange
    const header = dialogHeaderSource;
    const footer = dialogFooterSource;

    // Act
    const headerHasShrinkZero = /\bshrink-0\b/.test(header);
    const footerHasShrinkZero = /\bshrink-0\b/.test(footer);

    // Assert
    expect(headerHasShrinkZero).toBe(true);
    expect(footerHasShrinkZero).toBe(true);
  });

  it("avoids flex-1 min-h-0 overflow-y-auto inside auto-height flex-col DialogContent", () => {
    // Arrange
    const entries = Object.entries(componentSources);
    const offenders: string[] = [];

    // Act
    for (const [file, source] of entries) {
      const dialogMatch = source.match(/<DialogContent\b[\s\S]*?>/);
      if (!dialogMatch) continue;

      const openingTag = dialogMatch[0];
      const isFlexCol = /\bflex-col\b/.test(openingTag);
      const hasExplicitHeight = /(?:^|[\s"'])h-(?:\[[^\]]+\]|\d+(?:\.\d+)?)(?=[\s"']|$)/.test(
        openingTag
      );
      if (!isFlexCol || hasExplicitHeight) continue;

      const hasCollapsingScrollBody =
        /class="[^"]*\bflex-1\b[^"]*\bmin-h-0\b[^"]*\boverflow-y-auto\b[^"]*"/.test(source);
      if (hasCollapsingScrollBody) {
        offenders.push(file);
      }
    }

    // Assert
    expect(offenders).toEqual([]);
  });
});

import { describe, it, expect } from "vitest";
import { contributorAvatar, parseReleaseNotes, parseInlineSegments } from "../changelogParser";

describe("contributorAvatar", () => {
  it("uses the same small avatar URL for equivalent GitHub profiles", () => {
    // Arrange
    const line = parseInlineSegments("Fix by [dev](https://github.com/Dev/)");

    // Act
    const avatar = contributorAvatar(line);

    // Assert
    expect(avatar).toBe("https://avatars.githubusercontent.com/dev?s=32");
  });

  it.each([
    "by Alice",
    "by [dev](https://github.com/dev/repo)",
    "by [dev](https://github.com.example/dev)",
    "[dev](https://github.com/dev)",
  ])("ignores non-author links and plain names in %s", (text) => {
    // Arrange
    const segments = parseInlineSegments(text);

    // Act
    const avatar = contributorAvatar(segments);

    // Assert
    expect(avatar).toBeUndefined();
  });
});

describe("changelogParser unit tests", () => {
  describe("parseInlineSegments", () => {
    it("should parse scoped bold text, plain text, inline code, and commit link", () => {
      // Arrange
      const line =
        "**ui**: Add `ChangelogDialog` component ([a1b2c3d](https://github.com/ilanzgx/multistream/commit/a1b2c3d))";

      // Act
      const segments = parseInlineSegments(line);

      // Assert
      expect(segments).toEqual([
        { type: "bold", content: "ui" },
        { type: "text", content: ": Add " },
        { type: "code", content: "ChangelogDialog" },
        { type: "text", content: " component (" },
        {
          type: "link",
          text: "a1b2c3d",
          url: "https://github.com/ilanzgx/multistream/commit/a1b2c3d",
        },
        { type: "text", content: ")" },
      ]);
    });

    it("should ignore non-http/https links and treat them as plain text", () => {
      // Arrange
      const line = "Click [here](javascript:alert(1)) for details";

      // Act
      const segments = parseInlineSegments(line);

      // Assert
      expect(segments).toEqual([
        { type: "text", content: "Click [here](javascript:alert(1)) for details" },
      ]);
    });
  });

  describe("parseReleaseNotes", () => {
    it("should parse release sections and strip everything from ## Downloads onwards", () => {
      // Arrange
      const rawMarkdown = [
        "### Features",
        "- **ui**: Add share dialog ([111aaaa](https://github.com/ilanzgx/multistream/commit/111aaaa))",
        "- Support global shortcuts ([222bbbb](https://github.com/ilanzgx/multistream/commit/222bbbb))",
        "",
        "### Bug Fixes",
        "- **kick**: Fix websocket reconnect ([333cccc](https://github.com/ilanzgx/multistream/commit/333cccc))",
        "",
        "## Downloads",
        "",
        "| Platform | Download |",
        "|----------|----------|",
        "| Windows (installer) | [`Multistream-windows-x64-setup.exe`](https://example.com/setup.exe) |",
        "",
        "### macOS (Homebrew)",
        "```sh",
        "brew install --cask ilanzgx/multistream/multistream",
        "```",
      ].join("\n");

      // Act
      const result = parseReleaseNotes(rawMarkdown);

      // Assert
      expect(result.isMaintenance).toBe(false);
      expect(result.sections).toHaveLength(2);
      expect(result.sections[0]?.title).toBe("Features");
      expect(result.sections[0]?.items).toHaveLength(2);
      expect(result.sections[1]?.title).toBe("Bug Fixes");
      expect(result.sections[1]?.items).toHaveLength(1);
    });

    it("should detect maintenance release when body only contains Maintenance release.", () => {
      // Arrange
      const rawMarkdown = [
        "Maintenance release.",
        "",
        "## Downloads",
        "| Platform | Download |",
      ].join("\n");

      // Act
      const result = parseReleaseNotes(rawMarkdown);

      // Assert
      expect(result.isMaintenance).toBe(true);
      expect(result.sections).toEqual([]);
    });

    it("should detect maintenance release when body is empty or whitespace", () => {
      // Arrange
      const rawMarkdown = "   \n  ";

      // Act
      const result = parseReleaseNotes(rawMarkdown);

      // Assert
      expect(result.isMaintenance).toBe(true);
      expect(result.sections).toEqual([]);
    });

    it("should group bullets without a preceding heading into a default section", () => {
      // Arrange
      const rawMarkdown =
        "- Quick hotfix ([999ffff](https://github.com/ilanzgx/multistream/commit/999ffff))";

      // Act
      const result = parseReleaseNotes(rawMarkdown);

      // Assert
      expect(result.isMaintenance).toBe(false);
      expect(result.sections).toHaveLength(1);
      expect(result.sections[0]?.title).toBe("");
      expect(result.sections[0]?.items).toHaveLength(1);
    });

    it("should ignore markdown horizontal rules between sections", () => {
      // Arrange
      const rawMarkdown = [
        "## Summary",
        "- **Highlight**: Major update",
        "",
        "---",
        "",
        "### Features",
        "- **ui**: Add dialog ([1234567](https://github.com/ilanzgx/multistream/commit/1234567))",
      ].join("\n");

      // Act
      const result = parseReleaseNotes(rawMarkdown);

      // Assert
      expect(result.isMaintenance).toBe(false);
      expect(result.sections).toHaveLength(2);
      expect(result.sections[0]?.items).toHaveLength(1);
      expect(result.sections[1]?.items).toHaveLength(1);
    });

    it("should parse introductory paragraphs and blockquote notes within a section", () => {
      // Arrange (matching v0.19.4 real release structure)
      const rawMarkdown = [
        "## Emergency Fix for Kick Chat & Built-in Twitch Emotes",
        "",
        "This is an urgent release addressing broken Kick chat connections caused by Kick suddenly retiring its 3-year-old public connection key, alongside a permanent fix for Twitch global emotes.",
        "",
        "- **Self-healing Kick chat connection:** Restores real-time Kick chat.",
        "",
        "> **Note**: If your Kick chat was disconnected, updating brings your chat back online.",
        "",
        "## Downloads",
        "| Platform | Download |",
      ].join("\n");

      // Act
      const result = parseReleaseNotes(rawMarkdown);

      // Assert
      expect(result.isMaintenance).toBe(false);
      expect(result.sections).toHaveLength(1);
      const section = result.sections[0]!;
      expect(section.title).toBe("Emergency Fix for Kick Chat & Built-in Twitch Emotes");
      expect(section.paragraphs).toBeDefined();
      expect(section.paragraphs).toHaveLength(1);
      expect(section.paragraphs![0]).toEqual([
        {
          type: "text",
          content:
            "This is an urgent release addressing broken Kick chat connections caused by Kick suddenly retiring its 3-year-old public connection key, alongside a permanent fix for Twitch global emotes.",
        },
      ]);
      expect(section.items).toHaveLength(1);
      expect(section.notes).toBeDefined();
      expect(section.notes).toHaveLength(1);
      expect(section.notes![0]).toEqual([
        { type: "bold", content: "Note" },
        {
          type: "text",
          content: ": If your Kick chat was disconnected, updating brings your chat back online.",
        },
      ]);
    });
  });
});

import { describe, it, expect, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import { selectRecordingFolder } from "../recordingFolder";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({ join: (...parts: string[]) => parts.join("/") }));

describe("recording folder selection", () => {
  it.each([
    ["D:/Backup-Multistream", "D:/Backup-Multistream/Multistream"],
    ["D:\\MeuMultistream", "D:\\MeuMultistream/Multistream"],
    ["D:\\Videos\\Multistream\\", "D:\\Videos\\Multistream\\"],
    ["/home/videos/mUlTiStReAm/", "/home/videos/mUlTiStReAm/"],
  ])("checks the entire final component of %s", async (selected, expected) => {
    // Arrange
    vi.mocked(open).mockResolvedValueOnce(selected);
    // Act
    const folder = await selectRecordingFolder();
    // Assert
    expect(folder).toBe(expected);
  });
});

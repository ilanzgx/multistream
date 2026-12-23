import { describe, it, expect, beforeEach } from "vitest";
import { isSameFolderPath, usePreferences } from "../usePreferences";
import { knownFolders, rememberFolder } from "@/lib/gallery";

describe("recording paths management", () => {
  beforeEach(() => {
    localStorage.clear();
    const { resetPreferences } = usePreferences();
    resetPreferences();
  });

  it("deduplicates registered folders regardless of trailing slash or casing", () => {
    // Arrange
    const { recordingPaths, recordingPath, addRecordingPath } = usePreferences();

    // Act
    addRecordingPath("D:\\Multistream", true);
    addRecordingPath("d:\\multistream\\", false);
    addRecordingPath("E:\\Multistream", false);

    // Assert
    expect(recordingPaths.value).toEqual(["D:\\Multistream", "E:\\Multistream"]);
    expect(recordingPath.value).toBe("D:\\Multistream");
    expect(isSameFolderPath("D:\\Multistream", "d:\\multistream\\")).toBe(true);
  });

  it("forgets removed folder from gallery knownFolders and promotes the next folder to primary", () => {
    // Arrange
    const { recordingPaths, recordingPath, addRecordingPath, removeRecordingPath } =
      usePreferences();
    addRecordingPath("D:\\Multistream", true);
    addRecordingPath("G:\\Multistream", false);
    rememberFolder("D:\\Multistream");
    rememberFolder("G:\\Multistream");

    // Act
    removeRecordingPath("D:\\Multistream");

    // Assert
    expect(recordingPaths.value).toEqual(["G:\\Multistream"]);
    expect(recordingPath.value).toBe("G:\\Multistream");
    expect(knownFolders()).toEqual(["G:\\Multistream"]);
  });

  it("falls back to system default when the last registered folder is removed", () => {
    // Arrange
    const { recordingPaths, recordingPath, addRecordingPath, removeRecordingPath } =
      usePreferences();
    addRecordingPath("F:\\Multistream", true);

    // Act
    removeRecordingPath("F:\\Multistream");

    // Assert
    expect(recordingPaths.value).toEqual([]);
    expect(recordingPath.value).toBe("");
  });
});

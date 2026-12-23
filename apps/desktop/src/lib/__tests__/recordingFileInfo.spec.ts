import { expect, it } from "vitest";
import { newestRecordingsFirst, recordingFileInfo } from "../recordingFileInfo";

it("keeps underscores in recovered channel names and reads local time", () => {
  // Arrange
  const file = "twitch_a_b_2026-12-21_14-05-00-recovered.mp4";
  // Act
  const result = recordingFileInfo(file);
  // Assert
  expect(result).toEqual({
    platform: "twitch",
    name: "a_b",
    timestamp: new Date(2026, 11, 21, 14, 5),
  });
});

it("keeps unknown filenames intact", () => {
  // Arrange
  const file = "old_recording.mp4";
  // Act
  const result = recordingFileInfo(file);
  // Assert
  expect(result).toEqual({ name: file });
});

it.each(["ts", "mp4"])(
  "orders %s by recording time without changing the source list",
  (extension) => {
    // Arrange
    const files = [
      "legacy",
      "kick_a_2026-11-28_11-31-03",
      "youtube_b_2026-12-22_12-54-49",
      "twitch_c_2026-11-28_13-51-07-recovered",
      "kick_d_2026-11-28_13-51-07",
    ].map((stem, id) => ({ filename: stem + "." + extension, id }));
    // Act
    const sorted = newestRecordingsFirst(files);
    // Assert
    expect(sorted.map((row) => row.item.id)).toEqual([2, 3, 4, 1, 0]);
    expect(files.map((file) => file.id)).toEqual([0, 1, 2, 3, 4]);
  }
);

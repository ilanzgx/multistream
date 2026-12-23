import { describe, expect, it } from "vitest";
import { recordingDuration } from "../recordingDuration";

describe("recordingDuration", () => {
  it("shows the same padded session time in the manager and stop dialog", () => {
    // Arrange
    const sessions = [0, 65, 3661, 90000];

    // Act
    const labels = sessions.map(recordingDuration);

    // Assert
    expect(labels).toEqual(["00:00:00", "00:01:05", "01:01:01", "25:00:00"]);
  });
});

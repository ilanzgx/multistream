export type RecordingPlatform = "twitch" | "kick" | "youtube";

export interface RecordingFileInfo {
  platform?: RecordingPlatform;
  name: string;
  timestamp?: Date;
}

const RECORDING_FILENAME_PATTERN =
  /^(twitch|kick|youtube)_(.+)_(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)/;

function isRecordingPlatform(value: string | undefined): value is RecordingPlatform {
  return value === "twitch" || value === "kick" || value === "youtube";
}

export function recordingFileInfo(filename: string): RecordingFileInfo {
  const match = RECORDING_FILENAME_PATTERN.exec(filename);
  const platform = match?.[1];
  if (!match || !isRecordingPlatform(platform)) {
    return { name: filename };
  }

  const timestamp = new Date(`${match[3]}T${match[4]}:${match[5]}:${match[6]}`);
  return {
    platform,
    name: match[2] || filename,
    timestamp: Number.isNaN(timestamp.getTime()) ? undefined : timestamp,
  };
}

export function newestRecordingsFirst<T extends { filename: string }>(
  files: readonly T[]
): Array<{ item: T; info: RecordingFileInfo }> {
  return files
    .map((item) => ({ item, info: recordingFileInfo(item.filename) }))
    .toSorted((a, b) => {
      const first = a.info.timestamp;
      const second = b.info.timestamp;
      if (!first && !second) return 0;
      if (!first) return 1;
      if (!second) return -1;
      return second.getTime() - first.getTime();
    });
}

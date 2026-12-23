export function recordingFileInfo(filename: string) {
  const match = /^(twitch|kick|youtube)_(.+)_(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)/.exec(filename);
  const platform = match?.[1];
  if (!match || (platform !== "twitch" && platform !== "kick" && platform !== "youtube"))
    return { name: filename };
  const timestamp = new Date(match[3] + "T" + match[4] + ":" + match[5] + ":" + match[6]);
  return {
    platform: platform as "twitch" | "youtube" | "kick",
    name: match[2] || filename,
    timestamp: Number.isNaN(timestamp.getTime()) ? undefined : timestamp,
  };
}

export function newestRecordingsFirst<T extends { filename: string }>(files: readonly T[]) {
  return files
    .map((item) => ({ item, info: recordingFileInfo(item.filename) }))
    .toSorted((a, b) => {
      const first = a.info.timestamp;
      const second = b.info.timestamp;
      if (!first || !second) return Number(!!second) - Number(!!first);
      return second.getTime() - first.getTime();
    });
}

import { effectScope, nextTick, reactive, ref, type EffectScope } from "vue";
import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import type { LiveStatus } from "../useLiveStatus";
import type { FavoriteChannel } from "../useFavorites";
import type { Stream } from "../useStreams";
import type { RecordingRule } from "../useRecordingRules";
import { ruleKey } from "../useRecordingRules";
import { useAutoRecording } from "../useAutoRecording";

const favorites = ref<FavoriteChannel[]>([]);
const rules = ref<Record<string, RecordingRule>>({});
const handled = ref<Record<string, Record<string, string>>>({});
const latestBroadcast = ref<Record<string, string>>({});
const status = ref<LiveStatus | null>(null);
const restored = ref(true);
const installed = ref(true);
const online = ref(true);
const recordings = reactive(
  new Map<string, { streamId: string; channel: string; platform: string; status?: string }>()
);
const start = vi.fn((stream: Stream) => {
  recordings.set(stream.id, { ...stream, streamId: stream.id });
});
vi.mock("@vueuse/core", () => ({
  createSharedComposable: (fn: unknown) => fn,
}));
vi.mock("../useRecordingRules", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useRecordingRules")>()),
  useRecordingRules: () => ({
    rules,
    handled,
    latestBroadcast,
    outcomes: ref({}),
    initiallyLive: new Map(),
  }),
}));
vi.mock("../useFavorites", () => ({ useFavorites: () => ({ favorites }) }));
vi.mock("../useNetworkStatus", () => ({ useNetworkStatus: () => ({ isOnline: online }) }));
vi.mock("../usePreferences", () => ({ usePreferences: () => ({ recordingQuality: ref("720p") }) }));
vi.mock("../useLiveStatus", () => ({ useLiveStatus: () => ({ getStatus: () => status.value }) }));
vi.mock("../useRecording", () => ({
  useRecording: () => ({
    restored,
    isDependenciesInstalled: installed,
    recordings,
    startRecording: start,
    recordingFor: (source: Stream) =>
      [...recordings.values()].find(
        (r) => r.platform === source.platform && r.channel === source.channel
      ),
  }),
}));

describe("favorite recording", () => {
  let scope: EffectScope;
  const favorite: FavoriteChannel = { channel: "Alice", platform: "twitch", addedAt: 1 };
  const rule: RecordingRule = { enabled: true, quality: "", minutes: 0, folder: "", limit: 1 };
  beforeEach(() => {
    scope = effectScope();
    start.mockClear();
    recordings.clear();
    favorites.value = [favorite];
    rules.value = { [ruleKey(favorite)]: { ...rule } };
    handled.value = {};
    latestBroadcast.value = {};
    status.value = { isLive: true, broadcastId: "first" };
    installed.value = online.value = restored.value = true;
  });
  afterEach(() => scope.stop());

  it("waits for restored state, connectivity and dependencies and uses the shared capture path", async () => {
    // Arrange
    restored.value = installed.value = online.value = false;
    scope.run(useAutoRecording);
    // Act
    restored.value = true;
    await nextTick();
    installed.value = true;
    await nextTick();
    const before = start.mock.calls.length;
    online.value = true;
    await nextTick();
    // Assert
    expect(before).toBe(0);
    expect(start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ channel: "alice", platform: "twitch" }),
      "720p",
      { outputDir: "", durationSeconds: undefined }
    );
  });

  it.each([false, true])(
    "preserves the initial live status (%s) while installing dependencies for newOnly",
    async (alreadyLive) => {
      // Arrange
      installed.value = false;
      rules.value[ruleKey(favorite)]!.newOnly = true;
      if (!alreadyLive) status.value = { isLive: false };
      scope.run(useAutoRecording);

      // Act
      status.value = { isLive: true, broadcastId: "first" };
      await nextTick();
      const attemptsDuringInstall = start.mock.calls.length;
      installed.value = true;
      await nextTick();

      // Assert
      expect(attemptsDuringInstall).toBe(0);
      expect(start).toHaveBeenCalledTimes(alreadyLive ? 0 : 1);
    }
  );

  it("does not start by default or for an offline favorite", async () => {
    // Arrange
    rules.value = {};
    scope.run(useAutoRecording);
    // Act
    status.value = { isLive: false };
    rules.value[ruleKey(favorite)] = rule;
    await nextTick();
    // Assert
    expect(start).not.toHaveBeenCalled();
  });

  it.each(["reconnecting", "stopping", "remuxing", "recording"])(
    "keeps the next broadcast pending while the previous one is %s",
    async (phase) => {
      // Arrange
      recordings.set("old", {
        streamId: "old",
        platform: "twitch",
        channel: "alice",
        status: phase,
      });
      scope.run(useAutoRecording);
      // Act
      status.value = { isLive: true, broadcastId: "second" };
      await nextTick();
      const before = start.mock.calls.length;
      recordings.delete("old");
      await nextTick();
      status.value = { isLive: true, broadcastId: "second", viewerCount: 2 };
      await nextTick();
      // Assert
      expect(before).toBe(0);
      expect(start).toHaveBeenCalledTimes(1);
      expect(handled.value).toEqual({
        [ruleKey(favorite)]: { second: start.mock.calls[0]![0].id },
      });
    }
  );

  it.each(["before", "after"])(
    "keeps a Kick stop when the real ID arrives %s stopping",
    async (timing) => {
      // Arrange
      const kick = { ...favorite, platform: "kick" as const };
      const key = ruleKey(kick);
      favorites.value = [kick];
      rules.value = { [key]: rule };
      status.value = { isLive: true };
      scope.run(useAutoRecording);
      const capture = start.mock.calls[0]![0].id;
      // Act
      if (timing === "after") recordings.clear();
      await nextTick();
      status.value = { isLive: true, broadcastId: "123" };
      await nextTick();
      recordings.clear();
      await nextTick();
      // Assert
      expect(start).toHaveBeenCalledTimes(1);
      expect(handled.value).toEqual({ [key]: { "123": capture } });
    }
  );

  it("preserves a known ID through missing metadata and starts only a different live", async () => {
    // Arrange
    scope.run(useAutoRecording);
    // Act
    status.value = { isLive: true };
    await nextTick();
    recordings.clear();
    await nextTick();
    status.value = { isLive: true, broadcastId: "first" };
    await nextTick();
    const before = start.mock.calls.length;
    status.value = { isLive: true, broadcastId: "second" };
    await nextTick();
    // Assert
    expect(before).toBe(1);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("keeps the first live skipped across missing and late IDs", async () => {
    // Arrange
    rules.value[ruleKey(favorite)]!.newOnly = true;
    status.value = { isLive: true };
    scope.run(useAutoRecording);
    // Act
    status.value = { isLive: true, broadcastId: "first" };
    await nextTick();
    status.value = { isLive: true };
    await nextTick();
    const before = start.mock.calls.length;
    status.value = { isLive: true, broadcastId: "second" };
    await nextTick();
    // Assert
    expect(before).toBe(0);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("keeps B pending when its ID disappears while A is stopping", async () => {
    // Arrange
    scope.run(useAutoRecording);
    const first = start.mock.calls[0]![0].id;
    recordings.get(first)!.status = "stopping";
    // Act
    status.value = { isLive: true, broadcastId: "second" };
    await nextTick();
    status.value = { isLive: true };
    await nextTick();
    const before = start.mock.calls.length;
    recordings.delete(first);
    await nextTick();
    // Assert
    expect(before).toBe(1);
    expect(start).toHaveBeenCalledTimes(2);
    expect(handled.value[ruleKey(favorite)]).toEqual({ second: start.mock.calls[1]![0].id });
  });

  it("starts an unidentified live after offline and adopts its eventual ID only once", async () => {
    // Arrange
    scope.run(useAutoRecording);
    recordings.clear();
    await nextTick();
    // Act
    status.value = { isLive: false };
    await nextTick();
    status.value = { isLive: true };
    await nextTick();
    const beforeId = start.mock.calls.length;
    status.value = { isLive: true, broadcastId: "second" };
    await nextTick();
    recordings.clear();
    await nextTick();
    // Assert
    expect(beforeId).toBe(2);
    expect(start).toHaveBeenCalledTimes(2);
    expect(handled.value[ruleKey(favorite)]).toEqual({ second: start.mock.calls[1]![0].id });
  });

  it("resumes B without its ID even when new-only skipped A", async () => {
    // Arrange
    const key = ruleKey(favorite);
    rules.value[key]!.newOnly = true;
    scope.run(useAutoRecording);
    status.value = { isLive: true, broadcastId: "second" };
    await nextTick();
    recordings.clear();
    await nextTick();
    status.value = { isLive: true };
    await nextTick();
    const before = start.mock.calls.length;
    // Act
    delete handled.value[key]!.second;
    await nextTick();
    // Assert
    expect(before).toBe(1);
    expect(start).toHaveBeenCalledTimes(2);
    expect(handled.value[key]).toEqual({ second: start.mock.calls[1]![0].id });
  });

  it("respects a manual stop through reload and starts the next broadcast", async () => {
    // Arrange
    recordings.set("manual", { streamId: "manual", platform: "twitch", channel: "alice" });
    scope.run(useAutoRecording);
    // Act
    recordings.clear();
    await nextTick();
    scope.stop();
    scope = effectScope();
    scope.run(useAutoRecording);
    status.value = { isLive: false };
    await nextTick();
    status.value = { isLive: true, broadcastId: "first", viewerCount: 20 };
    await nextTick();
    const before = start.mock.calls.length;
    status.value = { isLive: true, broadcastId: "second" };
    await nextTick();
    // Assert
    expect(before).toBe(0);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("deduplicates exact video IDs and fills free slots without restarting stopped videos", async () => {
    // Arrange
    const yt = { ...favorite, platform: "youtube" as const };
    favorites.value = [yt];
    rules.value = {
      [ruleKey(yt)]: { ...rule, limit: 2, quality: "480p", minutes: 3, folder: "local" },
    };
    status.value = {
      isLive: true,
      videoId: "Abcdef12345",
      liveStreams: ["Abcdef12345", "Abcdef12345", "abcdef12345", "third012345"].map((videoId) => ({
        videoId,
        viewerCount: 2,
        title: "live",
      })),
    };
    scope.run(useAutoRecording);
    // Act
    const initial = start.mock.calls.map(([s]) => s.channel);
    recordings.delete(start.mock.calls[0]![0].id);
    await nextTick();
    // Assert
    expect(initial).toEqual(["Abcdef12345", "abcdef12345"]);
    expect(start).toHaveBeenCalledTimes(3);
    expect(start).toHaveBeenLastCalledWith(
      expect.objectContaining({ channel: "third012345" }),
      "480p",
      { outputDir: "local", durationSeconds: 180 }
    );
  });

  it("allows a deliberate retry without touching another broadcast", async () => {
    // Arrange
    const key = ruleKey(favorite);
    handled.value = { [key]: { first: "previous" } };
    scope.run(useAutoRecording);
    const before = start.mock.calls.length;
    // Act
    handled.value = { [key]: {} };
    await nextTick();
    // Assert
    expect(before).toBe(0);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("retains inactive preferences without stopping an active capture", async () => {
    // Arrange
    const key = ruleKey(favorite);
    scope.run(useAutoRecording);
    // Act
    rules.value[key]!.enabled = false;
    await nextTick();
    // Assert
    expect(rules.value[key]).toEqual({ ...rule, enabled: false });
    expect(recordings.size).toBe(1);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("keeps a Kick recording independent of removal from favorites", async () => {
    // Arrange
    const kick = { ...favorite, platform: "kick" as const };
    favorites.value = [kick];
    rules.value = { [ruleKey(kick)]: rule };
    scope.run(useAutoRecording);
    // Act
    favorites.value = [];
    await nextTick();
    // Assert
    expect(rules.value).toEqual({});
    expect(recordings.size).toBe(1);
  });

  it("skips a running broadcast until a different broadcast starts", async () => {
    // Arrange
    rules.value[ruleKey(favorite)]!.newOnly = true;
    scope.run(useAutoRecording);
    // Act
    status.value = { isLive: false };
    await nextTick();
    status.value = { isLive: true, broadcastId: "first" };
    await nextTick();
    const before = start.mock.calls.length;
    status.value = { isLive: true, broadcastId: "second" };
    await nextTick();
    // Assert
    expect(before).toBe(0);
    expect(start).toHaveBeenCalledTimes(1);
  });
  it("starts on the first live after an offline observation", async () => {
    // Arrange
    rules.value[ruleKey(favorite)]!.newOnly = true;
    status.value = { isLive: false };
    scope.run(useAutoRecording);
    // Act
    status.value = { isLive: true };
    await nextTick();
    // Assert
    expect(start).toHaveBeenCalledTimes(1);
  });
  it("applies a newly enabled rule to new YouTube videos independently", async () => {
    // Arrange
    const yt = { ...favorite, platform: "youtube" as const };
    favorites.value = [yt];
    rules.value = {};
    status.value = { isLive: true, videoId: "Abcdef12345" };
    scope.run(useAutoRecording);
    // Act
    rules.value[ruleKey(yt)] = { ...rule, newOnly: true };
    await nextTick();
    status.value.liveStreams = [{ videoId: "abcdef12345", viewerCount: 1, title: "live" }];
    await nextTick();
    // Assert
    expect(start.mock.calls.map(([stream]) => stream.channel)).toEqual(["abcdef12345"]);
  });
  it("returns to the original behavior when new-only is turned off", async () => {
    // Arrange
    rules.value[ruleKey(favorite)]!.newOnly = true;
    scope.run(useAutoRecording);
    // Act
    rules.value[ruleKey(favorite)]!.newOnly = false;
    await nextTick();
    // Assert
    expect(start).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, expect, it, vi } from "vitest";
import { computed } from "vue";
import {
  canPublish,
  handleWriteThrottle,
  reserveSend,
  resetSendGuard,
  writesBlocked,
} from "../youtubeSendGuard";

afterEach(() => {
  resetSendGuard();
  vi.useRealTimers();
});

it("shares one second across chats and remembers every exact video and draft for five seconds", () => {
  // Arrange
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const ready = computed(() => canPublish("Video", "One"));
  // Act
  const first = reserveSend("Video", " One ");
  const concurrent = reserveSend("Other", "Two");
  vi.advanceTimersByTime(1000);
  const next = reserveSend("Video", "Two");
  vi.advanceTimersByTime(1000);
  const repeat = ready.value;
  const different = reserveSend("video", "One");
  expect(ready.value).toBe(false);
  vi.advanceTimersByTime(3000);
  // Assert
  expect([first, concurrent, next, repeat, different, ready.value]).toEqual([
    true,
    false,
    true,
    false,
    true,
    true,
  ]);
});

it("clears the previous account on logout", () => {
  // Arrange
  reserveSend("abc", "hello");
  // Act
  resetSendGuard();
  // Assert
  expect(canPublish("abc", "hello")).toBe(true);
});

it("blocks writes across videos until the longest server cooldown expires", () => {
  // Arrange
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const ready = computed(() => canPublish("Other", "Hello"));
  // Act
  handleWriteThrottle({ youtubeWriteCooldownMs: 120000 });
  vi.advanceTimersByTime(1000);
  handleWriteThrottle({ youtubeWriteCooldownMs: 2000 });
  vi.advanceTimersByTime(118999);
  const blocked = writesBlocked.value;
  const allowed = ready.value;
  const reserved = reserveSend("Video", "Hello");
  vi.advanceTimersByTime(1);
  // Assert
  expect([blocked, allowed, reserved]).toEqual([true, false, false]);
  expect(writesBlocked.value).toBe(false);
  expect(ready.value).toBe(true);
});

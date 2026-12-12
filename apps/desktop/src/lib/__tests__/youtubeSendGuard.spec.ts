import { afterEach, expect, it, vi } from "vitest";
import { computed } from "vue";
import { canPublish, reserveSend, resetSendGuard } from "../youtubeSendGuard";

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

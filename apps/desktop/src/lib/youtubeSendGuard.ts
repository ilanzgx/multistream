import { shallowRef } from "vue";

type Attempt = { video: string; text: string; at: number };
const attempts = shallowRef<Attempt[]>([]);
let timer: ReturnType<typeof setTimeout> | undefined;

function refresh() {
  clearTimeout(timer);
  const now = performance.now();
  attempts.value = attempts.value.filter(({ at }) => now - at < 5000);
  const first = attempts.value[0];
  const last = attempts.value.at(-1);
  if (!first || !last) return;
  const next = last.at + 1000 > now ? Math.min(first.at + 5000, last.at + 1000) : first.at + 5000;
  timer = setTimeout(refresh, Math.ceil(next - now));
}

export const writesBlocked = shallowRef(false);
let blockedUntil = 0;

function refreshWriteCooldown() {
  const remaining = blockedUntil - performance.now();
  writesBlocked.value = remaining > 0;
  if (remaining > 0)
    setTimeout(refreshWriteCooldown, Math.min(Math.ceil(remaining), 2_147_483_647));
}

export function handleWriteThrottle(error: unknown) {
  if (error === "YOUTUBE_THROTTLED") return true;
  if (!error || typeof error !== "object" || !("youtubeWriteCooldownMs" in error)) return false;
  const ms = error.youtubeWriteCooldownMs;
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return false;
  blockedUntil = Math.max(blockedUntil, performance.now() + ms);
  if (!writesBlocked.value) refreshWriteCooldown();
  return true;
}

export function resetSendGuard() {
  clearTimeout(timer);
  attempts.value = [];
}

export function canPublish(video: string, text: string) {
  const now = performance.now();
  return (
    !writesBlocked.value &&
    !attempts.value.some(
      (item) =>
        now - item.at < 1000 ||
        (now - item.at < 5000 && item.video === video && item.text === text.trim())
    )
  );
}

export function reserveSend(video: string, text: string) {
  if (!canPublish(video, text)) return false;
  attempts.value = [...attempts.value, { video, text: text.trim(), at: performance.now() }];
  refresh();
  return true;
}

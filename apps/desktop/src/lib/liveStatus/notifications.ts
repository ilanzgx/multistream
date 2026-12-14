import { invoke } from "@tauri-apps/api/core";
import type { FavoriteChannel } from "@/composables/useFavorites";
import type { Platform } from "@/composables/useStreams";
import { toast } from "@/composables/useToast";
import { i18n } from "@/i18n";
import { isTauri } from "@/lib/http";
import type { LiveStatus, StatusMap } from "./types";

const OFFLINE_HYSTERESIS_MS = 2 * 60 * 1000;
const WELCOME_MAX_STREAMS = 12;

interface LiveTransition {
  fav: FavoriteChannel;
  status: LiveStatus;
}

export interface NotificationDispatchParams {
  favorites: readonly FavoriteChannel[];
  freshKeys: ReadonlySet<string>;
  previousStatuses: Readonly<StatusMap>;
  newStatuses: Readonly<StatusMap>;
  isFirstCheck: boolean;
  notificationsEnabled: boolean;
  addStream: (channel: string, platform: Platform, label?: string, displayName?: string) => void;
}

export function dispatchLiveNotifications(params: NotificationDispatchParams): void {
  if (!isTauri() || !params.notificationsEnabled) return;

  const transitions: LiveTransition[] = [];
  for (const fav of params.favorites) {
    if (fav.platform !== "twitch" && fav.platform !== "kick") continue;

    const key = `${fav.platform}:${fav.channel.toLowerCase()}`;
    if (!params.freshKeys.has(key)) continue;

    const current = params.newStatuses[key];
    const isNowLive = current?.isLive ?? false;
    if (!isNowLive || !current) continue;

    if (params.isFirstCheck) {
      transitions.push({ fav, status: current });
      continue;
    }

    const hadPrevious = key in params.previousStatuses;
    const wasLive = params.previousStatuses[key]?.isLive ?? false;
    if (hadPrevious && !wasLive) {
      transitions.push({ fav, status: current });
    }
  }

  if (transitions.length === 0) return;

  const t = i18n.global.t;
  if (params.isFirstCheck) {
    sendWelcomeToast(transitions, t, params.addStream);
    return;
  }

  for (const { fav, status } of transitions) {
    const channelName = fav.displayName || status.displayName || fav.channel;
    const title = t("notifications.live", { channel: channelName });
    const body =
      status.title && status.category
        ? t("notifications.liveBody", { title: status.title, category: status.category })
        : status.title
          ? t("notifications.liveBodyTitleOnly", { title: status.title })
          : t("notifications.liveBodyFallback", { channel: channelName, platform: fav.platform });

    invoke("send_notification", {
      title,
      body,
      avatarUrl: status.avatarUrl || null,
      watchText: t("notifications.actionWatch"),
      ignoreText: t("notifications.actionIgnore"),
      channel: fav.channel,
      platform: fav.platform,
    }).catch(() => {});
  }
}

function sendWelcomeToast(
  transitions: LiveTransition[],
  t: typeof i18n.global.t,
  addStream: NotificationDispatchParams["addStream"]
): void {
  transitions.sort((a, b) => (b.status.viewerCount || 0) - (a.status.viewerCount || 0));

  if (transitions.length === 1) {
    const { fav } = transitions[0]!;
    toast.info(t("notifications.welcome"), {
      description: t("notifications.welcomeBodySingle", { channel: fav.channel }),
      position: "bottom-left",
      duration: 10000,
      action: {
        label: t("notifications.actionWatch"),
        onClick: () => {
          if (fav.displayName) {
            addStream(fav.channel, fav.platform, undefined, fav.displayName);
          } else {
            addStream(fav.channel, fav.platform);
          }
        },
      },
    });
    return;
  }

  const topStreams = transitions.slice(0, WELCOME_MAX_STREAMS);
  const names = topStreams
    .map((c) => c.fav.displayName || c.status.displayName || c.fav.channel)
    .join(", ");
  const remainingCount = transitions.length - WELCOME_MAX_STREAMS;

  toast.info(t("notifications.welcome"), {
    description:
      remainingCount > 0
        ? t("notifications.welcomeBodyMore", { channels: names, count: remainingCount })
        : t("notifications.welcomeBody", { channels: names }),
    position: "bottom-left",
    duration: 10000,
  });
}

export function updatePreviousStatusesWithHysteresis(
  previousStatuses: Readonly<StatusMap>,
  newStatuses: Readonly<StatusMap>,
  freshKeys: ReadonlySet<string>,
  trackedKeys: ReadonlySet<string>,
  offlineCounters: Map<string, number>,
  now = Date.now()
): StatusMap {
  const next: StatusMap = {};
  for (const [key, value] of Object.entries(previousStatuses)) {
    if (trackedKeys.has(key) || freshKeys.has(key)) {
      next[key] = value;
    }
  }

  for (const key of offlineCounters.keys()) {
    if (!trackedKeys.has(key) && !freshKeys.has(key)) {
      offlineCounters.delete(key);
    }
  }

  for (const key of freshKeys) {
    const newStatus = newStatuses[key];
    if (newStatus === undefined) continue;

    if (newStatus.isLive) {
      offlineCounters.delete(key);
      next[key] = newStatus;
      continue;
    }

    const isNewChannel = !(key in previousStatuses);
    if (isNewChannel) {
      next[key] = newStatus;
      continue;
    }

    if (!offlineCounters.has(key)) {
      offlineCounters.set(key, now);
    }
    if (now - offlineCounters.get(key)! >= OFFLINE_HYSTERESIS_MS) {
      next[key] = newStatus;
      offlineCounters.delete(key);
    }
  }

  return next;
}

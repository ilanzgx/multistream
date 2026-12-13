import type { FavoriteChannel } from "@/composables/useFavorites";
import type { LiveStatus } from "@/composables/useLiveStatus";

export function sortFavoriteChips(
  favorites: readonly FavoriteChannel[],
  getStatus: (name: string, platform: FavoriteChannel["platform"]) => LiveStatus | null
) {
  return favorites
    .map((favorite) => {
      const name = favorite.displayName || favorite.channel;
      const status = getStatus(name, favorite.platform);
      const tier = status?.isLive ? 1 : favorite.platform === "custom" ? 2 : 3;
      return { favorite, name, status, tier, viewers: status?.viewerCount ?? 0 };
    })
    .toSorted((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.tier === 1 && a.viewers !== b.viewers) return b.viewers - a.viewers;
      return a.name.localeCompare(b.name);
    });
}

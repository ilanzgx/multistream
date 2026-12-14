import { categoryNameToSlug } from "./types";

export interface CategorySearchResult {
  name: string;
  slug: string;
  viewers?: number;
}

const CANONICAL_CATEGORY_ALIASES: Record<string, string> = {
  // FPS / Shooters / Battle Royale
  "counter-strike": "Counter-Strike 2",
  "counter-strike 2": "Counter-Strike 2",
  cs2: "Counter-Strike 2",
  "cs:go": "Counter-Strike 2",
  valorant: "VALORANT",
  overwatch: "Overwatch 2",
  "overwatch 2": "Overwatch 2",
  pubg: "PUBG: BATTLEGROUNDS",
  "playerunknown's battlegrounds": "PUBG: BATTLEGROUNDS",
  "pubg: battlegrounds": "PUBG: BATTLEGROUNDS",
  "garena free fire": "Free Fire",
  "free fire": "Free Fire",
  "call of duty: warzone 2.0": "Call of Duty: Warzone",
  "call of duty: warzone": "Call of Duty: Warzone",
  warzone: "Call of Duty: Warzone",
  "cod: black ops 6": "Call of Duty: Black Ops 6",
  "call of duty: black ops 6": "Call of Duty: Black Ops 6",
  "rainbow six siege": "Tom Clancy's Rainbow Six Siege",
  "r6 siege": "Tom Clancy's Rainbow Six Siege",
  "tom clancy's rainbow six siege": "Tom Clancy's Rainbow Six Siege",
  apex: "Apex Legends",
  "apex legends": "Apex Legends",
  tarkov: "Escape from Tarkov",
  "escape from tarkov": "Escape from Tarkov",
  bf2042: "Battlefield 2042",
  "battlefield 2042": "Battlefield 2042",
  "dayz standalone": "DayZ",
  dayz: "DayZ",

  // MOBA / MMO / ARPG / RPG
  "league of legends": "League of Legends",
  lol: "League of Legends",
  "teamfight tactics": "Teamfight Tactics",
  tft: "Teamfight Tactics",
  "dota 2": "Dota 2",
  "world of warcraft": "World of Warcraft",
  "world of warcraft: classic": "World of Warcraft",
  "world of warcraft: forever": "World of Warcraft",
  wow: "World of Warcraft",
  "old school runescape": "Old School RuneScape",
  osrs: "Old School RuneScape",
  runescape: "RuneScape",
  "runescape 3": "RuneScape",
  "path of exile": "Path of Exile",
  poe: "Path of Exile",
  "path of exile 2": "Path of Exile 2",
  "poe 2": "Path of Exile 2",
  "diablo 4": "Diablo IV",
  "diablo iv": "Diablo IV",
  "final fantasy xiv": "Final Fantasy XIV Online",
  "final fantasy xiv online": "Final Fantasy XIV Online",
  ffxiv: "Final Fantasy XIV Online",
  "lost ark online": "Lost Ark",
  "lost ark": "Lost Ark",
  "black desert online": "Black Desert",
  "black desert": "Black Desert",
  bdo: "Black Desert",
  genshin: "Genshin Impact",
  "genshin impact": "Genshin Impact",
  "star rail": "Honkai: Star Rail",
  "honkai: star rail": "Honkai: Star Rail",
  "elden ring": "Elden Ring",
  "baldur's gate iii": "Baldur's Gate 3",
  "baldur's gate 3": "Baldur's Gate 3",
  "the witcher 3": "The Witcher 3: Wild Hunt",
  "the witcher 3: wild hunt": "The Witcher 3: Wild Hunt",

  // Sandbox / Survival / Action
  "gta v": "Grand Theft Auto V",
  "gta 5": "Grand Theft Auto V",
  "gta rp": "Grand Theft Auto V",
  "grand theft auto v": "Grand Theft Auto V",
  "gta vi": "Grand Theft Auto VI",
  "gta 6": "Grand Theft Auto VI",
  "grand theft auto vi": "Grand Theft Auto VI",
  "gta san andreas": "Grand Theft Auto: San Andreas",
  "gta: san andreas": "Grand Theft Auto: San Andreas",
  "grand theft auto: san andreas": "Grand Theft Auto: San Andreas",
  "red dead redemption ii": "Red Dead Redemption 2",
  "red dead redemption 2": "Red Dead Redemption 2",
  rdr2: "Red Dead Redemption 2",
  "ark: survival evolved": "ARK: Survival Evolved",
  "ark: survival ascended": "ARK: Survival Ascended",
  "dead by daylight": "Dead by Daylight",
  dbd: "Dead by Daylight",
  roblox: "Roblox",
  "sea of thieves": "Sea of Thieves",
  sot: "Sea of Thieves",
  "monster hunter world": "Monster Hunter: World",
  "monster hunter: world": "Monster Hunter: World",

  // Sports / Fighting / Card
  "fc 24": "EA Sports FC 24",
  "ea sports fc 24": "EA Sports FC 24",
  "fc 25": "EA Sports FC 25",
  "ea sports fc 25": "EA Sports FC 25",
  "fc 26": "EA Sports FC 26",
  "ea sports fc 26": "EA Sports FC 26",
  "fc 27": "EA Sports FC 27",
  "ea sports fc 27": "EA Sports FC 27",
  "rocket league": "Rocket League",
  sf6: "Street Fighter 6",
  "street fighter 6": "Street Fighter 6",
  "tekken 8": "Tekken 8",
  mk1: "Mortal Kombat 1",
  "mortal kombat 1": "Mortal Kombat 1",
  "smash ultimate": "Super Smash Bros. Ultimate",
  "super smash bros. ultimate": "Super Smash Bros. Ultimate",
  hearthstone: "Hearthstone",
  "mtg arena": "Magic: The Gathering",
  "magic: the gathering arena": "Magic: The Gathering",
  "magic: the gathering": "Magic: The Gathering",
  "master duel": "Yu-Gi-Oh! Master Duel",
  "yu-gi-oh! master duel": "Yu-Gi-Oh! Master Duel",

  // IRL / Creative / Non-Gaming
  "just chatting": "Just Chatting",
  slots: "Slots & Casino",
  "slots & casino": "Slots & Casino",
  "virtual casino": "Slots & Casino",
  casino: "Slots & Casino",
  "texas hold'em": "Poker",
  poker: "Poker",
  "software development": "Software Development",
  "software and game development": "Software Development",
  coding: "Software Development",
  programming: "Software Development",
  crypto: "Crypto & Trading",
  "crypto & trading": "Crypto & Trading",
  "stocks & crypto": "Crypto & Trading",
  "music stations": "Music",
  "music & performing arts": "Music",
  music: "Music",
  "art & design": "Art",
  art: "Art",
  "pools, hot tubs & bikinis": "Pools, Hot Tubs, and Beaches",
  "pools, hot tubs, and beaches": "Pools, Hot Tubs, and Beaches",
  cooking: "Food & Drink",
  "food & drink": "Food & Drink",
  fitness: "Fitness & Health",
  workout: "Fitness & Health",
  "fitness & health": "Fitness & Health",
  podcasts: "Talk Shows & Podcasts",
  "talk shows & podcasts": "Talk Shows & Podcasts",
};

/**
 * Strips Kick's trailing 2–5 char uppercase acronym suffixes (e.g. "(GTA)", "(CS2)")
 * and maps known cross-platform aliases to a single canonical display name.
 */
export function canonicalizeCategoryName(rawName: string | undefined): string {
  const stripped = (rawName ?? "Just Chatting").replace(/\s*\([A-Z0-9]{2,5}\)\s*$/, "").trim();
  if (!stripped) return "Just Chatting";

  const alias = CANONICAL_CATEGORY_ALIASES[stripped.toLowerCase()];
  return alias ?? stripped;
}

/**
 * Returns the category name along with all known cross-platform aliases that map
 * to the same canonical category so both Twitch and Kick can resolve their local ID/slug.
 */
export function getCategorySearchCandidates(categoryName: string): string[] {
  const canonical = canonicalizeCategoryName(categoryName);
  const canonicalLower = canonical.toLowerCase();
  const seen = new Set<string>();
  const candidates: string[] = [];

  const push = (value: string) => {
    const clean = value.trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) return;
    seen.add(key);
    candidates.push(clean);
  };

  push(categoryName);
  push(canonical);

  for (const [alias, target] of Object.entries(CANONICAL_CATEGORY_ALIASES)) {
    if (target.toLowerCase() === canonicalLower) {
      push(alias);
    }
  }

  return candidates;
}

export async function searchCategoriesAcrossPlatforms(
  query: string,
  searchTwitch: (q: string) => Promise<CategorySearchResult[]>,
  searchKick: (q: string) => Promise<CategorySearchResult[]>,
  limit = 8
): Promise<CategorySearchResult[]> {
  const clean = query.trim();
  if (!clean) return [];

  const [twitchRes, kickRes] = await Promise.allSettled([searchTwitch(clean), searchKick(clean)]);
  const combined: CategorySearchResult[] = [
    ...(twitchRes.status === "fulfilled" ? twitchRes.value : []),
    ...(kickRes.status === "fulfilled" ? kickRes.value : []),
  ];

  const byKey = new Map<string, CategorySearchResult>();
  for (const item of combined) {
    const canonical = canonicalizeCategoryName(item.name);
    const key = canonical.toLowerCase();
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        name: canonical,
        slug: item.slug || categoryNameToSlug(canonical),
        viewers: item.viewers,
      });
    } else if ((item.viewers ?? 0) > (existing.viewers ?? 0)) {
      existing.viewers = item.viewers;
    }
  }

  const lowerQuery = clean.toLowerCase();
  return [...byKey.values()]
    .toSorted((a, b) => {
      const aLower = a.name.toLowerCase();
      const bLower = b.name.toLowerCase();
      const aExact = Number(aLower === lowerQuery);
      const bExact = Number(bLower === lowerQuery);
      if (aExact !== bExact) return bExact - aExact;

      const aStarts = Number(aLower.startsWith(lowerQuery));
      const bStarts = Number(bLower.startsWith(lowerQuery));
      if (aStarts !== bStarts) return bStarts - aStarts;

      return (b.viewers ?? 0) - (a.viewers ?? 0);
    })
    .slice(0, limit);
}

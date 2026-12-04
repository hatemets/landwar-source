// "Play again" on the win screen. The win screen navigates home with the kind
// of game in the URL (and, for solo, its settings), and Main starts the next
// game from there once the page has loaded. A full page load tears the old
// game down, as the ranked requeue does. Small on purpose: Main imports it,
// so it must not pull in the game client.
import {
  type GameConfig,
  GameConfigSchema,
} from "@openfront/engine-api/Schemas";
import type {
  PublicGameInfo,
  PublicGames,
} from "@openfront/shared/WireSchemas";
import { homeHref } from "./Utils";

export type PlayAgainKind = "solo" | "public";

const KIND_PARAM = "again";
const CONFIG_PARAM = "config";

/** The page to load for the next game. */
export function playAgainHref(
  kind: PlayAgainKind,
  config?: GameConfig,
): string {
  const params = new URLSearchParams({ [KIND_PARAM]: kind });
  // The settings ride in the URL, not in storage: homeHref can name another
  // host, and storage does not cross hosts.
  if (kind === "solo" && config !== undefined) {
    params.set(CONFIG_PARAM, JSON.stringify(config));
  }
  return `${homeHref()}?${params.toString()}`;
}

export type PlayAgainRequest =
  | { kind: "solo"; config: GameConfig }
  | { kind: "public" };

/**
 * Reads the play-again request from the URL and removes it, so a reload does
 * not start a second game. Null when there is none, or when the solo
 * settings do not parse (a link from an older build).
 */
export function consumePlayAgainUrl(): PlayAgainRequest | null {
  const params = new URLSearchParams(window.location.search);
  const kind = params.get(KIND_PARAM);
  if (kind === null) return null;
  const rawConfig = params.get(CONFIG_PARAM);
  params.delete(KIND_PARAM);
  params.delete(CONFIG_PARAM);
  const rest = params.toString();
  history.replaceState(
    null,
    "",
    window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash,
  );
  return parsePlayAgain(kind, rawConfig);
}

export function parsePlayAgain(
  kind: string,
  rawConfig: string | null,
): PlayAgainRequest | null {
  if (kind === "public") return { kind: "public" };
  if (kind !== "solo" || rawConfig === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(rawConfig);
  } catch {
    return null;
  }
  const parsed = GameConfigSchema.safeParse(json);
  if (!parsed.success) return null;
  return { kind: "solo", config: parsed.data };
}

/**
 * The scheduled lobby that gets a player into a game soonest: one with a
 * start time first (the earliest), then the fullest. Not hosted lobbies,
 * which a player chose to list, and not full ones.
 */
export function pickNextLobby(
  lobbies: PublicGames | null,
): PublicGameInfo | null {
  const games = lobbies?.games;
  if (!games) return null;
  const candidates = [
    ...(games.primetime ?? []),
    ...(games.ffa ?? []),
    ...(games.team ?? []),
    ...(games.special ?? []),
    ...(games.goldrush ?? []),
  ].filter((l) => {
    const max = l.gameConfig?.maxPlayers;
    return max === undefined || l.numClients < max;
  });
  candidates.sort((a, b) => {
    const aStart = a.startsAt ?? Infinity;
    const bStart = b.startsAt ?? Infinity;
    if (aStart !== bStart) return aStart - bStart;
    return b.numClients - a.numClients;
  });
  return candidates[0] ?? null;
}

// Places a start position for a new player who did not click one. In the
// first weeks of play, one new player in four never chose a spawn and left.
import { TileRef } from "@openfront/engine-api/game/GameMap";

// A browser that never sent an attack counts as new.
const HAS_ATTACKED_KEY = "player.hasAttacked";

export function markPlayerHasAttacked(): void {
  localStorage.setItem(HAS_ATTACKED_KEY, "1");
}

export function isNewPlayer(): boolean {
  return localStorage.getItem(HAS_ATTACKED_KEY) === null;
}

// The share of the spawn phase the player gets to click before we do. The
// rest of the phase is left to move the spawn somewhere else.
export const AUTO_SPAWN_AT = 0.7;

// Singleplayer has no spawn timer: the game waits for the player's spawn.
// After this many ticks (about 15 seconds) a new player gets one.
export const AUTO_SPAWN_SOLO_TICKS = 150;

export interface SpawnMap {
  width(): number;
  height(): number;
  ref(x: number, y: number): TileRef;
  isValidCoord(x: number, y: number): boolean;
  isLand(tile: TileRef): boolean;
  isImpassable(tile: TileRef): boolean;
  hasOwner(tile: TileRef): boolean;
  manhattanDist(a: TileRef, b: TileRef): number;
}

// The engine gives a spawn every land tile within this radius.
const SPAWN_RADIUS = 4;
// How far around a candidate we look for room to grow.
const ROOM_RADIUS = 25;
const MIN_ROOM_POINTS = 6;
const SAMPLES = 20_000;
const CANDIDATES = 30;

// A random free spot with land around it, as far from `others` as the
// candidates allow. Null when the samples find no free spot.
export function pickSpawnTile(
  map: SpawnMap,
  others: readonly TileRef[],
  random: () => number = Math.random,
): TileRef | null {
  const isFree = (x: number, y: number) => {
    if (!map.isValidCoord(x, y)) return false;
    const t = map.ref(x, y);
    return map.isLand(t) && !map.isImpassable(t) && !map.hasOwner(t);
  };
  const fits = (x: number, y: number) => {
    for (let dx = -SPAWN_RADIUS; dx <= SPAWN_RADIUS; dx++) {
      for (let dy = -SPAWN_RADIUS; dy <= SPAWN_RADIUS; dy++) {
        if (!isFree(x + dx, y + dy)) return false;
      }
    }
    return true;
  };
  const room = (x: number, y: number) =>
    [-1, 0, 1]
      .flatMap((i) => [-1, 0, 1].map((j) => [i, j]))
      .filter(([i, j]) => i !== 0 || j !== 0)
      .filter(([i, j]) => isFree(x + i * ROOM_RADIUS, y + j * ROOM_RADIUS))
      .length;

  let best: TileRef | null = null;
  let bestScore = -1;
  let found = 0;
  for (let n = 0; n < SAMPLES && found < CANDIDATES; n++) {
    const x = Math.floor(random() * map.width());
    const y = Math.floor(random() * map.height());
    if (!isFree(x, y) || !fits(x, y)) continue;
    const tile = map.ref(x, y);
    const nearest = Math.min(
      map.width() + map.height(),
      ...others.map((o) => map.manhattanDist(o, tile)),
    );
    // Small islands only win when nothing roomier turns up.
    const roomy = room(x, y) >= MIN_ROOM_POINTS;
    const score = nearest + (roomy ? map.width() + map.height() : 0);
    if (roomy) found++;
    if (score > bestScore) {
      best = tile;
      bestScore = score;
    }
  }
  return best;
}

/**
 * SalvoPlanner — client mirror of the engine's salvo plan, for "Break SAMs".
 *
 * Break SAMs sizes a send so it carries one nuke for every SAM missile that
 * can meet it, plus the amount the player wants to land. The engine fills
 * the nearest silos first (packages/engine/src/execution/NukeSalvo.ts); each
 * silo's share flies its own arc, and every loaded missile of a SAM whose
 * range the arcs cross stops one nuke.
 *
 * The estimate errs high: it ignores whether a SAM missile can reach the nuke
 * in time, so a send it calls "enough" is enough.
 */

import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { listNukeBreakAlliance } from "@openfront/engine-lib/execution/NukeAlliance";
import {
  computeNukeControlPoints,
  TARGETABLE_RANGE,
} from "../render/gl/utils/NukeTrajectory";
import type { GameView, PlayerView } from "../view";

/** Tiles an atom or hydrogen bomb flies per tick (EngineConfig.nukeSpeed). */
const NUKE_TILES_PER_TICK = 10;
/** Curve samples per arc when testing SAM coverage. */
const PATH_SAMPLES = 64;
/** Break SAMs re-plans when more silos join the send; this bounds it. */
const MAX_PLAN_ROUNDS = 6;

export interface PlannerSilo {
  x: number;
  y: number;
  /** Loaded slots: level minus missiles reloading. */
  free: number;
}

export interface PlannerSam {
  x: number;
  y: number;
  r: number;
  /** level, and the ticks its reloading missiles were fired. */
  level: number;
  firedAt: readonly number[];
}

export interface SiloShare {
  silo: PlannerSilo;
  count: number;
}

export interface BreakSamsSizing {
  /** Nukes to send. */
  amount: number;
  /** SAM missiles the send meets. */
  interceptions: number;
  /** False when `amount` is more than the player can launch now. */
  canBreak: boolean;
}

/**
 * Whether a SAM belongs in the nuke threat set. Mirrors
 * SAMLauncherExecution: a SAM ignores a nuke whose owner it is friendly
 * with (same team OR allied). Teammates are excluded unconditionally — a
 * strike can break an alliance but never a team relationship. Allied SAMs
 * are excluded unless the strike would betray that ally — the alliance
 * breaks at launch, so their SAMs will engage the nuke. (Own SAMs never
 * threaten; the caller filters those out first.)
 */
export function samThreatensNukePreview(
  samOwnerSmallId: number,
  teammateSmallIds: ReadonlySet<number>,
  allySmallIds: ReadonlySet<number>,
  betrayedSmallIds: ReadonlySet<number>,
): boolean {
  if (teammateSmallIds.has(samOwnerSmallId)) return false;
  return (
    !allySmallIds.has(samOwnerSmallId) || betrayedSmallIds.has(samOwnerSmallId)
  );
}

/** Split `amount` over the silos nearest `dst` first (engine order). */
export function fillSilos(
  silos: readonly PlannerSilo[],
  dstX: number,
  dstY: number,
  amount: number,
): SiloShare[] {
  const dist = (s: PlannerSilo) => Math.abs(s.x - dstX) + Math.abs(s.y - dstY);
  // Array.prototype.sort is stable, like the engine's.
  const order = silos
    .filter((s) => s.free > 0)
    .sort((a, b) => dist(a) - dist(b));
  const shares: SiloShare[] = [];
  let left = amount;
  for (const silo of order) {
    if (left <= 0) break;
    const count = Math.min(silo.free, left);
    shares.push({ silo, count });
    left -= count;
  }
  return shares;
}

/**
 * The SAMs (indices into `sams`) whose range meets the arc where the nuke is
 * targetable (near its silo or its target), or covers the target itself.
 * Also returns the arc length in tiles.
 */
export function samsOnPath(
  srcX: number,
  srcY: number,
  dstX: number,
  dstY: number,
  mapH: number,
  directionUp: boolean,
  sams: readonly PlannerSam[],
): { hit: number[]; length: number } {
  const c = computeNukeControlPoints(srcX, srcY, dstX, dstY, mapH, directionUp);
  const rangeSq = TARGETABLE_RANGE * TARGETABLE_RANGE;
  const hit = new Set<number>();
  let length = 0;
  let px = srcX;
  let py = srcY;
  for (let i = 0; i <= PATH_SAMPLES; i++) {
    const t = i / PATH_SAMPLES;
    const u = 1 - t;
    const x =
      u * u * u * c.p0x +
      3 * u * u * t * c.p1x +
      3 * u * t * t * c.p2x +
      t * t * t * c.p3x;
    const y =
      u * u * u * c.p0y +
      3 * u * u * t * c.p1y +
      3 * u * t * t * c.p2y +
      t * t * t * c.p3y;
    length += Math.hypot(x - px, y - py);
    px = x;
    py = y;
    const nearEnd =
      (x - srcX) ** 2 + (y - srcY) ** 2 < rangeSq ||
      (x - dstX) ** 2 + (y - dstY) ** 2 < rangeSq;
    if (!nearEnd) continue;
    for (let s = 0; s < sams.length; s++) {
      const sam = sams[s];
      if ((x - sam.x) ** 2 + (y - sam.y) ** 2 <= sam.r * sam.r) hit.add(s);
    }
  }
  return { hit: [...hit], length };
}

/** Missiles a SAM has loaded at `tick`, given its reload cooldown. */
export function samMissilesAt(
  sam: PlannerSam,
  tick: number,
  cooldown: number,
): number {
  let reloading = 0;
  for (const fired of sam.firedAt) {
    if (fired + cooldown > tick) reloading++;
  }
  return Math.max(0, sam.level - reloading);
}

/**
 * Size a send that exhausts every SAM missile on its arcs and still lands
 * `extra` nukes. `max` caps the send (loaded silo slots, gold).
 */
export function sizeBreakSams(opts: {
  silos: readonly PlannerSilo[];
  sams: readonly PlannerSam[];
  dstX: number;
  dstY: number;
  mapH: number;
  directionUp: boolean;
  extra: number;
  max: number;
  nowTick: number;
  samCooldown: number;
}): BreakSamsSizing {
  const extra = Math.max(1, opts.extra);
  let amount = Math.min(extra, opts.max);
  let interceptions = 0;
  for (let round = 0; round < MAX_PLAN_ROUNDS; round++) {
    const shares = fillSilos(opts.silos, opts.dstX, opts.dstY, amount);
    const hit = new Set<number>();
    let longest = 0;
    for (const { silo } of shares) {
      const path = samsOnPath(
        silo.x,
        silo.y,
        opts.dstX,
        opts.dstY,
        opts.mapH,
        opts.directionUp,
        opts.sams,
      );
      for (const s of path.hit) hit.add(s);
      longest = Math.max(longest, path.length);
    }
    // Every silo's share lands on the same tick: the longest arc's arrival.
    const arrival = opts.nowTick + Math.ceil(longest / NUKE_TILES_PER_TICK);
    interceptions = 0;
    for (const s of hit) {
      interceptions += samMissilesAt(opts.sams[s], arrival, opts.samCooldown);
    }
    const want = interceptions + extra;
    const next = Math.min(want, opts.max);
    if (next === amount) {
      return { amount, interceptions, canBreak: want <= opts.max };
    }
    amount = next;
  }
  return {
    amount,
    interceptions,
    canBreak: interceptions + extra <= amount,
  };
}

/** Ready silos of `player`, as the planner sees them. */
export function plannerSilos(
  game: GameView,
  player: PlayerView,
): PlannerSilo[] {
  const silos: PlannerSilo[] = [];
  for (const u of player.units(UnitType.MissileSilo)) {
    if (!u.isActive() || u.isUnderConstruction()) continue;
    silos.push({
      x: game.x(u.tile()),
      y: game.y(u.tile()),
      free: u.level() - u.missileTimerQueue().length,
    });
  }
  return silos;
}

/** Enemy SAMs that would engage `player`'s nuke of `type` at `tile`. */
export function threateningPlannerSams(
  game: GameView,
  player: PlayerView,
  type: UnitType,
  tile: TileRef,
): PlannerSam[] {
  const teammates = new Set<number>();
  for (const p of game.players()) {
    if (player.isOnSameTeam(p)) teammates.add(p.smallID());
  }
  const allies = new Set<number>();
  for (const a of player.allies()) allies.add(a.smallID());
  const betrayed: ReadonlySet<number> =
    allies.size === 0
      ? new Set()
      : listNukeBreakAlliance({
          game,
          targetTile: tile,
          magnitude: game.config().nukeMagnitudes(type),
          threshold: game.config().nukeAllianceBreakThreshold(type),
        });
  const sams: PlannerSam[] = [];
  for (const s of game.units(UnitType.SAMLauncher)) {
    if (!s.isActive()) continue;
    const owner = s.owner();
    if (owner === player) continue;
    if (!samThreatensNukePreview(owner.smallID(), teammates, allies, betrayed))
      continue;
    sams.push({
      x: game.x(s.tile()),
      y: game.y(s.tile()),
      r: game.config().samRange(s.level()),
      level: s.level(),
      firedAt: s.missileTimerQueue(),
    });
  }
  return sams;
}

/**
 * Break SAMs for the local player: the send that exhausts the SAMs between
 * their silos and `tile`, plus `extra` that land. Null without a player.
 */
export function breakSamsSizing(
  game: GameView,
  type: UnitType,
  tile: TileRef,
  directionUp: boolean,
  extra: number,
  max: number,
): BreakSamsSizing | null {
  const player = game.myPlayer();
  if (player === null) return null;
  return sizeBreakSams({
    silos: plannerSilos(game, player),
    sams: threateningPlannerSams(game, player, type, tile),
    dstX: game.x(tile),
    dstY: game.y(tile),
    mapH: game.height(),
    directionUp,
    extra,
    max,
    nowTick: game.ticks(),
    samCooldown: game.config().SAMCooldown(),
  });
}

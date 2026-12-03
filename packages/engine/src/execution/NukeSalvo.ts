import { TileRef } from "@openfront/engine-api/game/GameMap";
import { NukeType } from "@openfront/engine-api/StatsSchemas";
import { Game, Player, Unit } from "../game/Game";
import { UniversalPathFinding } from "../pathfinding/PathFinder";

/** The share of one send that leaves from one silo. */
export interface SalvoGroup {
  silo: Unit;
  count: number;
  /** Ticks this group waits at its silo so every group lands together. */
  waitTicks: number;
}

/** Ticks a nuke flies from `src` to `dst`: one trajectory tile per tick. */
export function nukeFlightTicks(
  mg: Game,
  type: NukeType,
  src: TileRef,
  dst: TileRef,
  directionUp: boolean,
): number {
  const path = UniversalPathFinding.Parabola(mg, {
    increment: mg.config().nukeSpeed(type),
    directionUp,
  }).findPath(src, dst);
  return path?.length ?? 0;
}

/**
 * Splits a send of `amount` nukes across the player's ready silos and times
 * them so all of them land on the same tick.
 *
 * Silos fill nearest first (the order nukeSpawn uses), each up to its loaded
 * slots. A farther silo has a longer flight, so it leaves first and the nearer
 * ones wait the difference. The nukes of one silo leave together: one salvo
 * on one trajectory.
 *
 * Returns [] when the player cannot launch at `dst` at all.
 */
export function planNukeSalvo(
  mg: Game,
  player: Player,
  type: NukeType,
  dst: TileRef,
  amount: number,
  directionUp: boolean,
): SalvoGroup[] {
  if (amount <= 0 || player.canBuild(type, dst) === false) return [];

  const groups: { silo: Unit; count: number; flight: number }[] = [];
  let left = amount;
  for (const silo of player.readyNukeSilos(dst)) {
    if (left <= 0) break;
    const free = silo.level() - silo.missileTimerQueue().length;
    if (free <= 0) continue;
    const count = Math.min(free, left);
    left -= count;
    groups.push({
      silo,
      count,
      flight: nukeFlightTicks(mg, type, silo.tile(), dst, directionUp),
    });
  }

  let maxFlight = 0;
  for (const g of groups) maxFlight = Math.max(maxFlight, g.flight);
  return groups.map((g) => ({
    silo: g.silo,
    count: g.count,
    waitTicks: maxFlight - g.flight,
  }));
}

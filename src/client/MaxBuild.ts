import {
  BuildableUnit,
  bulkCost,
  Gold,
  isStackableNukeType,
  MAX_BULK_UPGRADE_LEVELS,
  MAX_UPGRADE_AMOUNT,
  maxBulkAmount,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import type { UIState } from "./UIState";
import type { PlayerView } from "./view";

/**
 * Keybinds that spend all the gold on one type right away (MaxNowEvent), with
 * the type's name. Warships have their own (BuildMaxWarshipsEvent).
 */
export const MAX_NOW_KEYBINDS = [
  { key: "maxCities", type: UnitType.City, name: "unit_type.city" },
  { key: "maxFactories", type: UnitType.Factory, name: "unit_type.factory" },
  { key: "maxPorts", type: UnitType.Port, name: "unit_type.port" },
  {
    key: "maxMissileSilos",
    type: UnitType.MissileSilo,
    name: "unit_type.missile_silo",
  },
  {
    key: "maxSamLaunchers",
    type: UnitType.SAMLauncher,
    name: "unit_type.sam_launcher",
  },
  { key: "maxAtomBombs", type: UnitType.AtomBomb, name: "unit_type.atom_bomb" },
  {
    key: "maxHydrogenBombs",
    type: UnitType.HydrogenBomb,
    name: "unit_type.hydrogen_bomb",
  },
  { key: "maxMirvs", type: UnitType.MIRV, name: "unit_type.mirv" },
] as const;

/** Whether the next build or launch takes as many as the player can pay for. */
export function isMaxBuild(uiState: UIState | undefined): boolean {
  return uiState?.buildMax === true || uiState?.armedMax === true;
}

/**
 * The most nukes or warships one send can hold right now: what the gold buys,
 * and for nukes also the loaded silo slots. 0 when there is nothing to send.
 */
export function maxSend(bu: BuildableUnit, me: PlayerView): number {
  const affordable = maxBulkAmount(bu, me.gold());
  return isStackableNukeType(bu.type)
    ? Math.min(affordable, me.readyMissileCount())
    : affordable;
}

/**
 * The levels all of `gold` buys on one structure, and their price. For a new
 * structure the first level is the building itself. The engine prices each
 * level as it applies it; this is what it will come to. Past the totals it
 * ships, prices have long reached their cap, so the last step repeats.
 */
export function maxLevels(
  bu: BuildableUnit,
  gold: Gold,
): { levels: number; cost: Gold } {
  if (bu.upgradeCosts === undefined) {
    return { levels: gold >= bu.cost ? 1 : 0, cost: bu.cost };
  }
  const levels = maxBulkAmount(bu, gold);
  const cost = levels > 0 ? bulkCost(bu, levels) : 0n;
  if (
    levels < MAX_UPGRADE_AMOUNT ||
    bu.upgradeCosts.length < MAX_UPGRADE_AMOUNT
  ) {
    return { levels, cost };
  }
  const step = cost - bulkCost(bu, levels - 1);
  const room = MAX_BULK_UPGRADE_LEVELS - levels;
  if (step <= 0n) return { levels: levels + room, cost };
  const extra = Math.min(room, Number((gold - cost) / step));
  return { levels: levels + extra, cost: cost + step * BigInt(extra) };
}

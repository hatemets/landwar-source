import {
  type BuildableUnit,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { describe, expect, test } from "vitest";
import { isMaxBuild, maxLevels, maxSend } from "../../src/client/MaxBuild";
import type { PlayerView } from "../../src/client/view";

const unit = (over: Partial<BuildableUnit>): BuildableUnit => ({
  type: UnitType.City,
  canBuild: 1,
  canUpgrade: false,
  cost: 10n,
  overlappingRailroads: [],
  ghostRailPaths: [],
  ...over,
});
const totals = (n: number, step: bigint) =>
  Array.from({ length: n }, (_, i) => step * BigInt(i + 1));
const player = (gold: bigint, ready: number) =>
  ({ gold: () => gold, readyMissileCount: () => ready }) as PlayerView;

describe("MaxBuild", () => {
  test("counts levels within the shipped totals", () => {
    const u = unit({ upgradeCosts: totals(500, 10n) });
    expect(maxLevels(u, 55n)).toEqual({ levels: 5, cost: 50n });
    expect(maxLevels(u, 5n)).toEqual({ levels: 0, cost: 0n });
  });

  test("goes past the totals at the last price, up to one intent's cap", () => {
    const u = unit({ upgradeCosts: totals(500, 10n) });
    expect(maxLevels(u, 7_005n)).toEqual({ levels: 700, cost: 7_000n });
    expect(maxLevels(u, 10_000_000n).levels).toBe(10_000);
  });

  test("stops at a structure's own cap, and at one without levels", () => {
    const post = unit({ upgradeCosts: totals(3, 10n) });
    expect(maxLevels(post, 1_000n)).toEqual({ levels: 3, cost: 30n });
    expect(maxLevels(unit({}), 1_000n)).toEqual({ levels: 1, cost: 10n });
  });

  test("nukes are capped by loaded silos, warships are not", () => {
    const mirv = unit({ type: UnitType.MIRV, upgradeCosts: totals(50, 10n) });
    expect(maxSend(mirv, player(1_000n, 7))).toBe(7);
    expect(maxSend(mirv, player(35n, 7))).toBe(3);
    const ship = unit({
      type: UnitType.Warship,
      upgradeCosts: totals(500, 10n),
    });
    expect(maxSend(ship, player(100n, 0))).toBe(10);
  });

  test("max mode is on when toggled or armed", () => {
    const ui = {
      attackRatio: 1,
      ghostStructure: null,
      rocketDirectionUp: true,
      upgradeMultiplier: 1,
    };
    expect(isMaxBuild(ui)).toBe(false);
    expect(isMaxBuild({ ...ui, buildMax: true })).toBe(true);
    expect(isMaxBuild({ ...ui, armedMax: true })).toBe(true);
  });
});

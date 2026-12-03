import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  BOMB_INDEX_INTERCEPT,
  BOMB_INDEX_LAND,
  BOMB_INDEX_LAUNCH,
} from "@openfront/engine-api/StatsSchemas";
import { ConstructionExecution } from "@openfront/engine/execution/ConstructionExecution";
import {
  nukeFlightTicks,
  planNukeSalvo,
} from "@openfront/engine/execution/NukeSalvo";
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { setup } from "../util/Setup";
import { expectSnapshotRoundTrip } from "../util/Snapshot";
import { executeTicks } from "../util/utils";

const MAP = "big_plains";

let game: Game;
let attacker: Player;
let defender: Player;

/** A built structure at `level` with every slot loaded. */
function stack(
  owner: Player,
  type: UnitType.MissileSilo | UnitType.SAMLauncher,
  x: number,
  y: number,
  level: number,
): Unit {
  const unit = owner.buildUnit(type, game.ref(x, y), {});
  if (level > 1) unit.increaseLevel(level - 1);
  while (unit.missileTimerQueue().length > 0) unit.reloadMissile();
  return unit;
}

function send(amount: number, x: number, y: number) {
  game.addExecution(
    new ConstructionExecution(
      attacker,
      UnitType.AtomBomb,
      game.ref(x, y),
      undefined,
      amount,
    ),
  );
}

function bombStat(index: number): bigint {
  // Interceptions count for the SAM owner, launches and landings for the
  // launcher.
  const p = index === BOMB_INDEX_INTERCEPT ? defender : attacker;
  return game.stats().getPlayerStats(p)?.bombs?.abomb?.[index] ?? 0n;
}

/** Runs until no bomb is left; returns the tick of each drop in the count. */
function runUntilAllGone(maxTicks = 400): Map<number, number> {
  const drops = new Map<number, number>();
  let last = attacker.units(UnitType.AtomBomb).length;
  for (let i = 0; i < maxTicks; i++) {
    game.executeNextTick();
    const now = attacker.units(UnitType.AtomBomb).length;
    if (now < last) drops.set(game.ticks(), last - now);
    last = now;
    if (now === 0 && bombStat(BOMB_INDEX_LAUNCH) > 0n) break;
  }
  return drops;
}

describe("Nuke salvos", () => {
  beforeEach(async () => {
    game = await setup(MAP, { infiniteGold: true, instantBuild: true }, [
      new PlayerInfo("attacker", PlayerType.Human, "c1", "attacker_id"),
      new PlayerInfo("defender", PlayerType.Human, "c2", "defender_id"),
    ]);
    attacker = game.player("attacker_id");
    defender = game.player("defender_id");
    // A player with no territory cannot build or launch.
    attacker.conquer(game.ref(1, 1));
    defender.conquer(game.ref(199, 199));
  });

  test("120 bombs from one stack leave together and fly as one", () => {
    const silo = stack(attacker, UnitType.MissileSilo, 20, 20, 120);
    send(120, 150, 150);
    executeTicks(game, 3);

    const bombs = attacker.units(UnitType.AtomBomb);
    expect(bombs).toHaveLength(120);
    expect(silo.missileTimerQueue()).toHaveLength(120);
    for (let i = 0; i < 10; i++) {
      executeTicks(game, 1);
      const tiles = new Set(
        attacker.units(UnitType.AtomBomb).map((b) => b.tile()),
      );
      expect(tiles.size).toBe(1);
    }

    const drops = runUntilAllGone();
    expect([...drops.values()]).toEqual([120]);
    expect(bombStat(BOMB_INDEX_LAND)).toBe(120n);
  });

  test("silos at different distances: the far one fires first, all land on one tick", () => {
    const near = stack(attacker, UnitType.MissileSilo, 120, 120, 2);
    const mid = stack(attacker, UnitType.MissileSilo, 70, 70, 2);
    const far = stack(attacker, UnitType.MissileSilo, 10, 10, 2);
    const target = game.ref(150, 150);

    const plan = planNukeSalvo(
      game,
      attacker,
      UnitType.AtomBomb,
      target,
      6,
      true,
    );
    expect(plan.map((g) => g.silo)).toEqual([near, mid, far]);
    expect(plan.map((g) => g.count)).toEqual([2, 2, 2]);
    const flights = plan.map((g) =>
      nukeFlightTicks(game, UnitType.AtomBomb, g.silo.tile(), target, true),
    );
    expect(flights[0]).toBeLessThan(flights[1]);
    expect(flights[1]).toBeLessThan(flights[2]);
    expect(plan[2].waitTicks).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(plan[i].waitTicks + flights[i]).toBe(flights[2]);
    }

    send(6, 150, 150);
    executeTicks(game, 3);
    expect(attacker.units(UnitType.AtomBomb)).toHaveLength(6);
    // The near salvo still waits on its silo while the far one is away.
    executeTicks(game, 2);
    const onSilo = (s: Unit) =>
      attacker.units(UnitType.AtomBomb).filter((b) => b.tile() === s.tile())
        .length;
    expect(onSilo(near)).toBe(2);
    expect(onSilo(far)).toBe(0);

    const drops = runUntilAllGone();
    expect([...drops.values()]).toEqual([6]);
    expect(bombStat(BOMB_INDEX_LAND)).toBe(6n);
  });

  test("the nearest stack fills first, then the next", () => {
    const near = stack(attacker, UnitType.MissileSilo, 120, 120, 3);
    const far = stack(attacker, UnitType.MissileSilo, 10, 10, 10);
    const plan = planNukeSalvo(
      game,
      attacker,
      UnitType.AtomBomb,
      game.ref(150, 150),
      5,
      true,
    );
    expect(plan.map((g) => [g.silo, g.count])).toEqual([
      [near, 3],
      [far, 2],
    ]);
  });

  test("a nuke that falls back to another silo keeps its planned landing tick", () => {
    stack(attacker, UnitType.MissileSilo, 120, 120, 2);
    stack(attacker, UnitType.MissileSilo, 70, 70, 2);
    stack(attacker, UnitType.MissileSilo, 10, 10, 2);
    // Both sends plan the same free slots: near 2, mid 1. The second send's
    // nukes fall back to mid (1 slot left) and far.
    send(3, 150, 150);
    send(3, 150, 150);
    const drops = runUntilAllGone();
    // The first send and the fallback on mid land together. Far cannot
    // arrive in time, so its two land later.
    expect([...drops.values()]).toEqual([4, 2]);
    expect(bombStat(BOMB_INDEX_LAND)).toBe(6n);
  });

  test("bombs beyond the loaded slots are not sent", () => {
    stack(attacker, UnitType.MissileSilo, 20, 20, 4);
    send(10, 150, 150);
    executeTicks(game, 3);
    expect(attacker.units(UnitType.AtomBomb)).toHaveLength(4);
  });

  test("a level-70 SAM stack stops 70 of 120; 50 land", () => {
    stack(attacker, UnitType.MissileSilo, 20, 20, 120);
    const sam = stack(defender, UnitType.SAMLauncher, 150, 150, 70);
    game.addExecution(new SAMLauncherExecution(defender, null, sam));

    send(120, 150, 152);
    runUntilAllGone();
    expect(bombStat(BOMB_INDEX_LAUNCH)).toBe(120n);
    expect(bombStat(BOMB_INDEX_INTERCEPT)).toBe(70n);
    expect(bombStat(BOMB_INDEX_LAND)).toBe(50n);
  });

  test("SAM stacks spread along the path stop the salvo in steps", () => {
    stack(attacker, UnitType.MissileSilo, 20, 20, 120);
    // SAM range is 20 in tests; nukes are targetable within 20 of the
    // silo or the target, so one stack sits by each end.
    const atSilo = stack(defender, UnitType.SAMLauncher, 30, 30, 30);
    const atTarget = stack(defender, UnitType.SAMLauncher, 160, 160, 40);
    game.addExecution(
      new SAMLauncherExecution(defender, null, atSilo),
      new SAMLauncherExecution(defender, null, atTarget),
    );

    send(120, 150, 150);
    const drops = runUntilAllGone();
    expect(bombStat(BOMB_INDEX_INTERCEPT)).toBe(70n);
    expect(bombStat(BOMB_INDEX_LAND)).toBe(50n);
    // 30 near the silo, 40 near the target, then 50 detonations.
    expect([...drops.values()]).toEqual([30, 40, 50]);
  });

  test("snapshot round trip while a salvo waits on its silo", async () => {
    stack(attacker, UnitType.MissileSilo, 120, 120, 2);
    stack(attacker, UnitType.MissileSilo, 10, 10, 2);
    send(4, 150, 150);
    // Construction completes: the nuke executions hold their planned silo.
    executeTicks(game, 1);
    await expectSnapshotRoundTrip(game, MAP, 40);
    // And again once the near salvo is built and counting down.
    executeTicks(game, 2);
    await expectSnapshotRoundTrip(game, MAP, 40);
  });
});

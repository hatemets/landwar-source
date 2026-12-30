import {
  MAX_MIRVS_PER_SEND,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { ConstructionExecution } from "@openfront/engine/execution/ConstructionExecution";
import { MaxUpgradeExecution } from "@openfront/engine/execution/MaxUpgradeExecution";
import { MissileSiloExecution } from "@openfront/engine/execution/MissileSiloExecution";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";
import { expectSnapshotRoundTrip } from "./util/Snapshot";
import { executeTicks } from "./util/utils";

let game: Game;
let me: Player;
let enemy: Player;

function setGold(gold: bigint) {
  me.removeGold(me.gold());
  me.addGold(gold);
}

function loadedSilo(x: number, y: number, slots: number): Unit {
  const silo = me.buildUnit(UnitType.MissileSilo, game.ref(x, y), {});
  silo.placeAtLevel(slots);
  return silo;
}

function build(
  type: UnitType,
  x: number,
  y: number,
  amount?: number,
  maxLevel?: boolean,
) {
  game.addExecution(
    new ConstructionExecution(
      me,
      type,
      game.ref(x, y),
      undefined,
      amount,
      maxLevel,
    ),
  );
}

async function start(instantBuild: boolean) {
  game = await setup("big_plains", { instantBuild }, [
    new PlayerInfo("me", PlayerType.Human, null, "me"),
    new PlayerInfo("enemy", PlayerType.Human, null, "enemy"),
  ]);
  me = game.player("me");
  enemy = game.player("enemy");
  game.forEachTile((t) => {
    if (game.isLand(t)) {
      (game.x(t) < game.width() / 2 ? me : enemy).conquer(t);
    }
  });
  while (game.inSpawnPhase()) game.executeNextTick();
}

describe("Max build of one structure", () => {
  test("puts all the gold into the chosen SAM and no other", async () => {
    await start(true);
    const [chosen, other] = [20, 60].map((x) =>
      me.buildUnit(UnitType.SAMLauncher, game.ref(x, 50), {}),
    );
    setGold(30_000_000n);
    game.addExecution(
      new MaxUpgradeExecution(me, [UnitType.SAMLauncher], chosen.id()),
    );
    game.executeNextTick();
    expect(chosen.level()).toBe(11);
    expect(other.level()).toBe(1);
    expect(me.gold()).toBeLessThan(3_000_000n);
  });

  test("leaves another player's structure alone", async () => {
    await start(true);
    const theirs = enemy.buildUnit(UnitType.City, game.ref(150, 50), {});
    setGold(30_000_000n);
    game.addExecution(
      new MaxUpgradeExecution(me, [UnitType.City], theirs.id()),
    );
    game.executeNextTick();
    expect(theirs.level()).toBe(1);
  });

  test("a new structure takes the rest of the gold as levels at once", async () => {
    await start(false);
    // 125k, 250k, 500k, then 1M a level.
    setGold(3_000_000n);
    const quoted = me
      .buildableUnits(game.ref(50, 50), [UnitType.City])
      .find((b) => b.type === UnitType.City)!;
    expect(quoted.upgradeCosts!.slice(0, 5)).toEqual([
      125_000n,
      375_000n,
      875_000n,
      1_875_000n,
      2_875_000n,
    ]);
    build(UnitType.City, 50, 50, undefined, true);
    executeTicks(game, 2);
    const [city] = me.units(UnitType.City);
    expect(city.level()).toBe(5);
    expect(city.isUnderConstruction()).toBe(true);
    await expectSnapshotRoundTrip(game, "big_plains");
  });

  test("respects the level cap of defense posts", async () => {
    await start(true);
    setGold(100_000_000n);
    build(UnitType.DefensePost, 50, 50, undefined, true);
    executeTicks(game, 2);
    expect(me.units(UnitType.DefensePost)[0].level()).toBe(3);
  });
});

describe("Max MIRVs", () => {
  test("quotes the escalating price and launches what the gold buys", async () => {
    await start(true);
    loadedSilo(20, 50, 10);
    // 25M + 40M + 55M = 120M; the fourth costs 70M.
    setGold(150_000_000n);
    const target = game.ref(150, 50);
    const quote = me
      .buildableUnits(target, [UnitType.MIRV])
      .find((b) => b.type === UnitType.MIRV)!;
    expect(quote.upgradeCosts).toHaveLength(MAX_MIRVS_PER_SEND);
    expect(quote.upgradeCosts![2]).toBe(120_000_000n);
    build(UnitType.MIRV, 150, 50, 10);
    executeTicks(game, 6);
    expect(me.units(UnitType.MIRV)).toHaveLength(3);
    expect(me.gold()).toBeLessThan(70_000_000n);
  });

  test("launches no more than the loaded slots", async () => {
    await start(true);
    loadedSilo(20, 50, 2);
    setGold(10_000_000_000n);
    build(UnitType.MIRV, 150, 50, 10);
    executeTicks(game, 6);
    expect(me.units(UnitType.MIRV)).toHaveLength(2);
  });

  test("spreads a big send over ticks", async () => {
    await start(true);
    loadedSilo(20, 50, 12);
    setGold(100_000_000_000n);
    build(UnitType.MIRV, 150, 50, 12);
    executeTicks(game, 3);
    expect(me.units(UnitType.MIRV).length).toBeLessThan(12);
    executeTicks(game, 4);
    expect(me.units(UnitType.MIRV)).toHaveLength(12);
  });

  test("survives a snapshot while some have yet to launch", async () => {
    await start(true);
    loadedSilo(20, 50, 12);
    setGold(100_000_000_000n);
    build(UnitType.MIRV, 150, 50, 12);
    executeTicks(game, 3);
    const launched = me.units(UnitType.MIRV).length;
    expect(launched).toBeGreaterThan(0);
    expect(launched).toBeLessThan(12);
    await expectSnapshotRoundTrip(game, "big_plains");
  });

  test("each MIRV of a send aims at its own tiles", async () => {
    await start(true);
    loadedSilo(20, 50, 2);
    setGold(10_000_000_000n);
    build(UnitType.MIRV, 150, 50, 2);
    let targets: number[] = [];
    for (let i = 0; i < 400 && targets.length === 0; i++) {
      game.executeNextTick();
      targets = me
        .units(UnitType.MIRVWarhead)
        .map((w) => w.targetTile() as number);
    }
    // Both always aim one warhead at the clicked tile itself.
    expect(targets.length).toBeGreaterThan(4);
    expect(new Set(targets).size).toBeGreaterThan(targets.length / 2 + 1);
  });
});

describe("Silos in bulk", () => {
  test("every slot that is done loads on the same tick", async () => {
    await start(true);
    const silo = me.buildUnit(UnitType.MissileSilo, game.ref(20, 50), {});
    game.addExecution(new MissileSiloExecution(silo));
    silo.increaseLevel(200);
    expect(silo.missileTimerQueue()).toHaveLength(200);
    executeTicks(game, game.config().SiloCooldown() - 1);
    expect(silo.missileTimerQueue()).toHaveLength(200);
    executeTicks(game, 3);
    expect(silo.missileTimerQueue()).toHaveLength(0);
  });

  test("a salvo on one tile still destroys everything in range", async () => {
    await start(true);
    loadedSilo(20, 50, 50);
    const city = enemy.buildUnit(UnitType.City, game.ref(150, 50), {});
    setGold(1_000_000_000n);
    build(UnitType.AtomBomb, 150, 50, 50);
    executeTicks(game, 3);
    expect(me.units(UnitType.AtomBomb)).toHaveLength(50);
    executeTicks(game, 200);
    expect(me.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(city.isActive()).toBe(false);
    expect(game.hasOwner(game.ref(150, 50))).toBe(false);
  });
});

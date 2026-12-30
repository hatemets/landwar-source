/**
 * Worst ticks of the bulk actions high-gold games allow: a salvo of MIRVs, a
 * fleet of warships, thousands of levels bought at once, big silos reloading.
 *
 * Usage: pnpm exec tsx tests/perf/BulkActionsPerf.ts [scenario ...]
 */
import {
  Difficulty,
  GameMapSize,
  GameMapType,
  GameMode,
  GameType,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfig } from "@openfront/engine-api/Schemas";
import { loadTerrainMap } from "@openfront/engine-lib/game/TerrainMapLoader";
import { EngineConfig } from "@openfront/engine/configuration/EngineConfig";
import { ConstructionExecution } from "@openfront/engine/execution/ConstructionExecution";
import { Executor } from "@openfront/engine/execution/ExecutionManager";
import { MaxUpgradeExecution } from "@openfront/engine/execution/MaxUpgradeExecution";
import { MissileSiloExecution } from "@openfront/engine/execution/MissileSiloExecution";
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { createGame } from "@openfront/engine/game/GameImpl";
import { GameRunner } from "@openfront/engine/GameRunner";
import { loadMapFiles } from "@openfront/shared/GameMapLoader";
import path from "path";
import { fileURLToPath } from "url";
import { NodeGameMapLoader } from "./fullgame/NodeGameMapLoader";
import { TickStats } from "./fullgame/Profiler";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const RICH = 1_000_000_000_000n;

interface World {
  game: Game;
  me: Player;
  enemy: Player;
  run(ticks: number): TickStats;
}

/** World map, west half owned by me, east half by the enemy. */
async function world(): Promise<World> {
  const gameConfig: GameConfig = {
    gameMap: GameMapType.World,
    gameMapSize: GameMapSize.Normal,
    gameMode: GameMode.FFA,
    gameType: GameType.Public,
    difficulty: Difficulty.Medium,
    nations: "disabled",
    donateGold: false,
    donateTroops: false,
    bots: 0,
    infiniteGold: false,
    infiniteTroops: false,
    instantBuild: true,
    randomSpawn: false,
    goldMultiplier: 500,
  };
  const config = new EngineConfig(gameConfig, false);
  const terrain = await loadTerrainMap(
    await loadMapFiles(
      new NodeGameMapLoader(path.join(ROOT, "resources/maps")),
      gameConfig.gameMap,
      gameConfig.gameMapSize,
    ),
  );
  const game = createGame(
    ["me", "enemy"].map((n) => new PlayerInfo(n, PlayerType.Human, n, n)),
    [],
    terrain.gameMap,
    terrain.miniGameMap,
    config,
    terrain.teamGameSpawnAreas,
  );
  const runner = new GameRunner(
    game,
    new Executor(game, "bulk-perf", undefined),
    (gu) => {
      if ("errMsg" in gu) throw new Error(`${gu.errMsg}\n${gu.stack}`);
    },
  );
  runner.init();
  const me = game.player("me");
  const enemy = game.player("enemy");
  game.forEachTile((t) => {
    if (!game.isLand(t) || game.isImpassable(t)) return;
    (game.x(t) < game.width() / 2 ? me : enemy).conquer(t);
  });
  let turnNumber = 0;
  const run = (ticks: number) => {
    const stats = new TickStats();
    for (let i = 0; i < ticks; i++) {
      runner.addTurn({ turnNumber: turnNumber++, intents: [] });
      const start = performance.now();
      runner.executeNextTick();
      stats.record(game.ticks(), performance.now() - start);
    }
    return stats;
  };
  while (game.inSpawnPhase()) run(1);
  // Out of spawn immunity.
  run(100);
  me.addGold(RICH);
  enemy.addGold(RICH);
  return { game, me, enemy, run };
}

function landTile(w: World, owner: Player, nth: number): number {
  const tiles = landTiles.get(owner) ?? [];
  if (tiles.length === 0) {
    w.game.forEachTile((t) => {
      if (w.game.owner(t) === owner && !w.game.isShore(t)) tiles.push(t);
    });
    landTiles.set(owner, tiles);
  }
  return tiles[Math.floor((tiles.length * (nth + 0.5)) / 50)];
}
const landTiles = new Map<Player, number[]>();

function silo(w: World, nth: number, level: number) {
  const s = w.me.buildUnit(UnitType.MissileSilo, landTile(w, w.me, nth), {});
  s.placeAtLevel(level);
  w.game.addExecution(new MissileSiloExecution(s));
}

function sam(w: World, nth: number, level: number) {
  const s = w.enemy.buildUnit(
    UnitType.SAMLauncher,
    landTile(w, w.enemy, nth),
    {},
  );
  s.placeAtLevel(level);
  w.game.addExecution(new SAMLauncherExecution(w.enemy, null, s));
}

function report(name: string, stats: TickStats) {
  const s = stats.summarize(80);
  console.log(
    `${name.padEnd(34)} mean ${s.meanMs.toFixed(1)}ms  p95 ${s.p95Ms.toFixed(1)}ms  ` +
      `max ${s.maxMs.toFixed(1)}ms  over 80ms: ${s.overBudget}/${s.count}`,
  );
}

const scenarios: Record<string, (w: World) => void> = {
  mirv1: (w) => mirvs(w, 1, 0),
  mirv40: (w) => mirvs(w, 40, 0),
  mirv50: (w) => mirvs(w, 50, 0),
  mirv40sams: (w) => mirvs(w, 40, 40),
  hydros500: (w) => {
    for (let i = 0; i < 5; i++) silo(w, i * 9, 100);
    for (let i = 0; i < 20; i++) sam(w, i * 2, 20);
    w.game.addExecution(
      new ConstructionExecution(
        w.me,
        UnitType.HydrogenBomb,
        landTile(w, w.enemy, 25),
        true,
        500,
      ),
    );
    report("500 hydrogen bombs, 20 SAMs", w.run(400));
  },
  warships500: (w) => {
    const g = w.game;
    let port = -1;
    g.forEachTile((t) => {
      if (port < 0 && g.owner(t) === w.me && g.isOceanShore(t)) port = t;
    });
    w.me.buildUnit(UnitType.Port, port, {});
    const water = g.neighbors(port).find((n) => g.isWater(n))!;
    w.game.addExecution(
      new ConstructionExecution(w.me, UnitType.Warship, water, undefined, 500),
    );
    report("500 warships", w.run(300));
    console.log(`  ${w.me.units(UnitType.Warship).length} warships afloat`);
  },
  levels: (w) => {
    for (let i = 0; i < 4; i++) {
      silo(w, i * 3, 1);
      sam(w, i * 3, 1);
    }
    w.game.addExecution(new MaxUpgradeExecution(w.me, [UnitType.MissileSilo]));
    w.game.addExecution(
      new MaxUpgradeExecution(w.enemy, [UnitType.SAMLauncher]),
    );
    report("10k silo + 10k SAM levels", w.run(200));
    const ready = w.me
      .units(UnitType.MissileSilo)
      .reduce((a, s) => a + s.level() - s.missileTimerQueue().length, 0);
    console.log(`  ${ready} silo slots loaded after 200 ticks`);
  },
};

function mirvs(w: World, count: number, sams: number) {
  silo(w, 10, count);
  for (let i = 0; i < sams; i++) sam(w, i, 20);
  w.game.addExecution(
    new ConstructionExecution(
      w.me,
      UnitType.MIRV,
      landTile(w, w.enemy, 25),
      undefined,
      count,
    ),
  );
  report(`${count} MIRVs, ${sams} SAMs`, w.run(600));
  console.log(
    `  enemy tiles left ${w.enemy.numTilesOwned()}, launched ${w.game.mirvsLaunched()}`,
  );
}

const wanted = process.argv.slice(2);
for (const [name, fn] of Object.entries(scenarios)) {
  if (wanted.length > 0 && !wanted.includes(name)) continue;
  landTiles.clear();
  fn(await world());
}
process.exit(0);

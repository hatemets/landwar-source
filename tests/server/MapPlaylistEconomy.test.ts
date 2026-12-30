import {
  maps,
  Duos,
  GameMapType,
  GameMode,
  HumansVsNations,
  Quads,
  Trios,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfigSchema } from "@openfront/engine-api/Schemas";
import { GOLD_MODES } from "@openfront/shared/GoldModes";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ECONOMY_ROTATION,
  MapPlaylist,
  NUKE_WARS_EVERY,
  NUKE_WARS_MAPS,
  PRIME_TIME_MAPS,
} from "../../src/server/MapPlaylist";

vi.mock("../../src/server/MapLandTiles", () => ({
  getMapLandTiles: async () => 1_000_000,
}));

afterEach(() => {
  vi.restoreAllMocks();
});

// Every public game plays one of the gold modes.
describe("MapPlaylist economy rotation", () => {
  it("plays every gold mode once with missiles and once without", () => {
    const modes = (noMissiles: boolean) =>
      ECONOMY_ROTATION.filter((p) => (p.noMissiles === true) === noMissiles)
        .map((p) => p.goldMultiplier)
        .sort((a, b) => a - b);
    expect(modes(true)).toEqual([...GOLD_MODES]);
    expect(modes(false)).toEqual([...GOLD_MODES]);
  });

  it.each(["ffa", "team", "special", "goldrush"] as const)(
    "gives every %s game a gold mode, shown in the lobby, and plays them all",
    async (type) => {
      const playlist = new MapPlaylist();
      const seen = new Set<number>();
      for (let i = 0; i < 60; i++) {
        const config = await playlist.gameConfig(type);
        expect(GameConfigSchema.safeParse(config).success).toBe(true);
        expect(GOLD_MODES).toContain(config.goldMultiplier);
        expect(config.publicGameModifiers?.goldMultiplier).toBe(
          config.goldMultiplier,
        );
        seen.add(config.goldMultiplier!);
      }
      expect(seen.size).toBe(GOLD_MODES.length);
    },
  );

  it("plays prime time on the lowest gold mode", async () => {
    const config = await new MapPlaylist().primeTimeConfig();
    expect(config.goldMultiplier).toBe(GOLD_MODES[0]);
    expect(config.publicGameModifiers?.goldMultiplier).toBe(GOLD_MODES[0]);
  });

  it("gives special games a modifier besides the gold mode", async () => {
    const playlist = new MapPlaylist();
    for (let i = 0; i < 100; i++) {
      const { publicGameModifiers } = await playlist.gameConfig("special");
      const others = Object.entries(publicGameModifiers!).filter(
        ([key, value]) => key !== "goldMultiplier" && value !== undefined,
      );
      expect(others.length).toBeGreaterThan(0);
    }
  });

  it("plays big real-world maps, and one game in five is a nuke war", async () => {
    const playlist = new MapPlaylist();
    let realWorld = 0;
    let nukeWars = 0;
    const n = 300;
    for (let i = 0; i < n; i++) {
      const { gameMap } = await playlist.gameConfig("ffa");
      if (PRIME_TIME_MAPS.includes(gameMap as GameMapType)) realWorld++;
      if (NUKE_WARS_MAPS.includes(gameMap as GameMapType)) nukeWars++;
    }
    expect(nukeWars / n).toBe(1 / NUKE_WARS_EVERY);
    expect(realWorld / n).toBeGreaterThan(0.6);
  });

  it("makes a nuke war two teams with every missile and each gold mode in turn", async () => {
    const playlist = new MapPlaylist();
    for (let i = 0; i < NUKE_WARS_EVERY - 1; i++) {
      const config = await playlist.gameConfig("ffa");
      expect(NUKE_WARS_MAPS).not.toContain(config.gameMap as GameMapType);
    }
    const war = await playlist.gameConfig("ffa");
    expect(GameConfigSchema.safeParse(war).success).toBe(true);
    expect(NUKE_WARS_MAPS).toContain(war.gameMap);
    expect(war.gameMode).toBe(GameMode.Team);
    expect(war.playerTeams).toBe(2);
    // Lobby fillers play as nations, so nations must not be disabled.
    expect(war.nations).toBe("default");
    expect(war.maxPlayers! % 2).toBe(0);
    expect(war.startingGold).toBe(10_000_000);
    expect(war.goldMultiplier).toBe(GOLD_MODES[0]);
    expect(war.publicGameModifiers?.isNukesDisabled).toBeUndefined();
    expect(war.disabledUnits).toEqual([UnitType.Reactor]);
  });

  it("keeps reactors off in nine special games in ten", async () => {
    const playlist = new MapPlaylist();
    let withReactors = 0;
    const n = 400;
    for (let i = 0; i < n; i++) {
      const config = await playlist.gameConfig("special");
      if (!config.disabledUnits?.includes(UnitType.Reactor)) withReactors++;
    }
    expect(withReactors).toBeGreaterThan(0);
    expect(withReactors / n).toBeLessThan(0.2);
  });

  it("gives ffa lobbies each preset in turn", async () => {
    const playlist = new MapPlaylist();
    const configs = [];
    while (configs.length < ECONOMY_ROTATION.length) {
      const config = await playlist.gameConfig("ffa");
      if (!NUKE_WARS_MAPS.includes(config.gameMap as GameMapType))
        configs.push(config);
    }
    for (const [i, preset] of ECONOMY_ROTATION.entries()) {
      const config = configs[i]!;
      expect(GameConfigSchema.safeParse(config).success).toBe(true);
      expect(config.startingGold).toBe(preset.startingGold);
      expect(config.goldMultiplier).toBe(preset.goldMultiplier);
      expect(config.publicGameModifiers?.startingGold).toBe(
        preset.startingGold,
      );
      expect(config.publicGameModifiers?.goldMultiplier).toBe(
        preset.goldMultiplier,
      );
      expect(config.publicGameModifiers?.isNukesDisabled).toBe(
        preset.noMissiles ? true : undefined,
      );
      if (preset.noMissiles) {
        expect(config.disabledUnits).toEqual(
          expect.arrayContaining([
            UnitType.MissileSilo,
            UnitType.AtomBomb,
            UnitType.HydrogenBomb,
            UnitType.MIRV,
            UnitType.SAMLauncher,
          ]),
        );
      } else {
        expect(config.disabledUnits).toEqual([UnitType.Reactor]);
      }
    }
  });

  it("gives the first two lobbies of a queue one game with missiles and one without", async () => {
    const playlist = new MapPlaylist();
    const first = await playlist.gameConfig("ffa");
    const second = await playlist.gameConfig("ffa");
    expect(first.publicGameModifiers?.isNukesDisabled).toBe(true);
    expect(second.publicGameModifiers?.isNukesDisabled).toBeUndefined();
  });

  it("keeps the ffa and team queues on their own turns", async () => {
    const playlist = new MapPlaylist();
    await playlist.gameConfig("ffa");
    const team = await playlist.gameConfig("team");
    expect(team.gameMode).toBe(GameMode.Team);
    expect(team.startingGold).toBe(ECONOMY_ROTATION[0]!.startingGold);
  });
});

describe("MapPlaylist team and special mix", () => {
  it("rolls mostly small squads, rarely two sides", async () => {
    const playlist = new MapPlaylist();
    const counts = new Map<unknown, number>();
    const n = 400;
    for (let i = 0; i < n; i++) {
      const { playerTeams } = await playlist.gameConfig("team");
      counts.set(playerTeams, (counts.get(playerTeams) ?? 0) + 1);
    }
    const squads =
      (counts.get(Duos) ?? 0) +
      (counts.get(Trios) ?? 0) +
      (counts.get(Quads) ?? 0);
    const twoSides = (counts.get(2) ?? 0) + (counts.get(HumansVsNations) ?? 0);
    expect(squads / n).toBeGreaterThan(0.5);
    expect(twoSides / n).toBeLessThan(0.2);
  });

  it("makes most special games free for all", async () => {
    const playlist = new MapPlaylist();
    let ffa = 0;
    const n = 300;
    for (let i = 0; i < n; i++) {
      if ((await playlist.gameConfig("special")).gameMode === GameMode.FFA) {
        ffa++;
      }
    }
    expect(ffa / n).toBeGreaterThan(0.7);
  });

  // A team queue that only holds the given map.
  function teamQueueOf(map: GameMapType): MapPlaylist {
    const playlist = new MapPlaylist();
    playlist.setWeights(
      Object.fromEntries(
        maps.map((m) => [m.type, { teamWeight: m.type === map ? 1 : 0 }]),
      ),
    );
    return playlist;
  }

  it("keeps missiles in team games on two-side maps", async () => {
    const twoSide = maps.find((m) => m.specialTeamCount === 2)!.type;
    const playlist = teamQueueOf(twoSide);
    for (let i = 0; i < ECONOMY_ROTATION.length; i++) {
      const config = await playlist.gameConfig("team");
      expect(config.gameMap).toBe(twoSide);
      expect(config.publicGameModifiers?.isNukesDisabled).toBeUndefined();
      expect(config.disabledUnits).toEqual([UnitType.Reactor]);
    }
  });
});

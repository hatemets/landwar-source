import {
  GameMapType,
  GameMode,
  GameType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameConfigSchema } from "@openfront/engine-api/Schemas";
import { describe, expect, it, vi } from "vitest";
import {
  ECONOMY_ROTATION,
  MapPlaylist,
  NUKE_WARS_EVERY,
  NUKE_WARS_MAPS,
  PRIME_TIME_MAPS,
} from "../../src/server/MapPlaylist";

vi.mock("../../src/server/MapLandTiles", () => ({
  getMapLandTiles: async () => 4_000_000,
}));

// The server-run lobbies in the Join Lobby list.
describe("MapPlaylist open lobbies", () => {
  it("is a small free for all on a real-world map, or a nuke war", async () => {
    const playlist = new MapPlaylist();
    for (let i = 0; i < 30; i++) {
      const config = await playlist.openLobbyConfig();
      expect(GameConfigSchema.safeParse(config).success).toBe(true);
      expect(config.gameType).toBe(GameType.Public);
      if (i % NUKE_WARS_EVERY === NUKE_WARS_EVERY - 1) {
        expect(NUKE_WARS_MAPS).toContain(config.gameMap as GameMapType);
        expect(config.gameMode).toBe(GameMode.Team);
      } else {
        expect(config.gameMode).toBe(GameMode.FFA);
        expect(PRIME_TIME_MAPS).toContain(config.gameMap as GameMapType);
      }
      expect(config.publicGameModifiers?.goldMultiplier).toBe(
        config.goldMultiplier,
      );
      expect(config.publicGameModifiers?.startingGold).toBe(
        config.startingGold,
      );
      expect(config.maxPlayers).toBeGreaterThanOrEqual(10);
      expect(config.maxPlayers).toBeLessThanOrEqual(20);
    }
  });

  it("steps through the economy rotation between nuke wars", async () => {
    const playlist = new MapPlaylist();
    const configs = [];
    while (configs.length < ECONOMY_ROTATION.length) {
      const config = await playlist.openLobbyConfig();
      if (!NUKE_WARS_MAPS.includes(config.gameMap as GameMapType))
        configs.push(config);
    }
    for (const [i, economy] of ECONOMY_ROTATION.entries()) {
      const config = configs[i]!;
      expect(config.startingGold).toBe(economy.startingGold);
      expect(config.goldMultiplier).toBe(economy.goldMultiplier);
      if (economy.noMissiles) {
        expect(config.publicGameModifiers?.isNukesDisabled).toBe(true);
        expect(config.disabledUnits).toContain(UnitType.MissileSilo);
        expect(config.disabledUnits).toContain(UnitType.AtomBomb);
      } else {
        expect(config.publicGameModifiers?.isNukesDisabled).toBeUndefined();
        expect(config.disabledUnits).toEqual([UnitType.Reactor]);
      }
    }
  });

  it("uses each real-world map once before it repeats one", async () => {
    const playlist = new MapPlaylist();
    const maps = new Set();
    while (maps.size < PRIME_TIME_MAPS.length) {
      const { gameMap } = await playlist.openLobbyConfig();
      if (NUKE_WARS_MAPS.includes(gameMap as GameMapType)) continue;
      expect(maps.has(gameMap)).toBe(false);
      maps.add(gameMap);
    }
  });
});

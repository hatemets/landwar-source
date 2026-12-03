// @vitest-environment jsdom
import { PlayerType } from "@openfront/engine-api/game/GameTypes";
import { beforeEach, describe, expect, it } from "vitest";
import { getSpawnTiles } from "../../packages/engine/src/execution/Util";
import {
  isNewPlayer,
  markPlayerHasAttacked,
  pickSpawnTile,
} from "../../src/client/AutoSpawn";
import { playerInfo, setup } from "../util/Setup";

describe("AutoSpawn", () => {
  beforeEach(() => localStorage.clear());

  it("counts a browser as new until its first attack", () => {
    expect(isNewPlayer()).toBe(true);
    markPlayerHasAttacked();
    expect(isNewPlayer()).toBe(false);
  });

  it("picks a free spot where the whole spawn fits, away from others", async () => {
    const game = await setup("big_plains");
    const other = game.addPlayer(playerInfo("other", PlayerType.Human));
    const taken = game.ref(10, 10);
    getSpawnTiles(game, taken, false).forEach((t) => other.conquer(t));

    let seed = 0.1;
    const random = () => (seed = (seed * 997.13 + 0.317) % 1);
    const tile = pickSpawnTile(game, [taken], random);

    expect(tile).not.toBeNull();
    expect(getSpawnTiles(game, tile!, true)).not.toBeNull();
    expect(game.manhattanDist(taken, tile!)).toBeGreaterThan(50);
  });

  it("gives up when no land is free", async () => {
    const game = await setup("big_plains");
    expect(
      pickSpawnTile({ ...stub(game), isLand: () => false }, [], Math.random),
    ).toBeNull();
  });
});

function stub(game: Awaited<ReturnType<typeof setup>>) {
  return {
    width: () => game.width(),
    height: () => game.height(),
    ref: (x: number, y: number) => game.ref(x, y),
    isValidCoord: (x: number, y: number) => game.isValidCoord(x, y),
    isLand: () => true,
    isImpassable: () => false,
    hasOwner: () => false,
    manhattanDist: () => 0,
  };
}

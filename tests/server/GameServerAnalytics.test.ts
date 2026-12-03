import { GameType } from "@openfront/engine-api/game/GameTypes";
import { describe, expect, it, vi } from "vitest";
import { trackServer } from "../../src/server/Analytics";
import { makeClient, makeGame, startGame } from "../util/GameServerHarness";

vi.mock("../../src/server/Analytics", () => ({ trackServer: vi.fn() }));

describe("GameServer analytics", () => {
  it("sends match_started once per match, not once per player", () => {
    const game = makeGame({ config: { gameType: GameType.Private } });
    game.joinClient(makeClient());
    game.joinClient(makeClient());
    startGame(game);
    game.start();

    expect(trackServer).toHaveBeenCalledTimes(1);
    expect(trackServer).toHaveBeenCalledWith(
      "server",
      "match_started",
      expect.objectContaining({ game_type: GameType.Private, player_count: 2 }),
    );
  });
});

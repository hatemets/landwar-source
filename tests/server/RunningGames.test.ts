import { describe, expect, it } from "vitest";
import { GameManager } from "../../src/server/GameManager";
import {
  cid,
  makeClient,
  mockLogger,
  mockWsOf,
  startGame,
} from "../util/GameServerHarness";

// infra/vm/deploy.sh waits for this count to reach 0 before it restarts the
// server, so it counts only started games that a player is still in.
describe("GameManager.runningGames", () => {
  it("counts started games with a connected player, not lobbies or empty games", () => {
    const manager = new GameManager(mockLogger());
    const lobby = manager.createGame(cid("lobby"), undefined)!;
    lobby.joinClient(makeClient());

    const running = manager.createGame(cid("run"), undefined)!;
    running.joinClient(makeClient());
    startGame(running);

    const abandoned = manager.createGame(cid("gone"), undefined)!;
    const left = makeClient();
    abandoned.joinClient(left);
    startGame(abandoned);
    expect(manager.runningGames()).toBe(2);

    void mockWsOf(left).trigger("close");
    expect(manager.runningGames()).toBe(1);
  });
});

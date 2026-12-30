import { GameType } from "@openfront/engine-api/game/GameTypes";
import express from "express";
import http from "http";
import type { AddressInfo } from "net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/server/db", () => ({ db: () => ({ db: {} }) }));
vi.mock("../../src/server/GameStore", () => ({
  loadGameRecord: async () => null,
}));
vi.mock("../../src/server/RenderHtml", () => ({
  getAppShellContent: async () => "<html><head></head><body></body></html>",
  setHtmlNoCacheHeaders: (res: express.Response) => {
    res.setHeader("Content-Type", "text/html");
  },
}));
vi.mock("../../src/server/SeoMeta", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveShellPath: async () => shellPath,
}));

import { registerGamePreviewRoute } from "../../src/server/GamePreviewRoute";
import { GameServer } from "../../src/server/GameServer";
import { registerLobbyInfoRoute } from "../../src/server/LobbyInfoRoute";
import { makeClient, mockLogger } from "../util/GameServerHarness";
import { testGameConfig } from "../util/Wire";

const GAME_ID = "AbCdEfGh";
const HOST_PID = "11111111-1111-4111-8111-111111111111";

// Null makes the preview route fall back to raw JSON.
let shellPath: string | null = "index.html";

function makeLobby(
  config: Parameters<typeof testGameConfig>[0],
  publicGameType?: "ffa",
) {
  const game = new GameServer({
    id: GAME_ID,
    log: mockLogger(),
    createdAt: Date.now(),
    gameConfig: testGameConfig(config),
    creatorPersistentID: HOST_PID,
    publicGameType,
  });
  // The player joins first, so the host is not simply the first seat.
  game.joinClient(makeClient({ username: "StreamerGuy", clanTag: "STR" }));
  const host = makeClient({
    persistentID: HOST_PID,
    username: "TheHost",
    clanTag: "HST",
  });
  game.joinClient(host);
  return { game, host };
}

describe("lobby info for people who have not joined", () => {
  let server: http.Server;
  let base: string;
  let game: GameServer | null;

  beforeEach(async () => {
    game = null;
    shellPath = "index.html";
    const app = express();
    const gm = { game: () => game } as never;
    const log = mockLogger();
    registerLobbyInfoRoute({ app, gm, log });
    registerGamePreviewRoute({ app, gm, workerId: 0, log, baseDir: "/" });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const info = () => fetch(`${base}/api/game/${GAME_ID}`);
  const page = async () => {
    const res = await fetch(`${base}/game/${GAME_ID}`);
    expect(res.status).toBe(200);
    return res.text();
  };

  it("404s an unknown game", async () => {
    expect((await info()).status).toBe(404);
  });

  it("shows a public lobby's settings but no player, filler or host", async () => {
    ({ game } = makeLobby(
      { gameType: GameType.Public, maxPlayers: 15 },
      "ffa",
    ));
    const seats = game!.gameInfo();
    expect(seats.fillers?.length).toBeGreaterThan(0);

    const body = await (await info()).json();
    expect(body.gameID).toBe(GAME_ID);
    expect(body.gameConfig.gameType).toBe(GameType.Public);
    for (const key of ["clients", "fillers", "lobbyCreatorClientID"]) {
      expect(body).not.toHaveProperty(key);
    }
    const text = JSON.stringify(body);
    for (const seat of seats.clients!) {
      expect(text).not.toContain(seat.username);
      expect(text).not.toContain(seat.clientID);
    }
  });

  it("names only the host of a private lobby", async () => {
    const lobby = makeLobby({ gameType: GameType.Private });
    game = lobby.game;
    const body = await (await info()).json();
    expect(body.lobbyCreatorClientID).toBe(lobby.host.clientID);
    expect(body.clients).toEqual([
      { clientID: lobby.host.clientID, username: "TheHost", clanTag: "HST" },
    ]);
  });

  it("names nobody when the lobby hides names", async () => {
    ({ game } = makeLobby({
      gameType: GameType.Private,
      anonymizeNames: true,
    }));
    const body = await (await info()).json();
    expect(body).not.toHaveProperty("clients");
    expect(body).not.toHaveProperty("lobbyCreatorClientID");
  });

  it("still shows the roster to people in the lobby", () => {
    const names = makeLobby({ gameType: GameType.Private })
      .game.gameInfo()
      .clients!.map((c) => c.username);
    expect(names.sort()).toEqual(["StreamerGuy", "TheHost"]);
  });

  it("credits the link preview to the host, not the first to join", async () => {
    ({ game } = makeLobby({ gameType: GameType.Private }));
    const html = await page();
    expect(html).toContain("TheHost");
    expect(html).not.toContain("StreamerGuy");
  });

  it("keeps the roster out of the preview's JSON fallback", async () => {
    shellPath = null;
    ({ game } = makeLobby({ gameType: GameType.Public }));
    const text = await page();
    expect(JSON.parse(text).gameID).toBe(GAME_ID);
    expect(text).not.toContain("StreamerGuy");
    expect(text).not.toContain("TheHost");
  });
});

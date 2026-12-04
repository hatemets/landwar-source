import { GameType } from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { EventBus } from "@openfront/shared/EventBus";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../src/client/hud/layers/WinModal";
import type { WinModal } from "../../src/client/hud/layers/WinModal";
import type { GameView } from "../../src/client/view";

vi.mock("../../src/client/Utils", () => ({
  translateText: vi.fn((key: string) => key),
  renderDuration: vi.fn((seconds: number) => `${Math.floor(seconds)}s`),
  textDirection: vi.fn(() => "ltr"),
  getTranslatedPlayerTeamLabel: vi.fn((team: string | null) => team ?? ""),
  homeHref: vi.fn(() => "/"),
  copyToClipboard: vi.fn(async () => {}),
  showToast: vi.fn(),
}));

vi.mock("../../src/client/Analytics", () => ({ track: vi.fn() }));

import { track } from "../../src/client/Analytics";
import { parsePlayAgain, pickNextLobby } from "../../src/client/PlayAgain";

function makeGame(gameConfig: Record<string, unknown>, replay = false) {
  return {
    myPlayer: () => ({
      isAlive: () => false,
      hasSpawned: () => true,
      deathPosition: () => null,
      team: () => null,
      clientID: () => "me",
    }),
    gameID: () => "AbCd1234",
    ticks: () => 1200,
    inSpawnPhase: () => false,
    isFullStateTick: () => false,
    elapsedGameSeconds: () => 96.7,
    updatesSinceLastTick: () => ({
      [GameUpdateType.Win]: [
        { winner: ["player", "someone"], allPlayersStats: {} },
      ],
    }),
    playerByClientID: () => ({
      isPlayer: () => true,
      clientID: () => "someone",
      displayName: () => "Someone",
    }),
    players: () => [],
    config: () => ({
      isReplay: () => replay,
      gameConfig: () => gameConfig,
    }),
  } as unknown as GameView;
}

const SOLO_CONFIG = {
  gameMap: "World",
  gameMapSize: "Normal",
  gameType: GameType.Singleplayer,
  gameMode: "Free For All",
  difficulty: "Easy",
  bots: 400,
  nations: "default",
  infiniteGold: false,
  infiniteTroops: false,
  instantBuild: false,
  randomSpawn: false,
  donateGold: false,
  donateTroops: false,
  disabledUnits: [],
};

describe("WinModal play again", () => {
  let modal: WinModal | undefined;

  async function setup(game: GameView): Promise<WinModal> {
    modal = document.createElement("win-modal") as WinModal;
    modal.game = game;
    modal.eventBus = new EventBus();
    document.body.appendChild(modal);
    modal.tick();
    await modal.updateComplete;
    return modal;
  }

  const button = () =>
    modal!.querySelector<HTMLButtonElement>("[data-win-action='play-again']");

  afterEach(() => {
    modal?.remove();
    modal = undefined;
    vi.clearAllMocks();
  });

  it("offers a public game the next lobby", async () => {
    await setup(makeGame({ gameType: GameType.Public }));
    expect(button()).not.toBeNull();
  });

  it("offers a solo game a new game with the same settings", async () => {
    await setup(makeGame(SOLO_CONFIG));
    expect(button()).not.toBeNull();
  });

  it.each([
    ["a private lobby", { gameType: GameType.Private }, false],
    ["the tutorial", { ...SOLO_CONFIG, tutorial: true }, false],
    ["a scenario map", { ...SOLO_CONFIG, gameMap: "Custom" }, false],
    ["a replay", SOLO_CONFIG, true],
  ])("does not offer it for %s", async (_name, config, replay) => {
    await setup(makeGame(config, replay));
    expect(button()).toBeNull();
  });

  it("does not show twice for ranked, which has its own requeue", async () => {
    await setup(makeGame({ gameType: GameType.Public, rankedType: "1v1" }));
    expect(button()).toBeNull();
    expect(modal!.querySelector("[data-win-action='requeue']")).not.toBeNull();
  });

  it("counts the death once, with the game time", async () => {
    await setup(makeGame({ gameType: GameType.Public }));
    expect(track).toHaveBeenCalledWith("player_died", {
      game_type: GameType.Public,
      ranked: false,
      seconds: 120,
    });
  });
});

describe("parsePlayAgain", () => {
  it("reads a public request", () => {
    expect(parsePlayAgain("public", null)).toEqual({ kind: "public" });
  });

  it("reads a solo request with its settings", () => {
    const got = parsePlayAgain("solo", JSON.stringify(SOLO_CONFIG));
    expect(got?.kind).toBe("solo");
    expect(got?.kind === "solo" && got.config.gameMap).toBe("World");
  });

  it.each([
    ["solo", null],
    ["solo", "{not json"],
    ["solo", JSON.stringify({ gameMap: "Nowhere" })],
    ["ranked", null],
  ])("refuses %s with %s", (kind, config) => {
    expect(parsePlayAgain(kind, config)).toBeNull();
  });
});

describe("pickNextLobby", () => {
  const lobby = (
    gameID: string,
    numClients: number,
    startsAt?: number,
    maxPlayers?: number,
  ) =>
    ({
      gameID,
      numClients,
      startsAt,
      publicGameType: "ffa",
      gameConfig: maxPlayers === undefined ? undefined : { maxPlayers },
    }) as never;

  it("prefers the earliest start, then the fullest lobby", () => {
    const games = {
      ffa: [lobby("a", 9), lobby("b", 1, 5000), lobby("c", 2, 3000)],
      team: [lobby("d", 12)],
    };
    expect(pickNextLobby({ games } as never)?.gameID).toBe("c");
    expect(
      pickNextLobby({
        games: { ffa: [lobby("a", 9)], team: [lobby("d", 12)] },
      } as never)?.gameID,
    ).toBe("d");
  });

  it("skips full and hosted lobbies", () => {
    const games = {
      ffa: [lobby("full", 10, 1000, 10)],
      hosted: [lobby("hosted", 3, 500)],
    };
    expect(pickNextLobby({ games } as never)).toBeNull();
    expect(pickNextLobby(null)).toBeNull();
  });
});

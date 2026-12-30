import { render } from "lit";
import type { MockInstance } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The desktop bridge is absent in a browser and in jsdom. Mocking the module
// lets each test state which shell it is running in, which is the only thing
// the invite button is gated on.

const alertMocks = vi.hoisted(() => ({
  construct: vi.fn(),
  play: vi.fn(),
}));

vi.mock("howler", () => ({
  Howl: class {
    constructor(options: unknown) {
      alertMocks.construct(options);
    }

    play() {
      return alertMocks.play();
    }
  },
}));

import {
  Difficulty,
  GameMapType,
  GameMode,
  GameType,
} from "@openfront/engine-api/game/GameTypes";
import { ClientEnv } from "../../src/client/ClientEnv";
import { JoinLobbyModal } from "../../src/client/JoinLobbyModal";
import { UserSettings } from "../../src/client/UserSettings";
import { translateText } from "../../src/client/Utils";

function resetUserSettingsState() {
  localStorage.clear();
  const statics = UserSettings as unknown as {
    cache: Map<string, string | null>;
    playerId: string | null;
  };
  statics.cache.clear();
  statics.playerId = null;
}

describe("JoinLobbyModal lobby start alert default", () => {
  beforeEach(() => {
    resetUserSettingsState();
    alertMocks.construct.mockReset();
    alertMocks.play.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function trackingModal() {
    const modal = new JoinLobbyModal();
    (modal as any).startLobbyUpdates = vi.fn();
    return modal;
  }

  function bellButton(modal: JoinLobbyModal): HTMLButtonElement {
    const container = document.createElement("div");
    render((modal as any).gameStartAlert.renderBell(), container);
    return container.querySelector("button")!;
  }

  function showMessageEvents(spy: MockInstance<Window["dispatchEvent"]>) {
    return spy.mock.calls.filter(([event]) => event.type === "show-message");
  }

  it("keeps the existing off default without preloading", () => {
    const modal = trackingModal();

    (modal as any).startTrackingLobby("first");

    expect(bellButton(modal).getAttribute("aria-pressed")).toBe("false");
    expect(alertMocks.construct).not.toHaveBeenCalled();
  });

  it("auto-arms and preloads without showing the manual-arm toast", () => {
    new UserSettings().setLobbyStartAlerts(true);
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const modal = trackingModal();

    (modal as any).startTrackingLobby("first");

    expect(bellButton(modal).getAttribute("aria-pressed")).toBe("true");
    expect(alertMocks.construct).toHaveBeenCalledOnce();
    expect(showMessageEvents(dispatchSpy)).toHaveLength(0);
  });

  it("keeps bell overrides local to one lobby", () => {
    new UserSettings().setLobbyStartAlerts(true);
    const modal = trackingModal();
    (modal as any).startTrackingLobby("first");

    bellButton(modal).click();
    expect(bellButton(modal).getAttribute("aria-pressed")).toBe("false");
    expect(new UserSettings().lobbyStartAlerts()).toBe(true);

    (modal as any).startTrackingLobby("second");
    expect(bellButton(modal).getAttribute("aria-pressed")).toBe("true");
  });

  it("still plays the chime when notification permission is denied", () => {
    new UserSettings().setLobbyStartAlerts(true);
    const modal = trackingModal();
    (modal as any).startTrackingLobby("first");
    (modal as any).currentLobbyId = "first";
    vi.stubGlobal("Notification", { permission: "denied" });

    (modal as any).gameStartAlert.handleGameStarting();

    expect(alertMocks.play).toHaveBeenCalledOnce();
  });
});

describe("JoinLobbyModal server time offset", () => {
  let nowMs = 0;

  beforeEach(() => {
    vi.spyOn(Date, "now").mockImplementation(() => nowMs);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("updates serverTimeOffset from lobby serverTime", () => {
    const modal = new JoinLobbyModal();
    (modal as any).syncCountdownTimer = vi.fn();

    nowMs = 220_000;
    (modal as any).updateFromLobby({
      gameID: "g1",
      serverTime: 200_000,
      startsAt: 230_000,
      clients: [],
    });

    expect((modal as any).serverTimeOffset).toBe(-20_000);
    expect((modal as any).lobbyStartAt).toBe(230_000);
  });

  it("counts down to a listed lobby's auto-start when it has no countdown", () => {
    const modal = new JoinLobbyModal();
    (modal as any).syncCountdownTimer = vi.fn();
    nowMs = 220_000;
    (modal as any).updateFromLobby({
      gameID: "g1",
      serverTime: 220_000,
      autoStartAt: 300_000,
      clients: [],
    });
    expect((modal as any).lobbyStartAt).toBe(300_000);

    // An armed countdown wins over the listing deadline.
    (modal as any).updateFromLobby({
      gameID: "g1",
      serverTime: 220_000,
      startsAt: 250_000,
      autoStartAt: 300_000,
      clients: [],
    });
    expect((modal as any).lobbyStartAt).toBe(250_000);
  });

  it("does not trigger join timeout early when local clock is ahead", () => {
    const modal = new JoinLobbyModal();
    const closeSpy = vi
      .spyOn(modal, "closeAndLeave")
      .mockImplementation(() => undefined);
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");

    (modal as any).isModalOpen = true;
    (modal as any).isConnecting = true;
    (modal as any).handledJoinTimeout = false;

    // Local clock is +60s ahead of server clock.
    nowMs = 160_000;
    (modal as any).lobbyStartAt = 105_000;
    (modal as any).serverTimeOffset = -60_000;

    (modal as any).checkForJoinTimeout();

    expect(closeSpy).not.toHaveBeenCalled();
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect((modal as any).handledJoinTimeout).toBe(false);
  });

  it("triggers join timeout once adjusted server time reaches lobbyStartAt", () => {
    const modal = new JoinLobbyModal();
    const closeSpy = vi
      .spyOn(modal, "closeAndLeave")
      .mockImplementation(() => undefined);
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");

    (modal as any).isModalOpen = true;
    (modal as any).isConnecting = true;
    (modal as any).handledJoinTimeout = false;
    (modal as any).lobbyStartAt = 105_000;
    (modal as any).serverTimeOffset = -60_000;

    nowMs = 165_000;
    (modal as any).checkForJoinTimeout();

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect((modal as any).handledJoinTimeout).toBe(true);
  });
});

describe("JoinLobbyModal spectate link", () => {
  // A spectate URL is the same lobby link with ?spectate: it must reach the
  // server as a spectator join, and fall through to the archive once the game
  // is over exactly as the play link does.
  const modalWith = (exists: boolean, archived: string) => {
    const modal = new JoinLobbyModal();
    (modal as any).startTrackingLobby = vi.fn();
    (modal as any).resetTrackingState = vi.fn();
    (modal as any).showMessage = vi.fn();
    (modal as any).checkActiveLobby = vi.fn().mockResolvedValue(exists);
    (modal as any).checkArchivedGame = vi.fn().mockResolvedValue(archived);
    return modal;
  };

  it("joins a live lobby as a spectator", async () => {
    const modal = modalWith(true, "not_found");
    await (modal as any).handleUrlJoin("AbCd1234", true);
    expect((modal as any).checkActiveLobby).toHaveBeenCalledWith(
      "AbCd1234",
      true,
    );
    expect((modal as any).checkArchivedGame).not.toHaveBeenCalled();
  });

  it("joins as a player without the flag", async () => {
    const modal = modalWith(true, "not_found");
    await (modal as any).handleUrlJoin("AbCd1234");
    expect((modal as any).checkActiveLobby).toHaveBeenCalledWith(
      "AbCd1234",
      false,
    );
  });

  it("becomes the replay once the game is over", async () => {
    const modal = modalWith(false, "success");
    await (modal as any).handleUrlJoin("AbCd1234", true);
    expect((modal as any).checkArchivedGame).toHaveBeenCalledWith("AbCd1234");
    expect((modal as any).showMessage).not.toHaveBeenCalled();
  });
});

describe("JoinLobbyModal map preview", () => {
  const PREVIEW = "[data-test-map-preview]";
  const SETTINGS = "[data-test-lobby-settings]";

  function renderConfig(config: Record<string, unknown>): HTMLElement {
    const modal = new JoinLobbyModal();
    Object.assign(modal, { isConnecting: false });
    (modal as unknown as { gameConfig: unknown }).gameConfig = {
      gameMap: GameMapType.World,
      gameType: GameType.Private,
      gameMode: GameMode.FFA,
      difficulty: Difficulty.Easy,
      disabledUnits: [],
      ...config,
    };
    const container = document.createElement("div");
    render(
      (
        modal as unknown as {
          renderGameConfig(players: number, nations: number): unknown;
        }
      ).renderGameConfig(3, 70) as never,
      container,
    );
    return container;
  }

  it("shows the thumbnail of the lobby's map", () => {
    const image = renderConfig({
      gameMap: GameMapType.Africa,
    }).querySelector<HTMLImageElement>(`${PREVIEW} img`);

    expect(image?.getAttribute("src")).toContain("maps/africa/thumbnail.webp");
  });

  // The preview used to be an 80px square with object-cover, which cropped
  // every non-square map (World showed only its central half). It must show
  // the whole map, so it scales to fit instead of filling a fixed box.
  it("fits the whole map instead of cropping it to a fixed square", () => {
    const classes =
      renderConfig({}).querySelector(`${PREVIEW} img`)?.getAttribute("class") ??
      "";

    expect(classes).toContain("object-contain");
    expect(classes).not.toContain("object-cover");
  });

  it("hides itself when the thumbnail fails to load", () => {
    const preview = renderConfig({}).querySelector<HTMLElement>(PREVIEW)!;

    preview.querySelector("img")!.dispatchEvent(new Event("error"));

    expect(preview.style.display).toBe("none");
  });

  it("keeps disabled units beside settings when no other settings are notable", () => {
    const container = renderConfig({
      disabledUnits: ["Missile Silo", "MIRV"],
      bots: 400,
    });
    const units = container.querySelector(`${SETTINGS} [data-disabled-units]`);
    expect(units?.querySelectorAll("button")).toHaveLength(2);
    expect(units?.querySelector("button")?.getAttribute("aria-label")).toBe(
      translateText("unit_type.missile_silo"),
    );
    expect(units?.querySelector("of-icon")?.getAttribute("name")).toBe(
      "missile-silo",
    );
    const rows = container.querySelectorAll(`${SETTINGS} tbody tr`);
    expect(
      Array.from(rows, (row) => row.querySelector("td")?.textContent?.trim()),
    ).toEqual(["3", "70"]);
    expect(container.querySelectorAll("[data-disabled-units]")).toHaveLength(1);
  });

  it("updates the last two settings when players switch seats, without duplicating custom nations", () => {
    const modal = new JoinLobbyModal();
    const container = document.createElement("div");
    const counts = (spectator: boolean) => {
      Object.assign(modal, {
        currentLobbyId: "test",
        isConnecting: false,
        players: [{ clientID: "one" }, { clientID: "two", spectator }],
        gameConfig: {
          gameMap: GameMapType.World,
          gameMode: GameMode.FFA,
          gameType: GameType.Private,
          bots: 400,
          difficulty: Difficulty.Easy,
          nations: 12,
          disabledUnits: [],
        },
      });
      render(modal.render(), container);
      return Array.from(
        container.querySelectorAll(`${SETTINGS} tbody tr`),
        (row) =>
          Array.from(row.querySelectorAll("th, td"), (cell) =>
            cell.textContent?.trim(),
          ),
      );
    };
    expect(counts(false)).toEqual([
      [translateText("host_modal.players"), "2"],
      [translateText("host_modal.nation_players"), "12"],
    ]);
    expect(counts(true)).toEqual([
      [translateText("host_modal.players"), "1"],
      [translateText("host_modal.nation_players"), "12"],
    ]);
  });

  it("does not list a unit that is off by default", () => {
    const hidden = renderConfig({ disabledUnits: ["Reactor"], bots: 400 });
    expect(hidden.querySelector("[data-disabled-units]")).toBeNull();

    const mixed = renderConfig({ disabledUnits: ["Reactor", "MIRV"] });
    expect(mixed.querySelectorAll("[data-disabled-units] button")).toHaveLength(
      1,
    );
  });

  it("lists each notable setting as one table row next to the preview", () => {
    const rows = (config: Record<string, unknown>) =>
      renderConfig(config).querySelectorAll(`${SETTINGS} tbody tr`).length;

    expect(rows({ infiniteGold: true, instantBuild: true })).toBe(rows({}) + 2);
  });
});

describe("JoinLobbyModal checkActiveLobby resilience", () => {
  beforeEach(() => {
    ClientEnv.reset();
    (window as any).BOOTSTRAP_CONFIG = {
      gameEnv: "prod",
      numWorkers: 1,
      turnstileSiteKey: "x",
      jwtAudience: "openfront.io",
      instanceId: "test",
      gitCommit: "test",
      serverHost: "blue.openfront.io",
    };
  });

  afterEach(() => {
    delete (window as any).BOOTSTRAP_CONFIG;
    ClientEnv.reset();
    vi.restoreAllMocks();
  });

  it("returns false instead of throwing when /exists fetch throws", async () => {
    const modal = new JoinLobbyModal();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/exists")) {
        throw new TypeError("Failed to fetch");
      }
      return new Response(JSON.stringify({ servers: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const result = await (modal as any).checkActiveLobby("AbCd1234");
    expect(result).toBe(false);
  });

  it("returns false instead of throwing when resolving the server throws", async () => {
    ClientEnv.reset();
    const modal = new JoinLobbyModal();
    (window as any).BOOTSTRAP_CONFIG = {
      gameEnv: "prod",
      turnstileSiteKey: "x",
      jwtAudience: "openfront.io",
      instanceId: "test",
      gitCommit: "test",
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ servers: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const gameHttpBaseSpy = vi
      .spyOn(ClientEnv, "gameHttpBase")
      .mockImplementation(() => {
        throw new Error("server resolution failed");
      });

    const result = await (modal as any).checkActiveLobby("AbCd1234");
    expect(result).toBe(false);
    expect(gameHttpBaseSpy).toHaveBeenCalledWith("AbCd1234");
  });

  it("falls through to checkArchivedGame when /exists fetch throws during handleUrlJoin", async () => {
    const modal = new JoinLobbyModal();
    (modal as any).startTrackingLobby = vi.fn();
    (modal as any).checkArchivedGame = vi.fn().mockResolvedValue("success");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/exists")) {
        throw new TypeError("Failed to fetch");
      }
      return new Response(JSON.stringify({ servers: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await (modal as any).handleUrlJoin("AbCd1234");
    expect((modal as any).checkArchivedGame).toHaveBeenCalledWith("AbCd1234");
  });
});

describe("JoinLobbyModal opened from a lobby card", () => {
  const PREVIEW = "[data-test-map-preview]";
  const SPINNER = "conquest-globe";
  const LOBBY = "ABCD1234";

  // What a public lobby card hands over: the config and a head count, but no
  // roster of names.
  const cardInfo = (numClients: number) => ({
    gameID: LOBBY,
    numClients,
    startsAt: Date.now() + 30_000,
    gameConfig: {
      gameMap: GameMapType.Africa,
      gameType: GameType.Public,
      gameMode: GameMode.FFA,
      difficulty: Difficulty.Easy,
      maxPlayers: 20,
      disabledUnits: [],
      infiniteGold: true,
    },
  });

  function openedModal(info?: ReturnType<typeof cardInfo>) {
    const modal = new JoinLobbyModal();
    const m = modal as any;
    m.startLobbyUpdates = vi.fn();
    m.loadNationCount = vi.fn();
    m.startTrackingLobby(LOBBY, info);
    return m;
  }

  function renderBody(m: any): HTMLElement {
    const container = document.createElement("div");
    render(m.renderBody() as never, container);
    return container;
  }

  it("shows the map and settings straight away, with a spinner for the players", () => {
    const body = renderBody(openedModal(cardInfo(7)));

    expect(body.querySelector(`${PREVIEW} img`)?.getAttribute("src")).toContain(
      "maps/africa/thumbnail.webp",
    );
    expect(body.querySelector(SPINNER)).not.toBeNull();
  });

  it("shows the card's player count instead of 0", () => {
    const body = renderBody(openedModal(cardInfo(7)));

    expect(body.textContent).toContain("7 / 20");
  });

  it("keeps the full spinner when there is no card, as in a URL join", () => {
    const body = renderBody(openedModal());

    expect(body.querySelector(PREVIEW)).toBeNull();
    expect(body.querySelector(SPINNER)).not.toBeNull();
  });

  it("counts seats from the roster, not the card, once the roster arrives", () => {
    const m = openedModal(cardInfo(7));

    m.isConnecting = false;
    m.updateFromLobby({
      ...cardInfo(7),
      clients: [
        { clientID: "c1", username: "Alice" },
        { clientID: "c2", username: "Bob" },
        { clientID: "c3", username: "Watcher", spectator: true },
      ],
    });
    const body = renderBody(m);

    expect(body.textContent).toContain("2 / 20");
    expect(body.querySelector(SPINNER)).toBeNull();
  });

  // A host-set numeric nation count is only "non-default" relative to the map's
  // nation list. Until that loads, no Nations tag may be shown.
  it("shows no false Nations tag while the map's nation count is unknown", () => {
    const info = cardInfo(7);
    (info.gameConfig as any).nations = 5;
    const m = openedModal(info);

    expect(m.nationCount).toBeNull();
    expect(renderBody(m).textContent).not.toContain(
      translateText("game_settings.nations"),
    );
  });

  it("shows the Nations tag once the count is known and differs", () => {
    const info = cardInfo(7);
    (info.gameConfig as any).nations = 5;
    const m = openedModal(info);

    m.nationCount = 40;

    expect(renderBody(m).textContent).toContain(
      translateText("game_settings.nations"),
    );
  });

  it("does not carry a card's count into the next lobby", () => {
    const m = openedModal(cardInfo(7));

    m.startTrackingLobby("EFGH5678");

    expect(m.previewPlayerCount).toBeNull();
  });
});

describe("JoinLobbyModal bot match offer", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function offer(modal: JoinLobbyModal, secondsRemaining: number | null) {
    const container = document.createElement("div");
    render((modal as any).renderBotOffer(secondsRemaining), container);
    return container.querySelector("[data-bot-offer]");
  }

  function publicLobby(overrides: Record<string, unknown> = {}) {
    vi.useFakeTimers();
    const modal = new JoinLobbyModal();
    (modal as any).startLobbyUpdates = vi.fn();
    (modal as any).startTrackingLobby("g1");
    (modal as any).isConnecting = false;
    (modal as any).gameConfig = {
      gameType: GameType.Public,
      gameMap: GameMapType.World,
      gameMapSize: "Normal",
      ...overrides,
    };
    return modal;
  }

  it("appears only after the player has waited a while", () => {
    const modal = publicLobby();
    expect(offer(modal, null)).toBeNull();
    vi.advanceTimersByTime(30_000);
    expect(offer(modal, null)).not.toBeNull();
    expect(offer(modal, 120)).not.toBeNull();
  });

  it("is not offered when the game starts soon", () => {
    const modal = publicLobby();
    vi.advanceTimersByTime(30_000);
    expect(offer(modal, 20)).toBeNull();
  });

  it("is only for public lobbies on a stock map", () => {
    for (const overrides of [
      { gameType: GameType.Private },
      { gameMap: "Custom" },
    ]) {
      const modal = publicLobby(overrides);
      vi.advanceTimersByTime(30_000);
      expect(offer(modal, null)).toBeNull();
      vi.useRealTimers();
    }
  });

  it("is withdrawn when the player leaves the lobby", () => {
    const modal = publicLobby();
    vi.advanceTimersByTime(30_000);
    (modal as any).resetTrackingState();
    (modal as any).isConnecting = false;
    expect(offer(modal, null)).toBeNull();
  });
});

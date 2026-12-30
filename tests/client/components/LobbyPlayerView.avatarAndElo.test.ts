import { GameMode } from "@openfront/engine-api/game/GameTypes";
import type { ClientInfo } from "@openfront/shared/WireSchemas";
import { beforeEach, describe, expect, it } from "vitest";
import "../../../src/client/components/LobbyPlayerView";
import type { LobbyTeamView } from "../../../src/client/components/LobbyPlayerView";
import { UserSettings } from "../../../src/client/UserSettings";
import { translateText } from "../../../src/client/Utils";

const eloLabel = () => translateText("leaderboard_modal.elo");

function client(
  clientID: string,
  overrides: Partial<ClientInfo> = {},
): ClientInfo {
  return {
    clientID,
    username: clientID,
    clanTag: null,
    ...overrides,
  };
}

async function mount(
  props: Partial<LobbyTeamView> & { clients: ClientInfo[] },
): Promise<LobbyTeamView> {
  const view = document.createElement("lobby-player-view") as LobbyTeamView;
  view.gameMode = GameMode.FFA;
  Object.assign(view, props);
  document.body.append(view);
  await view.updateComplete;
  return view;
}

describe("lobby player avatar and FFA ELO", () => {
  beforeEach(() => {
    localStorage.clear();
    (
      UserSettings as unknown as { cache: Map<string, string | null> }
    ).cache.clear();
    document.body.replaceChildren();
  });

  it("renders user avatar left of the name and ELO after the name when present", async () => {
    const view = await mount({
      chipLayout: true,
      currentClientID: "me",
      clients: [
        client("me", {
          username: "Silver Osprey 38",
          avatarUrl: "https://example.com/osprey.png",
          ffaElo: 1245,
        }),
        client("luca", {
          username: "Luca",
          avatarUrl: "https://example.com/luca.png",
          ffaElo: 0,
        }),
        client("night", {
          username: "night459",
        }),
      ],
    });

    const rows = Array.from(view.querySelectorAll(".lobby-chips > li"));
    expect(rows).toHaveLength(3);
    expect(view.querySelectorAll(".current-player")).toHaveLength(1);
    expect(rows[0].querySelector(".current-player")).not.toBeNull();

    // Row 0: image avatar + name + ELO, ordered avatar -> name -> ELO
    const row0Img = rows[0].querySelector<HTMLImageElement>(
      "img.lobby-player-avatar__img",
    );
    expect(row0Img?.getAttribute("src")).toBe("https://example.com/osprey.png");
    expect(row0Img?.getAttribute("referrerpolicy")).toBe("no-referrer");
    const row0Elo = rows[0].querySelector("[data-player-elo]");
    expect(row0Elo?.textContent?.trim()).toBe(`1245 ${eloLabel()}`);

    const row0Text = rows[0].textContent ?? "";
    expect(row0Text.indexOf("Silver Osprey 38")).toBeLessThan(
      row0Text.indexOf(`1245 ${eloLabel()}`),
    );

    const row0Children = Array.from(
      rows[0].querySelector(".player-tag > span")?.children ?? [],
    );
    expect(row0Children[0]?.classList.contains("lobby-player-avatar")).toBe(
      true,
    );
    expect(row0Children[1]?.textContent?.trim()).toBe("Silver Osprey 38");
    expect(
      row0Children[row0Children.length - 1]?.hasAttribute("data-player-elo"),
    ).toBe(true);

    // Row 1: 0 ELO still renders because ffaElo exists
    expect(
      rows[1].querySelector("[data-player-elo]")?.textContent?.trim(),
    ).toBe(`0 ${eloLabel()}`);

    // Row 2: no avatarUrl -> fallback icon; no ffaElo -> nothing rendered
    expect(rows[2].querySelector("img.lobby-player-avatar__img")).toBeNull();
    expect(
      rows[2].querySelector(".lobby-player-avatar--fallback svg"),
    ).not.toBeNull();
    expect(rows[2].querySelector("[data-player-elo]")).toBeNull();
  });

  it("falls back to the default avatar icon on invalid URL or image load error", async () => {
    const view = await mount({
      chipLayout: true,
      clients: [
        client("xss", { avatarUrl: "javascript:alert(1)" }),
        client("broken", { avatarUrl: "https://example.com/missing.png" }),
      ],
    });

    const rows = Array.from(view.querySelectorAll(".lobby-chips > li"));
    expect(rows[0].querySelector("img.lobby-player-avatar__img")).toBeNull();
    expect(
      rows[0].querySelector(".lobby-player-avatar--fallback"),
    ).not.toBeNull();

    const brokenImg = rows[1].querySelector<HTMLImageElement>(
      "img.lobby-player-avatar__img",
    );
    expect(brokenImg).not.toBeNull();
    brokenImg!.dispatchEvent(new Event("error"));
    await view.updateComplete;

    expect(rows[1].querySelector("img.lobby-player-avatar__img")).toBeNull();
    expect(
      rows[1].querySelector(".lobby-player-avatar--fallback"),
    ).not.toBeNull();
  });

  it("renders avatars and ELOs in team mode as well", async () => {
    const view = await mount({
      gameMode: GameMode.Team,
      teamCount: 2,
      clients: [
        client("alice", {
          avatarUrl: "https://example.com/alice.png",
          ffaElo: 1110,
        }),
        client("bob"),
      ],
    });

    expect(
      view.querySelectorAll(
        'img.lobby-player-avatar__img[src="https://example.com/alice.png"]',
      ),
    ).toHaveLength(2);
    expect(view.querySelectorAll("[data-player-elo]")).toHaveLength(2);
    expect(view.querySelector("[data-player-elo]")?.textContent?.trim()).toBe(
      `1110 ${eloLabel()}`,
    );
  });

  it("withholds avatarUrl and ffaElo for other players when anonymousNames is enabled locally", async () => {
    new UserSettings().toggleRandomName();
    const view = await mount({
      chipLayout: true,
      currentClientID: "me",
      clients: [
        client("me", {
          avatarUrl: "https://example.com/me.png",
          ffaElo: 1400,
        }),
        client("other", {
          avatarUrl: "https://example.com/other.png",
          ffaElo: 1300,
        }),
      ],
    });

    const rows = Array.from(view.querySelectorAll(".lobby-chips > li"));
    expect(
      rows[0]
        .querySelector("img.lobby-player-avatar__img")
        ?.getAttribute("src"),
    ).toBe("https://example.com/me.png");
    expect(
      rows[0].querySelector("[data-player-elo]")?.textContent?.trim(),
    ).toBe(`1400 ${eloLabel()}`);

    expect(rows[1].querySelector("img.lobby-player-avatar__img")).toBeNull();
    expect(rows[1].querySelector("[data-player-elo]")).toBeNull();
  });
});

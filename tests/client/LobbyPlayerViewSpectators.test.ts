import { GameMode } from "@openfront/engine-api/game/GameTypes";
import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { ClientInfo } from "@openfront/shared/WireSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../src/client/components/LobbyPlayerView";
import type { LobbyTeamView } from "../../src/client/components/LobbyPlayerView";
import { UserSettings } from "../../src/client/UserSettings";

// Host controls on a spectator's lobby name tag.

const getUserMe = vi.hoisted(() =>
  vi.fn<() => Promise<UserMeResponse | false>>(async () => false),
);
vi.mock("../../src/client/Api", () => ({ getUserMe }));

const client = (id: string, extra: Partial<ClientInfo> = {}): ClientInfo => ({
  clientID: id,
  username: id,
  clanTag: null,
  ...extra,
});

async function mount(
  clients: ClientInfo[],
  props: Partial<LobbyTeamView> = {},
) {
  const view = document.createElement("lobby-player-view") as LobbyTeamView;
  view.gameMode = GameMode.FFA;
  Object.assign(view, { clients, ...props });
  document.body.append(view);
  await view.updateComplete;
  await new Promise((r) => setTimeout(r, 0));
  await view.updateComplete;
  return view;
}

const tagOf = (view: LobbyTeamView, name: string) =>
  Array.from(view.querySelectorAll<HTMLElement>(".player-tag")).find((t) =>
    t.textContent?.includes(name),
  )!;

describe("spectator chip controls", () => {
  beforeEach(() => {
    vi.spyOn(UserSettings.prototype, "anonymousNames").mockReturnValue(false);
  });
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders the reveal toggle and invokes onToggleNameReveal for a spectator", async () => {
    const onToggleNameReveal = vi.fn();
    const view = await mount(
      [client("host"), client("caster", { spectator: true })],
      {
        lobbyCreatorClientID: "host",
        currentClientID: "host",
        anonymizeNames: true,
        onToggleNameReveal,
      },
    );
    const tag = tagOf(view, "caster");
    const revealBtn = Array.from(tag.querySelectorAll("button")).find(
      (btn) => btn.getAttribute("aria-pressed") !== null,
    );
    expect(revealBtn).toBeDefined();
    revealBtn!.click();
    expect(onToggleNameReveal).toHaveBeenCalledWith("caster");
  });

  it("renders the kick button and invokes onKickPlayer for a non-host spectator", async () => {
    const onKickPlayer = vi.fn();
    const view = await mount(
      [client("host"), client("caster", { spectator: true })],
      {
        lobbyCreatorClientID: "host",
        currentClientID: "host",
        onKickPlayer,
      },
    );
    const tag = tagOf(view, "caster");
    const kickBtn = tag.querySelector<HTMLButtonElement>(".remove-player-btn");
    expect(kickBtn).not.toBeNull();
    kickBtn!.click();
    expect(onKickPlayer).toHaveBeenCalledWith("caster");
  });

  it("renders friend badge on a friend spectator", async () => {
    const view = await mount(
      [client("host"), client("buddy", { spectator: true })],
      {
        lobbyCreatorClientID: "host",
        currentClientID: "host",
        myFriends: ["buddy"],
      },
    );
    const tag = tagOf(view, "buddy");
    expect(tag.querySelector(".lobby-friend-badge")).not.toBeNull();
  });

  it("renders (Host) badge without kick button when the creator is spectating", async () => {
    const onKickPlayer = vi.fn();
    const view = await mount(
      [client("host", { spectator: true }), client("player")],
      {
        lobbyCreatorClientID: "host",
        currentClientID: "host",
        onKickPlayer,
      },
    );
    const hostTag = tagOf(view, "host");
    const hostBadge = hostTag.querySelector(".host-badge");
    expect(hostBadge).not.toBeNull();
    expect(hostBadge!.textContent).toMatch(/^\(.+\)$/);
    expect(hostTag.querySelector(".remove-player-btn")).toBeNull();
  });
});

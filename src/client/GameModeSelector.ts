import { GameMapType, GameType } from "@openfront/engine-api/game/GameTypes";
import { assetUrl } from "@openfront/shared/AssetUrls";
import { nextPrimeTime } from "@openfront/shared/PrimeTime";
import { PublicGameInfo, PublicGames } from "@openfront/shared/WireSchemas";
import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { track } from "./Analytics";
import { lobbyCard, mapAspectRatios } from "./components/LobbyCard";
import { MAP_REGIONS, mapRegions, type MapRegion } from "./globe/MapRegions";
import type { HostLobbyModal } from "./HostLobbyModal";
import { showInGameAlert } from "./InGameModal";
import type { JoinLobbyModal } from "./JoinLobbyModal";
import { whenModalLoaded } from "./LazyModals";
import { PublicLobbySocket } from "./LobbySocket";
import { JoinLobbyEvent } from "./Main";
import { pickNextLobby } from "./PlayAgain";
import {
  backendUnreachableConfirmed,
  isPinnedToAVersion,
  MANUAL_RETRY_COOLDOWN_MS,
  manualRetryAvailable,
  refreshServerList,
  retryServerList,
  type BackendReachabilityDetail,
} from "./ServerList";
import type { SinglePlayerModal } from "./SinglePlayerModal";
import { UsernameInput } from "./UsernameInput";
import {
  calculateServerTimeOffset,
  getGameModeLabel,
  getSecondsUntilServerTimestamp,
  reloadForUpdate,
  renderDuration,
  showToast,
  translateText,
} from "./Utils";
import { isReplayShellHost } from "./VersionedReplay";

/**
 * THE REACHABILITY RULE (OPE-439). Stated once, here; every other call site
 * in this feature points back at this comment rather than restating it.
 *
 * The backend-reachability signal is the health of ONE thing: the server-list
 * API (`/cluster.json`), as observed by ServerList's heartbeat. It is not a
 * general "is the internet up" light, and in particular it says nothing about
 * whether any given GAME server is up.
 *
 * So it may gate exactly one category of action: the ones that cannot even
 * begin without that API answering first, because nothing has yet told the
 * client which server to talk to.
 *
 *   GATED (API-dependent): creating/hosting a lobby, entering matchmaking,
 *   opening the join-by-code modal. Each has to resolve a server for
 *   something the client has heard nothing about, so a dead list API really
 *   does mean the click cannot work. These dim, and refuse with
 *   reportMultiplayerRefusal.
 *
 *   NOT GATED (socket-sourced): anything whose target arrived over a live
 *   game-server socket -- every card in the public lobby feed, in both the
 *   homepage selector and the detailed browser -- and every join that reaches
 *   Main's funnel. The card's very existence is proof that the game server
 *   behind it is up and talking to us, which is the only liveness that join
 *   needs.
 *
 * ---
 *
 * Whether multiplayer should be available given what we know about the
 * backend.
 *
 * The parameter is ServerList.backendUnreachableConfirmed(), NOT the raw
 * backendReachable(), and the difference is load-bearing. That accessor is
 * already false for the two states this must never gate:
 *
 *   - before the first attempt settles. A page is in that state for its first
 *     few hundred milliseconds, and gating there would lock every player out
 *     of multiplayer on every load over a suspicion we have not tested yet.
 *   - after a single missed heartbeat. The cached list is still serving and
 *     the next request would very likely have worked; taking the game away
 *     for a retry interval over one blip is worse than the blip.
 *
 * It is also false when the API answered with anything short of a 5xx -- a
 * 404 for a site with no list is a reachable backend.
 */
export function multiplayerAllowedForBackend(backendOutage: boolean): boolean {
  return !backendOutage;
}

/**
 * Tells the player why a multiplayer action was refused, and acts as the
 * retry it tells them to make.
 *
 * An unreachable backend would otherwise refuse in complete silence, which
 * reads as a broken button, so the player gets a transient message. The
 * refused click also PROBES: the web has no retry button, so without this the
 * only way out of the gated state is the heartbeat's own next beat -- which
 * backs off to as much as RETRY_MAX_MS once an outage has run a while. So the
 * click the player makes IS the retry, and the message is true.
 *
 * Throttled by ServerList.manualRetryAvailable(): nothing while an attempt is
 * already out, nothing for MANUAL_RETRY_COOLDOWN_MS after the last one.
 * Nothing is rendered from the result: a successful probe flips the
 * reachability signal, which is what un-dims the buttons.
 */
export function reportMultiplayerRefusal(backendOutage: boolean): void {
  if (backendOutage) {
    if (manualRetryAvailable()) {
      retryServerList().catch((err: unknown) => {
        // retryServerList never rejects; belt and braces, so a change there
        // cannot surface as an unhandled rejection from a click handler.
        console.warn("server list retry from a refused click failed", err);
      });
    }
    showToast(translateText("common.backend_unreachable"), "red");
  }
}

/**
 * Whether the multiplayer gate applies to a given join at all. Single-player
 * runs entirely in-client and a replay simulates from an archived record, so
 * neither needs a session, an up-to-date build, or a backend that is up.
 * getTurnstileToken in Main.ts exempts the same pair, and calls this so the
 * two cannot drift. Exported for tests and kept free of component state.
 */
export function joinIsGateable(lobby: JoinLobbyEvent): boolean {
  return (
    lobby.gameStartInfo?.config.gameType !== GameType.Singleplayer &&
    lobby.gameRecord === undefined
  );
}

@customElement("game-mode-selector")
export class GameModeSelector extends LitElement {
  @state() private lobbies: PublicGames | null = null;
  @state() private inputValid: boolean = true;
  // The DEBOUNCED outage signal, not the raw per-attempt one: see
  // multiplayerAllowedForBackend for why one missed heartbeat must not dim
  // these buttons.
  @state() private backendOutage = false;
  // The upcoming list shows only lobbies in the selected region.
  @state() private regionFilter: MapRegion | null = null;
  private serverTimeOffset: number = 0;
  private countdownTimer: number | null = null;

  // True from join-lobby until leave-lobby: the player is waiting in (or
  // loading into) a lobby. This socket is NOT scoped to the homepage — Main.ts
  // only stops it when a game actually starts (prestart/join), so it is still
  // listening during the whole lobby wait.
  private inLobby = false;
  // Whether Main wants the feed open at all (false from game start until the
  // player is back at the menu). Kept apart from the socket's own state so a
  // session change can close and reopen the feed without forgetting that.
  private feedWanted = false;
  // The socket ran out of fast attempts and is only re-dialing slowly;
  // cleared by the next start() or snapshot.
  @state() private feedGaveUp = false;
  // Held for the same cooldown as the other Retry affordances, on this
  // component's own clock: refreshServerList fires a real request per press
  // (past its 1s floor), so this is what stops a player leaning on it.
  @state() private retryCoolingDown = false;
  private retryCooldownTimer: number | undefined;
  // A Retry press is waiting on the server list.
  @state() private retryPending = false;
  // An update/drain signal arrived during a lobby wait; prompt on leave-lobby.
  private updateDeferred = false;

  private lobbySocket = new PublicLobbySocket(
    (lobbies) => this.handleLobbiesUpdate(lobbies),
    {
      onUpdateAvailable: () => this.handleUpdateAvailable(),
      onGaveUp: () => {
        // Nothing is loading any more, and cards from a feed that has died
        // are lobbies the player cannot join.
        this.feedGaveUp = true;
        this.lobbies = null;
      },
    },
  );

  private handleUpdateAvailable() {
    // A versioned replay shell is pinned to the archived game's build on
    // purpose (VersionedReplay.ts), but its baked-in serverHost points at a
    // live deployment running a newer build — so the lobby socket's commit
    // compare (or a drain signal) fires on every load. "Update" is
    // meaningless here, and reloading re-serves the same immutable shell,
    // which would loop the prompt forever.
    if (isReplayShellHost(window.location.hostname)) return;
    // A page pinned under /v/<commit>/ is on that build because the game it
    // opened runs there (redirectToGameVersion), and its build's servers are
    // draining by definition -- so the lobby feed's drain signal fires on
    // every load. Reloading would strip the pin, land on latest, and be
    // re-pinned straight back: the same loop as the replay shell, closed the
    // same way. Leaving to the menu goes to the version-free root anyway.
    if (isPinnedToAVersion()) return;
    // A blocking reload prompt during a lobby wait would eject the player
    // from a lobby the draining deployment deliberately lets finish — and a
    // private lobby's members are all pinned to the same deployment, so they
    // would all be prompted out at once. Defer until they leave the lobby;
    // if the game starts instead, Main.ts stops this socket, and every exit
    // from a started game is a full navigation that picks up the new shell
    // anyway.
    if (this.inLobby) {
      this.updateDeferred = true;
      return;
    }
    void showInGameAlert(translateText("update_available.message")).then(() => {
      reloadForUpdate();
    });
  }

  createRenderRoot() {
    return this;
  }

  // Silent backstop; the buttons are already disabled while input is invalid.
  private validateUsername(): boolean {
    const usernameInput = document.querySelector(
      "username-input",
    ) as UsernameInput | null;
    return usernameInput ? usernameInput.canPlay() : true;
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener(
      "username-validity-change",
      this.handleValidityChange,
    );
    this.start();
    // Repaint countdowns between lobby-feed updates.
    this.countdownTimer ??= window.setInterval(
      () => this.requestUpdate(),
      1000,
    );
    // Seeded here: the heartbeat's first attempts often settle before this
    // element exists (it is started in Main's initialize, we are rendered by
    // <play-page> later), so the event alone would miss them.
    this.backendOutage = backendUnreachableConfirmed();
    document.addEventListener(
      "backend-reachability",
      this.onBackendReachability,
    );
    document.addEventListener("join-lobby", this.onJoinLobby);
    document.addEventListener("leave-lobby", this.onLeaveLobby);
    // Pick up the current value in case username-input validated before us.
    const usernameInput = document.querySelector(
      "username-input",
    ) as UsernameInput | null;
    if (usernameInput) {
      this.inputValid = usernameInput.canPlay();
    }
  }

  disconnectedCallback() {
    this.stop();
    if (this.countdownTimer !== null) {
      window.clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
    window.clearTimeout(this.retryCooldownTimer);
    this.retryCoolingDown = false;
    window.removeEventListener(
      "username-validity-change",
      this.handleValidityChange,
    );
    document.removeEventListener(
      "backend-reachability",
      this.onBackendReachability,
    );
    document.removeEventListener("join-lobby", this.onJoinLobby);
    document.removeEventListener("leave-lobby", this.onLeaveLobby);
    super.disconnectedCallback();
  }

  /** Main cancelled the join before it reached a lobby. */
  public resetJoinState(): void {
    this.inLobby = false;
  }

  /** Main refused the join (username gate): no lobby was entered. */
  // "Play again" after a public game (PlayAgain.ts): join the best lobby once
  // the list arrives. It expires, so a slow list cannot pull the player into
  // a lobby long after they started looking at the menu.
  private joinNextLobbyUntil = 0;
  private static readonly JOIN_NEXT_LOBBY_WAIT_MS = 15_000;

  public joinNextPublicLobby(): void {
    this.joinNextLobbyUntil =
      Date.now() + GameModeSelector.JOIN_NEXT_LOBBY_WAIT_MS;
    this.tryJoinNextLobby();
  }

  private tryJoinNextLobby(): void {
    if (this.joinNextLobbyUntil === 0) return;
    if (Date.now() > this.joinNextLobbyUntil || this.inLobby) {
      this.joinNextLobbyUntil = 0;
      return;
    }
    const lobby = pickNextLobby(this.lobbies);
    if (lobby === null) return;
    this.joinNextLobbyUntil = 0;
    this.validateAndJoin(lobby);
  }

  public releaseRefusedJoin(_gameID?: string): void {
    this.inLobby = false;
  }

  private onJoinLobby = (e?: Event) => {
    // A refused join is cancelled by Main and never reaches a lobby.
    if (e?.defaultPrevented) return;
    this.inLobby = true;
  };

  private onLeaveLobby = () => {
    this.inLobby = false;
    if (this.updateDeferred) {
      this.updateDeferred = false;
      this.handleUpdateAvailable();
    }
  };

  private handleValidityChange = (e: Event) => {
    this.inputValid = (e as CustomEvent).detail?.isValid ?? true;
  };

  private onBackendReachability = (e: Event) => {
    this.backendOutage = (
      e as CustomEvent<BackendReachabilityDetail>
    ).detail.confirmed;
  };

  public stop() {
    this.feedWanted = false;
    this.lobbySocket.stop();
  }

  // Also drops the snapshot: a card from a feed we have closed is a lobby the
  // player cannot join, and the hero slot reads `null` as "show why".
  private closeLobbyFeed() {
    this.lobbySocket.stop();
    this.lobbies = null;
  }

  /**
   * Re-open the public-lobby socket after stop().
   *
   * connectedCallback() used to be the only caller of lobbySocket.start(),
   * which was fine while every exit from a started game reloaded the page. It
   * is not fine for an exit that leaves in place (openInvite, OPE-255): this
   * element is never disconnected, so connectedCallback never runs again and
   * the lobby list stayed frozen on whatever it last received.
   *
   * Safe to call when already running -- PublicLobbySocket.start() closes any
   * existing socket before opening a new one -- but callers should still only
   * use it to undo a stop(), since a needless reconnect drops the cached
   * snapshot and re-primes the list from the server.
   */
  public start() {
    this.openLobbyFeed();
  }

  private openLobbyFeed(refreshList = false) {
    this.feedWanted = true;
    this.feedGaveUp = false;
    void this.lobbySocket.start({ refreshList });
  }

  /**
   * Whether an empty hero slot should say "offline" instead of spinning. On a
   * confirmed outage the feed may still be connecting, but a spinner over a
   * dead backend reads as broken, and the feed reconnects on its own if the
   * server answers.
   */
  private offlineForLobbies(): boolean {
    return this.backendOutage || this.feedGaveUp;
  }

  private renderLobbiesUnavailable() {
    const message = this.backendOutage
      ? "mode_selector.servers_unreachable"
      : "mode_selector.lobbies_unreachable";
    return html`<div class="menu-feed-state">
      <p role="status">
        ${translateText(this.retryPending ? "common.loading" : message)}
      </p>
      <button
        type="button"
        class="menu-action"
        ?disabled=${this.retryCoolingDown}
        @click=${this.retryLobbies}
      >
        ${translateText("mode_selector.retry_lobbies")}
      </button>
    </div>`;
  }

  private renderNoOpenLobbies() {
    return html`<div class="menu-feed-state" role="status">
      <p>${translateText("private_lobby.no_open_lobbies")}</p>
      <p class="menu-empty-hint">
        ${translateText("landwar_ui.no_lobbies_hint")}
      </p>
    </div>`;
  }

  private retryLobbies = () => {
    if (this.retryCoolingDown) return;
    this.retryCoolingDown = true;
    this.retryCooldownTimer = window.setTimeout(() => {
      this.retryCoolingDown = false;
    }, MANUAL_RETRY_COOLDOWN_MS);
    // Only a feed that gave up is reopened: one still inside its fast
    // attempts is already dialing, and restarting it would throw that attempt
    // away. The socket refreshes the list itself before it dials.
    if (this.feedGaveUp && this.feedWanted) {
      this.openLobbyFeed(true);
      return;
    }
    // An answer from the list API clears a confirmed outage.
    this.retryPending = true;
    void refreshServerList().finally(() => (this.retryPending = false));
  };

  private handleLobbiesUpdate(lobbies: PublicGames) {
    this.lobbies = lobbies;
    this.feedGaveUp = false;
    this.serverTimeOffset = calculateServerTimeOffset(lobbies.serverTime);
    document.dispatchEvent(
      new CustomEvent("public-lobbies-update", {
        detail: { payload: lobbies },
      }),
    );
    // A region whose lobbies have all gone is removed from the filter.
    if (
      this.regionFilter !== null &&
      !this.allLobbies().some((l) =>
        mapRegions(l.gameConfig?.gameMap).includes(this.regionFilter!),
      )
    ) {
      this.regionFilter = null;
    }
    this.requestUpdate();
    this.tryJoinNextLobby();

    const allGames = Object.values(lobbies.games ?? {}).flat();
    for (const game of allGames) {
      mapAspectRatios.ensure(game.gameConfig?.gameMap as GameMapType, () =>
        this.requestUpdate(),
      );
    }
  }

  /** Every advertised lobby, in the order the upcoming list shows them. */
  private allLobbies(): PublicGameInfo[] {
    return [
      // The day's big match goes first: it is the one to be in.
      ...(this.lobbies?.games?.primetime ?? []),
      ...(this.lobbies?.games?.ffa ?? []),
      ...(this.lobbies?.games?.team ?? []),
      ...(this.lobbies?.games?.special ?? []),
      ...(this.lobbies?.games?.goldrush ?? []),
      ...(this.lobbies?.games?.hosted ?? []),
    ];
  }

  private availableRegions(): MapRegion[] {
    const regions = new Set(
      this.allLobbies().flatMap((lobby) =>
        mapRegions(lobby.gameConfig?.gameMap),
      ),
    );
    return MAP_REGIONS.filter((region) => regions.has(region));
  }

  private selectRegion = (event: Event) => {
    const value = (event.currentTarget as HTMLSelectElement).value;
    this.regionFilter = MAP_REGIONS.find((region) => region === value) ?? null;
  };

  render() {
    const region = this.regionFilter;
    const featuredLobbies = this.allLobbies()
      .filter(
        (lobby) =>
          lobby.gameConfig &&
          (region === null ||
            mapRegions(lobby.gameConfig.gameMap).includes(region)),
      )
      .slice(0, 6);

    return html`
      <div class="menu-play-board">
        <section class="menu-play-intro" aria-labelledby="menu-play-title">
          <div class="menu-play-intro__body">
            <h1 id="menu-play-title">Kleopolis</h1>
            <p>${translateText("landwar_ui.play_description")}</p>
            <div class="menu-play-intro__actions">
              ${this.renderAction(
                translateText("main.play"),
                this.openDetailedView,
                { primary: true },
              )}
              ${this.renderAction(
                translateText("landwar_ui.practice"),
                this.openSinglePlayerModal,
              )}
            </div>
            <div class="menu-play-intro__links">
              ${this.renderAction(
                translateText("main.join"),
                this.openJoinLobby,
                { gated: true },
              )}
              ${this.renderAction(
                translateText("main.create"),
                this.openHostLobby,
                { gated: true },
              )}
              ${this.renderAction(
                translateText("mode_selector.ranked"),
                this.openRanked,
                { gated: true },
              )}
              ${this.renderAction(
                translateText("main.leaderboard"),
                this.openLeaderboard,
              )}
            </div>
            ${
              this.backendOutage
                ? html`<p class="menu-action-note" role="status">
                    ${translateText("landwar_ui.multiplayer_unavailable")}
                  </p>`
                : nothing
            }
          </div>
          <figure class="menu-atlas">
            <img
              src=${assetUrl("maps/europe/thumbnail.webp")}
              alt=""
              width="726"
              height="418"
              fetchpriority="high"
            />
            <figcaption>
              <span>${translateText("map.europe")}</span>
              <a href="/maps">${translateText("main.maps_link")}</a>
            </figcaption>
          </figure>
        </section>

        <section class="menu-lobbies" aria-labelledby="menu-lobbies-title">
          ${this.renderUpcomingHeading()} ${this.renderNextPrimeTime()}
          ${
            featuredLobbies.length > 0
              ? html`<div class="menu-lobby-list">
                  ${repeat(
                    featuredLobbies,
                    (lobby) => lobby.gameID,
                    (lobby) => this.renderLobbyCard(lobby),
                  )}
                </div>`
              : this.lobbies === null
                ? this.offlineForLobbies()
                  ? this.renderLobbiesUnavailable()
                  : html`<p class="menu-feed-state" role="status">
                      ${translateText("common.loading")}
                    </p>`
                : this.renderNoOpenLobbies()
          }
        </section>
      </div>
    `;
  }

  /**
   * Refuses an API-DEPENDENT action (Create, Ranked, Join by code) and tells
   * the player why. Returns true when the caller should stop.
   *
   * The reachability rule at the top of this file applies here: none of these
   * three can resolve a server without the list API. A lobby card never goes
   * through this.
   *
   * Deliberately NOT implemented with the `disabled` attribute the way
   * renderAction handles invalid input: a disabled control swallows
   * the click, leaving nothing to trigger the retry that
   * reportMultiplayerRefusal makes of it. The button stays clickable and
   * merely stops being actionable.
   */
  private blockedFromApiAction(): boolean {
    if (multiplayerAllowedForBackend(this.backendOutage)) return false;
    reportMultiplayerRefusal(this.backendOutage);
    return true;
  }

  // Joins a ranked queue, 1v1 first. The modal switches to 3v3 or 5v5, and
  // checks the player is signed in.
  private openRanked = () => {
    if (this.blockedFromApiAction()) return;
    if (!this.validateUsername()) return;
    track("play_clicked", { mode: "ranked" });
    document.dispatchEvent(
      new CustomEvent("open-matchmaking", { detail: { mode: "1v1" } }),
    );
  };

  private openLeaderboard = () => {
    window.showPage?.("page-leaderboard");
  };

  private openDetailedView = () => {
    if (!this.validateUsername()) return;
    window.showPage?.("page-detailed-view");
  };

  private openSinglePlayerModal = () => {
    if (!this.validateUsername()) return;
    track("play_clicked", { mode: "solo" });
    whenModalLoaded("single-player-modal", () =>
      (
        document.querySelector("single-player-modal") as SinglePlayerModal
      )?.open(),
    );
  };

  private openHostLobby = () => {
    if (this.blockedFromApiAction()) return;
    if (!this.validateUsername()) return;
    track("play_clicked", { mode: "create" });
    whenModalLoaded("host-lobby-modal", () =>
      (document.querySelector("host-lobby-modal") as HostLobbyModal)?.open(),
    );
  };

  private openJoinLobby = () => {
    if (this.blockedFromApiAction()) return;
    if (!this.validateUsername()) return;
    track("play_clicked", { mode: "join" });
    whenModalLoaded("join-lobby-modal", () =>
      (document.querySelector("join-lobby-modal") as JoinLobbyModal)?.open(),
    );
  };

  private renderUpcomingHeading() {
    const regions = this.availableRegions();
    const lobbyCount = this.allLobbies().length;
    return html`
      <div class="menu-lobbies__heading">
        <h2 id="menu-lobbies-title">
          ${translateText("public_lobby.upcoming")}
        </h2>
        <div class="menu-lobbies__actions">
          ${
            regions.length > 0
              ? html`<select
                  class="field-input menu-region-filter"
                  aria-label=${translateText("landwar_ui.filter_region")}
                  .value=${this.regionFilter ?? ""}
                  @change=${this.selectRegion}
                >
                  <option value="">
                    ${translateText("landwar_ui.clear_region_filter")}
                  </option>
                  ${regions.map(
                    (region) =>
                      html` <option
                        value=${region}
                        ?selected=${region === this.regionFilter}
                      >
                        ${translateText(`map_categories.${region}`)}
                      </option>`,
                  )}
                </select>`
              : nothing
          }
          ${
            lobbyCount > 6
              ? this.renderAction(
                  translateText("public_lobby.see_all", { count: lobbyCount }),
                  this.openDetailedView,
                )
              : nothing
          }
        </div>
      </div>
    `;
  }

  /**
   * When the next prime-time match starts, in the viewer's own clock. Hidden
   * while its lobby is open: the lobby card shows the countdown then.
   */
  private renderNextPrimeTime() {
    if (
      this.lobbies === null ||
      (this.lobbies.games?.primetime?.length ?? 0) > 0
    ) {
      return nothing;
    }
    const now = Date.now();
    const { startsAt } = nextPrimeTime(now);
    // Whole minutes: a seconds digit ticking hours ahead is noise.
    const seconds = Math.ceil((startsAt - now) / 60_000) * 60;
    const time = new Date(startsAt).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
    return html`<p class="menu-empty-hint">
      ${translateText("public_lobby.prime_time_next", {
        time,
        in: renderDuration(seconds),
      })}
    </p>`;
  }

  private renderAction(
    title: string,
    onClick: () => void,
    { gated = false, primary = false } = {},
  ) {
    const blocked = gated && !multiplayerAllowedForBackend(this.backendOutage);
    return html`
      <button
        type="button"
        @click=${onClick}
        ?disabled=${!this.inputValid}
        aria-disabled=${blocked}
        class="menu-action ${primary ? "menu-action--primary" : ""}"
      >
        ${title}
      </button>
    `;
  }

  private renderLobbyCard(lobby: PublicGameInfo) {
    const config = lobby.gameConfig;
    if (!config) return nothing;
    const mode = getGameModeLabel(config);
    const details =
      config.nations === "disabled"
        ? mode
        : `${mode} · ${translateText("team_colors.nations")}`;
    const subtitle =
      lobby.publicGameType === "primetime"
        ? `${translateText("public_lobby.prime_time")} · ${details}`
        : details;
    const startAt = lobby.startsAt ?? lobby.autoStartAt;
    const timeRemaining =
      startAt === undefined
        ? undefined
        : getSecondsUntilServerTimestamp(startAt, this.serverTimeOffset);
    const timeDisplay =
      timeRemaining === undefined
        ? translateText("public_lobby.waiting_for_players")
        : timeRemaining > 0
          ? translateText("public_lobby.starting_in", {
              time: renderDuration(timeRemaining),
            })
          : translateText("public_lobby.starting_game");

    // A live lobby card is independent of the list API.
    return lobbyCard({
      lobby,
      subtitle,
      timeDisplay,
      disabled: !this.inputValid,
      onClick: () => this.validateAndJoin(lobby),
    });
  }

  private validateAndJoin(lobby: PublicGameInfo) {
    if (!this.validateUsername()) return;

    this.dispatchEvent(
      new CustomEvent("join-lobby", {
        detail: {
          gameID: lobby.gameID,
          source: "public",
          publicLobbyInfo: lobby,
        } as JoinLobbyEvent,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
  }
}

import {
  CustomGameMap,
  GameType,
  PlayerType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import { EventBus } from "@openfront/shared/EventBus";
import { html, LitElement, nothing, PropertyValues, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  copyToClipboard,
  getTranslatedPlayerTeamLabel,
  homeHref,
  renderDuration,
  showToast,
  textDirection,
  translateText,
} from "../../../client/Utils";
import { track } from "../../Analytics";
import { ClientEnv } from "../../ClientEnv";
import { useNativeShare } from "../../components/ProfileShare";
import { Controller } from "../../Controller";
import { matchmakingModeFor } from "../../MatchmakingModes";
import { playAgainHref } from "../../PlayAgain";
import { PlaySoundEffectEvent } from "../../sound/Sounds";
import { SendWinnerEvent } from "../../Transport";
import { GameView } from "../../view";

@customElement("win-modal")
export class WinModal extends LitElement implements Controller {
  public game: GameView;
  public eventBus: EventBus;

  private hasShownDeathModal = false;
  private previousFocus: HTMLElement | null = null;
  // Death and then the win screen both show this modal; count one end.
  private endTracked = false;

  @state()
  isVisible = false;

  @state()
  private isWin = false;

  @state()
  private isRankedGame = false;

  private outcome: "win" | "defeat" | null = null;

  @state()
  private matchDecided = false;

  @state()
  private placement: number | null = null;

  @state()
  private survivalSeconds: number | null = null;

  // Set once the game has a winner and the server will archive its record,
  // so `/game/<id>` opens its replay. See canShareReplay.
  @state()
  private replayShareable = false;

  private _title: string;

  // Override to prevent shadow DOM creation
  createRenderRoot() {
    return this;
  }

  render() {
    if (!this.isVisible) return nothing;

    const playAgain = this.isRankedGame || this.playAgainKind() !== null;
    const rematchIsPrimary = this.matchDecided && playAgain;
    const keepPlaying = this.game.myPlayer()?.isAlive();
    const stayButton = this.actionButton(
      rematchIsPrimary ? "quiet" : "main",
      translateText(keepPlaying ? "win_modal.keep" : "win_modal.spectate"),
      () => this.hide(),
      "keep",
    );
    const rematchButton = playAgain
      ? this.actionButton(
          rematchIsPrimary ? "main" : "quiet",
          translateText("win_modal.requeue"),
          () =>
            this.isRankedGame ? this._handleRequeue() : this._handlePlayAgain(),
          this.isRankedGame ? "requeue" : "play-again",
        )
      : nothing;

    return html`
      <section
        class="win-result"
        role="dialog"
        aria-labelledby="win-result-title"
        dir=${textDirection()}
        @keydown=${this.handleResultKeydown}
        @keyup=${this.stopActivationHotkey}
      >
        <h2 id="win-result-title">${this._title}</h2>
        ${this.renderMatchSummary()}
        <div class="win-result-actions">
          ${rematchIsPrimary ? [rematchButton, stayButton] : [stayButton, rematchButton]}
          ${this.actionButton(
            "quiet",
            translateText("win_modal.exit"),
            () => this._handleExit(),
            "exit",
          )}
        </div>
        ${
          this.replayShareable
            ? html`<button
                type="button"
                data-win-action="share-replay"
                class="win-share"
                @click=${() => void this.shareReplay()}
              >
                ${translateText("win_modal.share_replay")}
              </button>`
            : nothing
        }
      </section>
      ${this.renderActionStyles()}
    `;
  }

  protected updated(changed: PropertyValues<this>): void {
    if (changed.has("isVisible") && this.isVisible) {
      this.querySelector<HTMLButtonElement>(".win-action-main")?.focus({
        preventScroll: true,
      });
    }
  }

  private handleResultKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.stopPropagation();
      this.hide();
      return;
    }
    this.stopActivationHotkey(event);
  }

  private stopActivationHotkey(event: KeyboardEvent): void {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  }

  private renderMatchSummary(): TemplateResult | typeof nothing {
    if (this.placement === null && this.survivalSeconds === null)
      return nothing;

    return html`
      <dl class="win-summary">
        ${
          this.placement === null
            ? nothing
            : html`<div>
                <dt>${translateText("ffa_rating.placement")}</dt>
                <dd data-win-stat="placement">${this.placement}</dd>
              </div>`
        }
        ${
          this.survivalSeconds === null
            ? nothing
            : html`<div>
                <dt>${translateText("game_info_modal.survival_time")}</dt>
                <dd data-win-stat="survival">
                  ${renderDuration(this.survivalSeconds)}
                </dd>
              </div>`
        }
      </dl>
    `;
  }

  private actionButton(
    tone: "main" | "quiet",
    label: string,
    onClick: () => void,
    action: string,
  ): TemplateResult {
    return html`<button
      type="button"
      data-win-action=${action}
      class="win-action win-action-${tone}"
      @click=${onClick}
    >
      ${label}
    </button>`;
  }

  private renderActionStyles(): TemplateResult {
    return html`<style>
      .win-result {
        position: fixed;
        inset: 50% auto auto 50%;
        z-index: 10010;
        translate: -50% -50%;
        width: min(27rem, calc(100vw - 2rem));
        max-height: calc(100dvh - 2rem);
        overflow-y: auto;
        padding: 1.25rem;
        border: 1px solid var(--color-atlas-raised);
        border-radius: 0.75rem;
        background: var(--color-atlas-panel);
        color: var(--color-atlas-paper);
        font-family: var(--font-sans);
      }
      .win-result h2 {
        margin: 0;
        font-size: 1.625rem;
        line-height: 1.25;
        font-weight: 650;
        letter-spacing: -0.035em;
        overflow-wrap: anywhere;
      }
      .win-summary {
        display: flex;
        flex-wrap: wrap;
        gap: 0.75rem 1.5rem;
        margin-block-start: 1rem;
        padding-block-start: 0.75rem;
        border-block-start: 1px solid var(--color-atlas-raised);
      }
      .win-summary dt {
        color: color-mix(in srgb, currentColor 76%, transparent);
        font-size: 0.8125rem;
      }
      .win-summary dd {
        margin: 0.125rem 0 0;
        font-size: 1.125rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }
      .win-result-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        margin-block-start: 1rem;
      }
      .win-action {
        flex: 1 1 auto;
        min-width: 0;
        min-height: 2.75rem;
        padding: 0.625rem 0.875rem;
        border: 1px solid transparent;
        border-radius: 0.375rem;
        font-size: 1rem;
        line-height: 1.25;
        font-weight: 550;
        overflow-wrap: anywhere;
        cursor: pointer;
      }
      .win-result button:focus-visible {
        outline: 2px solid var(--color-atlas-paper);
        outline-offset: 2px;
      }
      .win-action-main {
        background: var(--color-atlas-amber);
        color: var(--color-atlas-ink);
      }
      .win-action-main:hover {
        background: var(--color-atlas-amber-hover);
      }
      .win-action-quiet {
        border-color: var(--color-atlas-raised);
        background: var(--color-atlas-ink);
        color: var(--color-atlas-paper);
      }
      .win-action-quiet:hover {
        background: var(--color-atlas-raised);
      }
      .win-share {
        min-height: 2.75rem;
        margin-block-start: 0.5rem;
        padding-inline: 0.5rem;
        color: var(--color-atlas-paper);
        font-size: 0.875rem;
        text-decoration: underline;
        text-underline-offset: 0.2em;
        cursor: pointer;
      }
      .win-share:hover {
        color: var(--color-atlas-amber-hover);
      }
    </style>`;
  }

  show() {
    this.isRankedGame =
      this.game.config().gameConfig().rankedType !== undefined;
    if (!this.endTracked) {
      this.endTracked = true;
      track("player_match_ended", {
        game_id: this.game.gameID(),
        result: this.outcome ?? "none",
        ranked: this.isRankedGame,
        game_type: this.game.config().gameConfig().gameType,
      });
    }
    if (!this.isVisible && document.activeElement instanceof HTMLElement) {
      this.previousFocus = document.activeElement;
    }
    this.isVisible = true;
    this.requestUpdate();
  }

  hide() {
    if (this.contains(document.activeElement)) {
      this.previousFocus?.focus({ preventScroll: true });
    }
    this.previousFocus = null;
    this.isVisible = false;
    this.requestUpdate();
  }

  private _handleExit() {
    this.hide();
    window.location.href = homeHref();
  }

  // A decided game the server archives: multiplayer only, since singleplayer
  // games run on LocalServer and leave no record. A cancelled match is
  // archived too, but has nothing worth watching, so it gets no button.
  private canShareReplay(): boolean {
    return this.game.config().gameConfig().gameType !== GameType.Singleplayer;
  }

  // `/game/<id>` on the share origin: the page that opens the finished
  // game's replay and unfurls into its preview card (GamePreviewRoute).
  private replayUrl(): string {
    return `${ClientEnv.shareOrigin()}${ClientEnv.gamePath(this.game.gameID())}`;
  }

  private async shareReplay(): Promise<void> {
    const url = this.replayUrl();
    if (useNativeShare()) {
      try {
        await navigator.share({
          title: translateText("win_modal.share_replay_title"),
          url,
        });
        track("replay_shared", { method: "native" });
        return;
      } catch (err) {
        // Dismissing the sheet rejects with AbortError: nothing to do. Any
        // other failure falls back to copying the link.
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
    try {
      await copyToClipboard(url);
      showToast(translateText("win_modal.replay_link_copied"), "green");
      track("replay_shared", { method: "copy" });
    } catch {
      showToast(translateText("common.failed_copy"), "red");
    }
  }

  private _handleRequeue() {
    this.hide();
    track("rematch_started", { ranked: true });
    // Requeue for the same mode; Main owns the mechanism (currently a
    // reload with the requeue param, which reopens the queue after the
    // page teardown).
    const mode =
      matchmakingModeFor(this.game.config().gameConfig().rankedType) ?? "1v1";
    document.dispatchEvent(
      new CustomEvent("matchmaking-requeue", { detail: { mode } }),
    );
  }

  // One click into the next game: a new solo game with the same settings, or
  // the next public lobby. Ranked has its own requeue; a private lobby's host
  // decides what comes next. Not for replays, the tutorial or a scenario map,
  // which a plain config can't restart.
  private playAgainKind(): "solo" | "public" | null {
    if (!this.game) return null;
    const config = this.game.config();
    if (config.isReplay()) return null;
    const gc = config.gameConfig();
    if (gc.rankedType !== undefined) return null;
    if (gc.gameType === GameType.Public) return "public";
    if (
      gc.gameType === GameType.Singleplayer &&
      gc.tutorial !== true &&
      gc.gameMap !== CustomGameMap
    ) {
      return "solo";
    }
    return null;
  }

  private _handlePlayAgain() {
    const kind = this.playAgainKind();
    if (kind === null) return;
    this.hide();
    track("rematch_started", { ranked: false, mode: kind });
    // A full page load, as for the ranked requeue: Main starts the next game
    // from the URL once the old one is torn down.
    window.location.href = playAgainHref(kind, this.game.config().gameConfig());
  }

  tick() {
    const myPlayer = this.game.myPlayer();
    if (
      !this.hasShownDeathModal &&
      myPlayer &&
      !myPlayer.isAlive() &&
      !this.game.inSpawnPhase() &&
      myPlayer.hasSpawned()
    ) {
      this.hasShownDeathModal = true;
      const config = this.game.config().gameConfig();
      track("player_died", {
        game_type: config.gameType,
        ranked: config.rankedType !== undefined,
        // Game ticks are 100 ms.
        seconds: Math.round(this.game.ticks() / 10),
      });
      this._title = translateText("win_modal.died");
      this.outcome = "defeat";
      if (!this.game.isFullStateTick()) {
        this.survivalSeconds = this.game.elapsedGameSeconds();
      }
      this.eventBus.emit(new PlaySoundEffectEvent("defeat"));
      this.show();
    }
    // A non-conquest death may receive its finishing position a tick later.
    if (
      this.outcome === "defeat" &&
      this.hasShownDeathModal &&
      this.placement === null &&
      myPlayer
    ) {
      this.placement = myPlayer.deathPosition();
    }
    const updates = this.game.updatesSinceLastTick();
    const winUpdates = updates?.[GameUpdateType.Win] ?? [];
    winUpdates.forEach((wu) => {
      this.matchDecided = true;
      if (wu.winner === undefined) {
        // Match cancelled (e.g. a ranked match that didn't fill or fully
        // spawn): the game ends with no winner. Still vote the result to the
        // server so the record is archived winnerless (never ranked).
        this.eventBus.emit(new SendWinnerEvent(undefined, wu.allPlayersStats));
        this._title = translateText("win_modal.match_cancelled");
        this.isWin = false;
        this.outcome = null;
        this.placement = null;
        this.survivalSeconds = null;
        this.replayShareable = false;
        history.replaceState(null, "", `${window.location.pathname}?replay`);
        this.show();
      } else if (wu.winner[0] === "team") {
        this.eventBus.emit(new SendWinnerEvent(wu.winner, wu.allPlayersStats));
        if (wu.winner[1] === this.game.myPlayer()?.team()) {
          this._title = translateText("win_modal.your_team");
          this.isWin = true;
        } else {
          this._title = translateText("win_modal.other_team", {
            team: getTranslatedPlayerTeamLabel(wu.winner[1]),
          });
          this.isWin = false;
        }
        this.outcome = this.matchOutcome();
        this.replayShareable = this.canShareReplay();
        this.playEndOfGameSound();
        history.replaceState(null, "", `${window.location.pathname}?replay`);
        this.show();
      } else if (wu.winner[0] === "nation") {
        this.eventBus.emit(new SendWinnerEvent(wu.winner, wu.allPlayersStats));
        // A nation filling a lobby seat is shown as a player, here too.
        const name = wu.winner[1];
        const shownAsPlayer = this.game
          .players()
          .some((p) => p.name() === name && p.type() === PlayerType.Human);
        this._title = shownAsPlayer
          ? translateText("win_modal.other_won", { player: name })
          : translateText("win_modal.nation_won", { nation: name });
        this.isWin = false;
        this.outcome = this.matchOutcome();
        this.replayShareable = this.canShareReplay();
        this.playEndOfGameSound();
        this.show();
      } else {
        const winner = this.game.playerByClientID(wu.winner[1]);
        if (!winner?.isPlayer()) return;
        const winnerClient = winner.clientID();
        if (winnerClient !== null) {
          this.eventBus.emit(
            new SendWinnerEvent(["player", winnerClient], wu.allPlayersStats),
          );
        }
        if (
          winnerClient !== null &&
          winnerClient === this.game.myPlayer()?.clientID()
        ) {
          this._title = translateText("win_modal.you_won");
          this.isWin = true;
        } else {
          this._title = translateText("win_modal.other_won", {
            player: winner.displayName(),
          });
          this.isWin = false;
        }
        this.outcome = this.matchOutcome();
        this.replayShareable = this.canShareReplay();
        this.playEndOfGameSound();
        history.replaceState(null, "", `${window.location.pathname}?replay`);
        this.show();
      }
    });
  }

  private matchOutcome(): "win" | "defeat" | null {
    if (this.isWin) return "win";
    if (!this.game.myPlayer()?.hasSpawned()) return null;
    if (!this.hasShownDeathModal) {
      this.survivalSeconds = this.game.elapsedGameSeconds();
    }
    return "defeat";
  }

  private playEndOfGameSound(): void {
    if (this.isWin) {
      this.eventBus.emit(new PlaySoundEffectEvent("victory"));
    } else if (!this.hasShownDeathModal && this.game.myPlayer()?.hasSpawned()) {
      // Spawned check: spectators and replay viewers shouldn't get a
      // personal defeat sting. The cue also already played if the player
      // died earlier (hasShownDeathModal).
      this.eventBus.emit(new PlaySoundEffectEvent("defeat"));
    }
  }
}

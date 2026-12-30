import {
  ColoredTeams,
  GameMode,
  HumansVsNations,
  PlayerInfo,
  PlayerType,
  Team,
  formatPlayerDisplayName,
} from "@openfront/engine-api/game/GameTypes";
import { ClientID, TeamCountConfig } from "@openfront/engine-api/Schemas";
import {
  assignTeamsLobbyPreview,
  namedTeamSize,
} from "@openfront/engine-lib/game/TeamAssignment";
import { createRandomName } from "@openfront/shared/SharedUtil";
import { ClientInfo } from "@openfront/shared/WireSchemas";
import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { Theme, themeProvider } from "../theme/ThemeProvider";
import { UserSettings } from "../UserSettings";
import { getTranslatedPlayerTeamLabel, translateText } from "../Utils";
import { menuIcon } from "./ui/MenuIcon";

function safeAvatarUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return raw;
    }
  } catch {
    return null;
  }
  return null;
}

export interface TeamPreviewData {
  team: Team;
  players: ClientInfo[];
}

@customElement("lobby-player-view")
export class LobbyTeamView extends LitElement {
  @property({ type: Boolean }) chipLayout = false;
  @property({ type: String }) gameMode: GameMode = GameMode.FFA;
  @property({ type: Array }) clients: ClientInfo[] = [];
  @state() private teamPreview: TeamPreviewData[] = [];
  @state() private teamMaxSize: number = 0;
  @property({ type: String }) lobbyCreatorClientID: string = "";
  @property({ type: String }) currentClientID: string = "";
  @property({ attribute: "team-count" }) teamCount: TeamCountConfig = 2;
  @property({ type: Function }) onKickPlayer?: (clientID: string) => void;
  @property({ type: Function }) onToggleNameReveal?: (clientID: string) => void;
  @property({ type: Array }) nameReveals: string[] = [];
  @property({ type: Boolean }) anonymizeNames: boolean = false;
  @property({ type: Array }) myFriends: ClientID[] = [];
  @property({ type: Number }) nationCount: number = 0;
  @property({ type: Boolean }) isPublicGame: boolean = false;

  private get theme(): Theme {
    return themeProvider.current();
  }
  @state() private showTeamColors: boolean = false;
  private _viewerFriends: ReadonlySet<ClientID> = new Set();
  private failedAvatarUrls: Set<string> = new Set();

  // Spectators are in the lobby roster (flagged) but hold no seat and never
  // reach the simulation — so the count header, the team preview and both
  // player lists show PLAYERS only, and spectators get their own bubble below.
  private get activePlayers(): ClientInfo[] {
    return this.clients.filter((c) => !c.spectator);
  }
  private get spectators(): ClientInfo[] {
    return this.clients.filter((c) => c.spectator === true);
  }
  private userSettings: UserSettings = new UserSettings();

  /**
   * For public HumansVsNations games, nation count always matches human count
   * (server enforces this in NationCreation). For private games, the host
   * controls the nation count via the slider.
   */
  private get effectiveNationCount(): number {
    if (this.isPublicGame && this.teamCount === HumansVsNations) {
      return this.activePlayers.length;
    }
    return this.nationCount;
  }

  willUpdate(changedProperties: Map<string, any>) {
    if (changedProperties.has("myFriends")) {
      this._viewerFriends = new Set(this.myFriends ?? []);
    }
    // Recompute team preview when relevant properties change
    // clients is updated from WebSocket lobby_info events
    if (
      changedProperties.has("gameMode") ||
      changedProperties.has("clients") ||
      changedProperties.has("teamCount") ||
      changedProperties.has("nationCount") ||
      changedProperties.has("isPublicGame") ||
      changedProperties.has("myFriends") ||
      changedProperties.has("currentClientID") ||
      changedProperties.has("anonymizeNames")
    ) {
      const teamsList = this.getTeamList();
      this.computeTeamPreview(teamsList);
      this.showTeamColors = teamsList.length <= 7;
    }
  }

  render() {
    if (this.chipLayout) {
      return html`${this.renderPlayerGroups()}${this.renderSpectators()}`;
    }
    return html`
      <div class="border-t border-white/10 pt-6">
        <div class="flex justify-between items-center mb-4">
          <div
            class="text-xs font-bold text-white/40 uppercase tracking-widest"
          >
            ${this.activePlayers.length}
            ${
              this.activePlayers.length === 1
                ? translateText("host_modal.player")
                : translateText("host_modal.players")
            }
            <span style="margin: 0 8px;">•</span>
            ${this.effectiveNationCount}
            ${
              this.effectiveNationCount === 1
                ? translateText("host_modal.nation_player")
                : translateText("host_modal.nation_players")
            }
          </div>
        </div>
        <div
          class="players-list ${this.gameMode === GameMode.Team ? "players-list--teams" : "players-list--grid"} rounded-lg border border-white/10 bg-white/5 p-2"
        >
          ${this.gameMode === GameMode.Team ? this.renderTeamMode() : this.renderFreeForAll()}
        </div>
        ${this.renderSpectators()}
      </div>
    `;
  }

  // Spectators hold no seats and never appear in a team.
  private renderSpectators() {
    const spectators = this.spectators;
    if (spectators.length === 0) return html``;
    return html`
      <div class="mt-4">
        <div
          class="text-xs font-bold text-white/40 uppercase tracking-widest mb-4"
        >
          ${spectators.length}
          ${
            spectators.length === 1
              ? translateText("host_modal.spectator")
              : translateText("host_modal.spectators")
          }
        </div>
        ${
          this.chipLayout
            ? this.renderChips(
                spectators,
                translateText("host_modal.spectators"),
              )
            : html`<div
                class="players-list players-list--grid rounded-lg border border-white/10 bg-white/5 p-2"
              >
                ${repeat(
                  spectators,
                  (c) => c.clientID ?? c.username,
                  (client) => this.renderPlayer(client),
                )}
              </div>`
        }
      </div>
    `;
  }

  createRenderRoot() {
    return this;
  }

  private renderTeamMode() {
    const active = this.teamPreview.filter(
      (t) => t.players.length > 0 || t.team === ColoredTeams.Nations,
    );
    const empty = this.teamPreview.filter(
      (t) => t.players.length === 0 && t.team !== ColoredTeams.Nations,
    );
    // Anonymous lobbies hide the teams until the game starts. The team cards
    // carry the host's controls, so the player rows carry them instead.
    const teamsHidden = this.anonymizeNames && this.teamPreview.length === 0;
    return html` <div class="flex flex-col gap-3 md:gap-4 items-stretch">
      <div
        class="w-full players-list--grid bg-gray-800 p-2 border border-gray-700 rounded-lg"
      >
        <div class="col-span-full font-bold mb-1.5 text-gray-300 text-sm">
          ${translateText("host_modal.players")}
        </div>
        ${repeat(
          this.activePlayers,
          (c) => c.clientID ?? c.username,
          (client) => {
            const displayName = this.getClientDisplayName(client);
            return html`<div
              class="px-2 py-1 rounded-sm mb-1 text-xs text-white border break-words flex items-center gap-1.5 min-w-0
                ${
                this.isCurrentPlayer(client)
                  ? "bg-malibu-blue/20 border-sky-500/40"
                  : "bg-gray-700/70 border-transparent"
              }"
            >
              ${this.renderPlayerIdentity(client, displayName, "compact")}
              ${teamsHidden ? this.renderTeamRowControls(client, displayName) : ""}
            </div>`;
          },
        )}
      </div>
      <div class="flex-1 flex flex-col gap-3 md:gap-4 md:pr-1">
        <div>
          <div class="font-semibold text-gray-200 mb-1 text-sm">
            ${translateText("host_modal.assigned_teams")}
          </div>
          ${
            teamsHidden
              ? html`<div
                  class="bg-gray-800/80 border border-gray-700 rounded-xl p-4 text-xs italic text-gray-400"
                >
                  ${translateText("host_modal.teams_hidden_anonymized")}
                </div>`
              : html`<div
                  class="w-full grid grid-cols-1 sm:grid-cols-2 gap-2 md:gap-3"
                >
                  ${repeat(
                    active,
                    (p) => p.team,
                    (preview) => this.renderTeamCard(preview, false),
                  )}
                </div>`
          }
        </div>
        <div>
          ${
            !teamsHidden && empty.length > 0
              ? html`<div class="font-semibold text-gray-200 mb-1 text-sm">
                  ${translateText("host_modal.empty_teams")}
                </div>`
              : ""
          }
          <div class="w-full grid grid-cols-1 sm:grid-cols-2 gap-2 md:gap-3">
            ${repeat(
              empty,
              (p) => p.team,
              (preview) => this.renderTeamCard(preview, true),
            )}
          </div>
        </div>
      </div>
    </div>`;
  }

  private renderTeamRowControls(client: ClientInfo, displayName: string) {
    return html`${this.renderRevealToggle(client.clientID)}${
      client.clientID === this.lobbyCreatorClientID
        ? html`<span class="ml-2 text-[11px] text-green-300"
            >(${translateText("host_modal.host_badge")})</span
          >`
        : this.onKickPlayer
          ? html`<button
              class="remove-player-btn ml-2"
              @click=${() => this.onKickPlayer?.(client.clientID)}
              aria-label=${translateText("host_modal.remove_player", {
                username: displayName,
              })}
            >
              <svg
                class="h-2.5 w-2.5 stroke-white"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="2.5"
                stroke-linecap="round"
              >
                <line x1="4" y1="4" x2="12" y2="12" />
                <line x1="12" y1="4" x2="4" y2="12" />
              </svg>
            </button>`
          : html``
    }`;
  }

  // Host-only per-player toggle for who may see real names under anonymizeNames.
  private renderRevealToggle(clientID: string) {
    if (!this.onToggleNameReveal || !this.anonymizeNames) return html``;
    const on = this.nameReveals.includes(clientID);
    return html`<button
      @click=${() => this.onToggleNameReveal?.(clientID)}
      title=${translateText("host_modal.toggle_name_reveal")}
      aria-label=${translateText("host_modal.toggle_name_reveal")}
      aria-pressed=${on}
      style="display:inline-flex;align-items:center;background:none;border:none;cursor:pointer;line-height:1;margin-left:4px;opacity:${
        on ? "1" : "0.35"
      };"
    >
      ${menuIcon("eye", "size-3.5")}
    </button>`;
  }

  private renderChips(clients: ClientInfo[], label: string) {
    return html`<ul class="lobby-chips" aria-label=${label}>
      ${repeat(
        clients,
        (c) => c.clientID ?? c.username,
        (client) => html`<li>${this.renderPlayer(client)}</li>`,
      )}
    </ul>`;
  }

  private renderPlayerGroups() {
    const players = this.activePlayers;
    const label = translateText("host_modal.players");
    // Free-for-all and anonymous lobbies without visible assignments.
    if (!this.teamPreview.length) return this.renderChips(players, label);

    const groups = this.teamPreview.filter((group) => group.players.length > 0);
    const assigned = new Set(groups.flatMap((group) => group.players));
    // Keep players without a seat visible without guessing their team.
    const pending = players.filter((client) => !assigned.has(client));
    return html`<div class="grid gap-3">
      ${repeat(
        groups,
        (group) => group.team,
        (group) => {
          const team = getTranslatedPlayerTeamLabel(group.team);
          return html`<section class="min-w-0">
            <h4 class="mb-1.5 text-sm">${team}</h4>
            ${this.renderChips(group.players, team)}
          </section>`;
        },
      )}
      ${pending.length ? this.renderChips(pending, label) : nothing}
    </div>`;
  }

  private renderFreeForAll() {
    return html`${repeat(
      this.activePlayers,
      (c) => c.clientID ?? c.username,
      (client) => this.renderPlayer(client),
    )}`;
  }

  private renderPlayer(client: ClientInfo) {
    const displayName = this.getClientDisplayName(client);
    return html`<span
      class="player-tag ${this.isCurrentPlayer(client) ? "current-player" : ""}"
    >
      ${this.renderPlayerIdentity(client, displayName, this.chipLayout ? "compact" : "default")}
      ${this.renderRevealToggle(client.clientID)}
      ${
        client.clientID === this.lobbyCreatorClientID
          ? html`<span class="host-badge"
              >(${translateText("host_modal.host_badge")})</span
            >`
          : this.onKickPlayer
            ? html`<button
                class="remove-player-btn"
                @click=${() => this.onKickPlayer?.(client.clientID)}
                aria-label=${translateText("host_modal.remove_player", {
                  username: displayName,
                })}
              >
                <svg
                  class="h-2.5 w-2.5 stroke-white"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                  stroke-linecap="round"
                >
                  <line x1="4" y1="4" x2="12" y2="12" />
                  <line x1="12" y1="4" x2="4" y2="12" />
                </svg>
              </button>`
            : html``
      }
    </span>`;
  }

  private renderTeamCard(preview: TeamPreviewData, isEmpty: boolean = false) {
    const displayCount =
      preview.team === ColoredTeams.Nations
        ? this.effectiveNationCount
        : preview.players.length;

    const maxTeamSize =
      preview.team === ColoredTeams.Nations
        ? this.effectiveNationCount
        : this.teamMaxSize;

    const teamLabel = getTranslatedPlayerTeamLabel(preview.team);

    return html`
      <div
        class="bg-gray-800 border rounded-xl flex flex-col
          ${
          this.teamContainsCurrentPlayer(preview)
            ? "border-sky-500/60"
            : "border-gray-700"
        }"
      >
        <div
          class="px-2 py-1 font-bold flex items-center justify-between text-white rounded-t-xl text-[13px] gap-2 bg-gray-700/70"
        >
          <div class="flex items-center gap-1.5 min-w-0">
            ${
              this.showTeamColors
                ? html` <span
                    class="inline-block w-2.5 h-2.5 rounded-full border-2 border-white/90 shadow-inner bg-(--bg) shrink-0"
                    style="--bg:${this.teamHeaderColor(preview.team)};"
                  ></span>`
                : null
            }
            <span class="truncate">${teamLabel}</span>
          </div>
          <span class="text-white/90 font-bold text-[13px] shrink-0"
            >${displayCount}/${maxTeamSize}</span
          >
        </div>
        <div class="p-2 ${isEmpty ? "" : "flex flex-col gap-1.5"}">
          ${
            isEmpty
              ? html`<div class="text-[11px] italic text-gray-400">
                  ${translateText("host_modal.empty_team")}
                </div>`
              : repeat(
                  preview.players,
                  (p) => p.clientID ?? p.username,
                  (p) => {
                    const displayName = this.getClientDisplayName(p);
                    return html` <div
                      class="px-2 py-1 rounded-sm text-xs flex items-center justify-between border
                      ${
                        this.isCurrentPlayer(p)
                          ? "bg-malibu-blue/20 border-sky-500/40"
                          : "bg-gray-700/70 border-transparent"
                      }"
                    >
                      ${this.renderPlayerIdentity(p, displayName, "compact")}
                      ${this.renderRevealToggle(p.clientID)}
                      ${
                        p.clientID === this.lobbyCreatorClientID
                          ? html`<span class="ml-2 text-[11px] text-green-300"
                              >(${translateText("host_modal.host_badge")})</span
                            >`
                          : this.onKickPlayer
                            ? html`<button
                                class="remove-player-btn ml-2"
                                @click=${() => this.onKickPlayer?.(p.clientID)}
                                aria-label=${translateText(
                                  "host_modal.remove_player",
                                  {
                                    username: displayName,
                                  },
                                )}
                              >
                                <svg
                                  class="h-2.5 w-2.5 stroke-white"
                                  viewBox="0 0 16 16"
                                  fill="none"
                                  stroke="currentColor"
                                  stroke-width="2.5"
                                  stroke-linecap="round"
                                >
                                  <line x1="4" y1="4" x2="12" y2="12" />
                                  <line x1="12" y1="4" x2="4" y2="12" />
                                </svg>
                              </button>`
                            : html``
                      }
                    </div>`;
                  },
                )
          }
        </div>
      </div>
    `;
  }

  private getTeamList(): Team[] {
    if (this.gameMode !== GameMode.Team) return [];
    const playerCount = this.activePlayers.length + this.effectiveNationCount;
    const config = this.teamCount;

    if (config === HumansVsNations) {
      return [ColoredTeams.Humans, ColoredTeams.Nations];
    }

    let numTeams: number;
    if (typeof config === "number") {
      numTeams = Math.max(2, config);
    } else {
      const divisor = namedTeamSize(config) ?? 2;
      numTeams = Math.max(2, Math.ceil(playerCount / divisor));
    }
    for (const c of this.activePlayers) {
      if (c.teamIndex !== undefined && c.teamIndex + 1 > numTeams) {
        numTeams = c.teamIndex + 1;
      }
    }

    if (numTeams < 8) {
      const ordered: Team[] = [
        ColoredTeams.Red,
        ColoredTeams.Blue,
        ColoredTeams.Yellow,
        ColoredTeams.Green,
        ColoredTeams.Purple,
        ColoredTeams.Orange,
        ColoredTeams.Teal,
      ];
      return ordered.slice(0, numTeams);
    }

    return Array.from({ length: numTeams }, (_, i) => `Team ${i + 1}`);
  }

  private teamHeaderColor(team: Team): string {
    try {
      return this.theme.teamColor(team).toHex();
    } catch {
      return "#3b3f46"; // Default gray for unknown teams
    }
  }

  private clearTeamPreviewState() {
    this.teamPreview = [];
    this.teamMaxSize = 0;
  }

  private computeTeamPreview(teams: Team[] = []) {
    if (this.gameMode !== GameMode.Team) {
      this.clearTeamPreviewState();
      return;
    }

    // HumansVsNations: show all clients under Humans initially
    if (this.teamCount === HumansVsNations) {
      this.teamMaxSize = this.activePlayers.length;
      this.teamPreview = [
        { team: ColoredTeams.Humans, players: [...this.activePlayers] },
        { team: ColoredTeams.Nations, players: [] },
      ];
      return;
    }

    const buckets = new Map<Team, ClientInfo[]>();
    for (const t of teams) buckets.set(t, []);

    const hasServerTeams = this.activePlayers.some(
      (c) => c.teamIndex !== undefined,
    );
    if (this.anonymizeNames && !hasServerTeams) {
      this.clearTeamPreviewState();
      return;
    }
    if (hasServerTeams && !this.anonymizeNames) {
      // Server-computed team preview covers every seated player (pinned +
      // clans + full friend graph); active players with teamIndex === undefined
      // are clan-overflow kicks and stay out of the team cards.
      for (const client of this.activePlayers) {
        if (client.teamIndex === undefined) continue;
        const team = teams[client.teamIndex];
        const bucket = team !== undefined ? buckets.get(team) : undefined;
        if (bucket) bucket.push(client);
      }
    } else {
      const players = this.activePlayers.map(
        (c) =>
          new PlayerInfo(
            c.username,
            PlayerType.Human,
            c.clientID,
            c.clientID,
            false,
            c.clanTag,
            c.clientID === this.currentClientID &&
              !(this.anonymizeNames || this.userSettings.anonymousNames())
              ? (this.myFriends ?? [])
              : [],
            c.teamIndex ?? null,
          ),
      );
      const assignment = assignTeamsLobbyPreview(
        players,
        teams,
        this.teamCount,
        this.effectiveNationCount,
      );

      for (const [p, team] of assignment.entries()) {
        if (team === "kicked") continue;
        const bucket = buckets.get(team);
        if (!bucket) continue;
        const client = this.clients.find((c) => c.clientID === p.clientID);
        if (client) bucket.push(client);
      }
    }

    // Compute per-team capacity safely and align with common team sizes
    const fixedSize = namedTeamSize(this.teamCount);
    if (fixedSize !== undefined) {
      this.teamMaxSize = fixedSize;
    } else {
      // Fallback: divide players across teams; guard against 0 and empty lobbies
      this.teamMaxSize = Math.max(
        1,
        Math.ceil(
          (this.activePlayers.length + this.effectiveNationCount) /
            teams.length,
        ),
      );
    }
    this.teamPreview = teams.map((t) => ({
      team: t,
      players: buckets.get(t) ?? [],
    }));
  }

  private isCurrentPlayer(client: ClientInfo): boolean {
    return !!this.currentClientID && client.clientID === this.currentClientID;
  }

  private teamContainsCurrentPlayer(preview: TeamPreviewData): boolean {
    return preview.players.some((p) => this.isCurrentPlayer(p));
  }

  private getClientDisplayName(client: ClientInfo): string {
    const full = formatPlayerDisplayName(client.username, client.clanTag);
    if (!this.userSettings.anonymousNames()) {
      return full;
    }
    if (this.currentClientID && client.clientID === this.currentClientID) {
      return full;
    }
    // Keep clan tag visible while anonymizing only the username.
    const anonymizedUsername =
      createRandomName(client.username, PlayerType.Human) ?? client.username;
    return formatPlayerDisplayName(anonymizedUsername, client.clanTag);
  }

  private isClientLocallyAnonymized(client: ClientInfo): boolean {
    return this.userSettings.anonymousNames() && !this.isCurrentPlayer(client);
  }

  private handleAvatarError(url: string) {
    if (this.failedAvatarUrls.has(url)) return;
    this.failedAvatarUrls.add(url);
    this.requestUpdate();
  }

  private renderPlayerAvatar(client: ClientInfo, sizeClass: string) {
    const avatarUrl = this.isClientLocallyAnonymized(client)
      ? null
      : safeAvatarUrl(client.avatarUrl);
    if (avatarUrl && !this.failedAvatarUrls.has(avatarUrl)) {
      return html`<span
        class="lobby-player-avatar inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full ${sizeClass}"
      >
        <img
          class="lobby-player-avatar__img size-full object-cover"
          src=${avatarUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerpolicy="no-referrer"
          @error=${() => this.handleAvatarError(avatarUrl)}
        />
      </span>`;
    }
    const iconSize = sizeClass === "size-5" ? "size-3" : "size-3.5";
    return html`<span
      class="lobby-player-avatar lobby-player-avatar--fallback inline-flex shrink-0 items-center justify-center rounded-full bg-white/10 text-white/60 ${sizeClass}"
    >
      ${menuIcon("user-round", iconSize)}
    </span>`;
  }

  private renderPlayerElo(client: ClientInfo) {
    if (this.isClientLocallyAnonymized(client)) return nothing;
    if (typeof client.ffaElo !== "number" || !Number.isFinite(client.ffaElo)) {
      return nothing;
    }
    const elo = Math.round(client.ffaElo);
    return html`<span
      data-player-elo
      class="lobby-player-elo shrink-0 rounded bg-white/[0.07] px-1.5 py-0.5 font-sans text-xs tabular-nums text-white/65"
      title=${translateText("ffa_rating.title")}
      >${elo} ${translateText("leaderboard_modal.elo")}</span
    >`;
  }

  private renderPlayerIdentity(
    client: ClientInfo,
    displayName: string,
    size: "default" | "compact" = "default",
  ) {
    const avatarSize = size === "compact" ? "size-5" : "size-6";
    return html`<span class="inline-flex min-w-0 items-center gap-2 text-white">
      ${this.renderPlayerAvatar(client, avatarSize)}
      <span class="min-w-0 truncate text-white" title=${displayName}
        >${displayName}</span
      >
      ${this.renderVerifiedBadge(client)} ${this.renderFriendBadge(client)}
      ${this.renderPlayerElo(client)}
    </span>`;
  }

  // Blue check for players on their server-validated account name. Withheld
  // when this row's name is locally anonymized — the badge vouches for the
  // exact displayed name.
  private renderVerifiedBadge(client: ClientInfo) {
    if (client.verified !== true || this.isClientLocallyAnonymized(client)) {
      return html``;
    }
    return html`<svg
      viewBox="0 0 24 24"
      class="inline-block w-3.5 h-3.5 align-[-2px] text-blue-400 shrink-0"
      aria-label=${translateText("username.verified_heading")}
    >
      <circle cx="12" cy="12" r="10" fill="currentColor"></circle>
      <path
        d="M7.5 12.5l3 3 6-6.5"
        stroke="white"
        stroke-width="2.2"
        fill="none"
        stroke-linecap="round"
        stroke-linejoin="round"
      ></path>
    </svg>`;
  }

  // A mark for players on the viewer's friends list. In anonymous lobbies the
  // server already withholds myFriends unless the viewer has nameReveals, so
  // only the local anonymousNames setting needs gating here.
  private renderFriendBadge(client: ClientInfo) {
    if (!this._viewerFriends.has(client.clientID)) return html``;
    if (this.isCurrentPlayer(client)) return html``;
    if (this.userSettings.anonymousNames()) return html``;
    return html`<svg
      viewBox="0 0 24 24"
      class="lobby-friend-badge inline-block w-4 h-4 align-[-3px] text-emerald-400 shrink-0"
      fill="currentColor"
      aria-label=${translateText("friends.lobby_marker")}
    >
      <title>${translateText("friends.lobby_marker")}</title>
      <circle cx="9" cy="8" r="3.6"></circle>
      <path
        d="M9 13.2c-3.4 0-6.3 1.7-6.3 3.9V20h12.6v-2.9c0-2.2-2.9-3.9-6.3-3.9z"
      ></path>
      <circle cx="17.4" cy="8.6" r="2.9"></circle>
      <path
        d="M17.4 13.4c-.7 0-1.3.06-1.9.18 1.2 1 1.9 2.24 1.9 3.52V20h5.4v-2.6c0-1.9-2.4-4-5.4-4z"
      ></path>
    </svg>`;
  }
}

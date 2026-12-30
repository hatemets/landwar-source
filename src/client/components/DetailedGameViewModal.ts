import {
  GameMapType,
  listedMaps,
  type MapInfo,
} from "@openfront/engine-api/game/GameTypes";
import {
  PublicGameInfo,
  PublicGames,
  QUEUED_LOBBIES_PER_TYPE,
} from "@openfront/shared/WireSchemas";
import { html, nothing, type PropertyValues, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import type { JoinLobbyModal } from "../JoinLobbyModal";
import { whenModalLoaded } from "../LazyModals";
import { PublicLobbySocket } from "../LobbySocket";
import { JoinLobbyEvent } from "../Main";
import {
  publishedScenarioName,
  scenarioThumbnailUrl,
} from "../scenario/ScenarioName";
import { UsernameInput } from "../UsernameInput";
import { UserSettings } from "../UserSettings";
import {
  calculateServerTimeOffset,
  getGameModeLabel,
  getSecondsUntilServerTimestamp,
  renderDuration,
  translateText,
} from "../Utils";
import "./baseComponents/Button";
import { BaseModal } from "./BaseModal";
import {
  DEFAULT_FILTERS,
  deleteFilterProfile,
  filterAndSortLobbies,
  flattenLobbies,
  hasFilterProfile,
  loadDefaultFilterProfile,
  loadFilterProfiles,
  LOBBY_MODES,
  LOBBY_SOURCES,
  LobbyFilters,
  LobbyModeFilter,
  LobbySourceFilter,
  NAMED_TEAM_CONFIGS,
  NUMERIC_TEAM_CONFIGS,
  saveDefaultFilterProfile,
  saveFilterProfile,
} from "./DetailedGameViewFilters";
import { lobbyCard, mapAspectRatios } from "./LobbyCard";
import { modalHeader } from "./ui/ModalHeader";
import { styledSelect } from "./ui/StyledSelect";

/**
 * The scheduled buckets, in the order their panes are laid out. A type the
 * master does not schedule (queue depth 0) gets no pane and no tab.
 */
const SCHEDULED_PANES = (
  ["ffa", "team", "special", "goldrush"] as const
).filter((type) => QUEUED_LOBBIES_PER_TYPE[type] > 0);

/**
 * Slots a pane always renders when its type has no QUEUED_LOBBIES_PER_TYPE
 * entry. Holding the slot count fixed keeps its height steady as a lobby
 * starts.
 */
const PANE_SLOTS = 2;

function paneSlots(type: string): number {
  return (
    (QUEUED_LOBBIES_PER_TYPE as Record<string, number>)[type] ?? PANE_SLOTS
  );
}

/** Tab key for the overview: every bucket at once, as three panes. */
const ALL_TAB = "all";

/** Slot height (CSS): cards and the spawning placeholder both fill it exactly. */
const SLOT_CLASS = "lw-lobby-slot";

/** How long a card takes to slide into a freed slot. */
const SLIDE_MS = 220;

const MAX_MAP_RESULTS = 20;

type BoundKey =
  | "minJoined"
  | "maxJoined"
  | "minCapacity"
  | "maxCapacity"
  | "minTeamSize"
  | "maxTeamSize";

const CHIP_BASE =
  "px-2.5 py-1 rounded-lg text-[13px] font-bold uppercase tracking-wider " +
  "border transition-colors";
const CHIP_ON =
  "bg-malibu-blue text-[var(--field-accent-ink)] border-malibu-blue";
const CHIP_OFF =
  "bg-white/5 text-white/60 border-white/10 hover:bg-white/10 hover:text-white";
const PANE_HEADING = "block text-sm font-medium text-[var(--field-paper)]";
const SECTION_LABEL =
  "block text-[12px] font-bold uppercase tracking-widest text-white/40 mb-1.5";
const FIELD_CLASS =
  "px-2 py-1.5 rounded-lg bg-black/30 border border-white/10 text-white " +
  "text-sm focus:outline-none focus:border-malibu-blue";
const BUTTON_CLASS =
  "px-3 py-1.5 rounded-lg text-[13px] font-bold uppercase tracking-wider " +
  "border border-white/10 bg-white/5 text-white/80 hover:bg-white/10 " +
  "hover:text-white transition-colors";

/**
 * The full lobby browser behind the homepage "More Games" button: every lobby
 * the server advertises (not just the one card per bucket the homepage shows),
 * rendered as the same map cards, with filtering, sorting and saved filter
 * profiles.
 */
@customElement("detailed-view-modal")
export class DetailedGameViewModal extends BaseModal {
  protected routerName = "detailed-view";

  @state() private lobbies: PublicGames | null = null;
  @state() private filters: LobbyFilters = { ...DEFAULT_FILTERS };
  @state() private showFilters = false;
  @state() private mapQuery = "";
  @state() private profiles: Record<string, LobbyFilters> = {};
  @state() private selectedProfile = "";
  @state() private defaultProfile = "";
  @state() private profileName = "";
  // No backend-reachability state, deliberately. Every lobby this browser
  // shows arrived over a live game-server socket, and by the reachability
  // rule (GameModeSelector, top of file) the server-list API's health may not
  // gate such a join -- so there is nothing here for the signal to decide.

  private serverTimeOffset = 0;
  private countdownTimer: number | null = null;

  private lobbySocket = new PublicLobbySocket((lobbies) => {
    this.lobbies = lobbies;
    this.serverTimeOffset = calculateServerTimeOffset(lobbies.serverTime);
    for (const lobby of flattenLobbies(lobbies.games)) {
      mapAspectRatios.ensure(lobby.gameConfig?.gameMap as GameMapType, () =>
        this.requestUpdate(),
      );
    }
  });

  constructor() {
    super();
    this.id = "page-detailed-view";
    // Open on the overview.
    this.activeTab = ALL_TAB;
  }

  protected override modalConfig() {
    return {
      appearance: "field" as const,
      tabs: [
        { key: ALL_TAB, label: translateText("detailed_view.tab_all") },
        ...SCHEDULED_PANES.map((type) => ({
          key: type,
          label: translateText(`detailed_view.pane_${type}`),
        })),
      ],
    };
  }

  // The account whose default profile is currently applied. Profiles belong to
  // the logged-in account, so a different account starts from its own default,
  // while reopening the menu as the same account keeps the filters as they
  // are. undefined until the first load.
  private appliedForAccount: string | null | undefined = undefined;

  private loadAccountProfiles(): void {
    this.profiles = loadFilterProfiles();
    this.defaultProfile = loadDefaultFilterProfile(this.profiles);
    const account = UserSettings.currentPlayerId();
    if (this.appliedForAccount === account) return;
    this.appliedForAccount = account;
    this.filters = { ...DEFAULT_FILTERS };
    this.selectedProfile = "";
    this.profileName = "";
    this.applyProfile(this.defaultProfile);
  }

  protected override onOpen(): void {
    this.loadAccountProfiles();
    void this.lobbySocket.start();
    // Countdowns are derived from server timestamps, so a plain repaint keeps
    // them ticking between socket updates.
    this.countdownTimer ??= window.setInterval(
      () => this.requestUpdate(),
      1000,
    );
  }

  protected override onClose(): void {
    this.lobbySocket.stop();
    this.lobbies = null;
    if (this.countdownTimer !== null) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
  }

  disconnectedCallback() {
    this.onClose();
    super.disconnectedCallback();
  }

  // ---- Slot animation ----
  //
  // When the lobby at the top of a pane starts, the one queued behind it takes
  // its slot. Lit reuses the keyed DOM node, so the move is instant; these two
  // hooks replay it as a slide (FLIP): record each slot's position before the
  // render, then animate from the old position to the new one after it.

  private slotTops = new Map<string, number>();

  private slotElements(): HTMLElement[] {
    return Array.from(this.querySelectorAll<HTMLElement>("[data-lobby-slot]"));
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    this.slotTops = new Map(
      this.slotElements().map((el) => [
        el.dataset.lobbySlot ?? "",
        el.getBoundingClientRect().top,
      ]),
    );
  }

  protected updated(): void {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    for (const el of this.slotElements()) {
      const previousTop = this.slotTops.get(el.dataset.lobbySlot ?? "");
      if (previousTop === undefined) continue;
      const delta = previousTop - el.getBoundingClientRect().top;
      // Sub-pixel shifts are layout noise, not a slot change.
      if (Math.abs(delta) < 1) continue;
      el.style.transition = "none";
      el.style.transform = `translateY(${delta}px)`;
      requestAnimationFrame(() => {
        el.style.transition = `transform ${SLIDE_MS}ms ease-out`;
        el.style.transform = "";
      });
    }
  }

  createRenderRoot() {
    return this;
  }

  protected renderHeaderSlot() {
    const count = this.activeFilterCount();
    return modalHeader({
      title: translateText("detailed_view.title"),
      titleClassName: "lobby-experience__title",
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
      rightContent: html`<div class="lobby-experience lobby-experience--header">
        <o-button
          variant=${this.showFilters ? "primary" : "secondary"}
          size="sm"
          title=${
            count > 0
              ? translateText("detailed_view.filters_with_count", { count })
              : translateText("detailed_view.filters")
          }
          @click=${() => (this.showFilters = !this.showFilters)}
        ></o-button>
      </div>`,
    });
  }

  protected renderBody(tab: string): TemplateResult {
    if (this.lobbies === null) {
      return html`<div class="lobby-experience lobby-browser">
        ${this.renderLoadingSpinner()}
      </div>`;
    }

    const all = flattenLobbies(this.lobbies.games);
    const shown = filterAndSortLobbies(all, this.filters);
    const emptyMessageKey =
      this.activeFilterCount() > 0
        ? "detailed_view.no_lobbies"
        : "private_lobby.no_open_lobbies";
    const ofType = (lobbies: PublicGameInfo[], type: string) =>
      lobbies.filter((lobby) => lobby.publicGameType === type);

    return html`
      <div
        class="lobby-experience lobby-browser custom-scrollbar p-4 lg:p-6 flex flex-col gap-4"
      >
        ${this.showFilters ? this.renderFilterPanel() : nothing}
        ${
          shown.length === 0
            ? html`<p class="menu-feed-state" role="status">
                ${translateText(emptyMessageKey)}
              </p>`
            : tab === ALL_TAB
              ? html`
                  <!-- The day's prime-time match, only while its lobby is open. -->
                  ${
                    ofType(all, "primetime").length > 0
                      ? this.renderPane(
                          translateText("detailed_view.pane_primetime"),
                          ofType(shown, "primetime"),
                          ofType(all, "primetime").length,
                        )
                      : nothing
                  }
                  <!-- One pane per scheduled bucket, cards stacked within it. -->
                  <div
                    class="grid grid-cols-1 gap-6 items-start ${
                      SCHEDULED_PANES.length > 1
                        ? "sm:grid-cols-2 xl:grid-cols-4"
                        : ""
                    }"
                  >
                    ${SCHEDULED_PANES.map((type) =>
                      this.renderPane(
                        translateText(`detailed_view.pane_${type}`),
                        ofType(shown, type),
                        ofType(all, type).length,
                        paneSlots(type),
                      ),
                    )}
                  </div>
                  ${this.renderHostedPane(ofType(shown, "hosted"))}
                `
              : this.renderTypeTab(
                  ofType(shown, tab),
                  ofType(all, tab).length,
                  paneSlots(tab),
                )
        }
      </div>
    `;
  }

  /**
   * A single bucket's tab: the same slots as its pane in the overview, two
   * across instead of the one narrow column it gets there.
   */
  private renderTypeTab(
    lobbies: PublicGameInfo[],
    bucketTotal: number,
    slots: number,
  ) {
    const placeholders = Math.max(0, slots - bucketTotal);
    if (lobbies.length === 0 && placeholders === 0) {
      return html`<p class="py-12 text-center text-sm text-white/50">
        ${translateText("detailed_view.pane_empty")}
      </p>`;
    }
    return html`
      <div class="lw-lobby-rows">
        ${this.renderSlots(lobbies, placeholders)}
      </div>
    `;
  }

  // ---- Lobby panes ----

  /** Pane heading and its count as one message, so translators own the format. */
  private paneHeading(name: string, count: number): string {
    return translateText("detailed_view.pane_heading", { name, count });
  }

  /**
   * A pane always fills its slots, so its height never changes as lobbies
   * come and go: the queued lobby slides up into the started one's slot and a
   * "spawning" placeholder holds the slot until the master creates its
   * replacement. `bucketTotal` is the unfiltered count, so hiding a lobby with
   * a filter shows one fewer card rather than a placeholder that lies.
   */
  private renderPane(
    name: string,
    lobbies: PublicGameInfo[],
    bucketTotal: number,
    slots = PANE_SLOTS,
  ) {
    const placeholders = Math.max(0, slots - bucketTotal);
    return html`
      <section class="flex flex-col gap-2 min-w-0">
        <h3 class="${PANE_HEADING}">
          ${this.paneHeading(name, lobbies.length)}
        </h3>
        <div class="lw-lobby-rows">
          ${
            lobbies.length === 0 && placeholders === 0
              ? html`<p class="px-4 py-6 text-xs text-[var(--field-muted)]">
                  ${translateText("detailed_view.pane_empty")}
                </p>`
              : nothing
          }
          ${this.renderSlots(lobbies, placeholders)}
        </div>
      </section>
    `;
  }

  /** Keyed lobby slots, then placeholders for the lobbies still to come. */
  private renderSlots(lobbies: PublicGameInfo[], placeholders: number) {
    return html`
      ${repeat(
        lobbies,
        (lobby) => lobby.gameID,
        (lobby) =>
          html`<div class="${SLOT_CLASS}" data-lobby-slot=${lobby.gameID}>
            ${this.renderCard(lobby)}
          </div>`,
      )}
      ${Array.from({ length: placeholders }, () => this.renderSpawningSlot())}
    `;
  }

  /** Placeholder for a lobby the master hasn't created yet. */
  private renderSpawningSlot() {
    return html`
      <div class="${SLOT_CLASS} flex items-center gap-4 px-4">
        <span
          class="size-12 shrink-0 flex items-center justify-center rounded-md bg-[var(--field-hover)]"
        >
          <span
            class="size-5 rounded-full border-2 border-[var(--field-accent-soft)] border-t-[var(--field-accent)] animate-spin"
          ></span>
        </span>
        <span class="text-xs text-[var(--field-muted)]">
          ${translateText("detailed_view.spawning")}
        </span>
      </div>
    `;
  }

  /**
   * Subscriber-hosted lobbies don't belong to any scheduled bucket, so they get
   * their own row below the three panes — and only when some exist.
   */
  private renderHostedPane(lobbies: PublicGameInfo[]) {
    if (lobbies.length === 0) return nothing;
    return html`
      <section class="flex flex-col gap-2">
        <h3 class="${PANE_HEADING}">
          ${this.paneHeading(
            translateText("detailed_view.pane_hosted"),
            lobbies.length,
          )}
        </h3>
        <div class="lw-lobby-rows">${this.renderSlots(lobbies, 0)}</div>
      </section>
    `;
  }

  // ---- Lobby cards ----

  private renderCard(lobby: PublicGameInfo) {
    const config = lobby.gameConfig;
    if (!config) return nothing;
    // The host's Start countdown once armed, otherwise the listing deadline.
    const startAt = lobby.startsAt ?? lobby.autoStartAt;
    return lobbyCard({
      lobby,
      subtitle: getGameModeLabel(config),
      timeDisplay: this.timeDisplay(lobby, startAt),
      timeDisplayUppercase: startAt === undefined,
      heightClass: "h-full",
      onClick: () => this.join(lobby),
      scenario: lobby.scenario && {
        name:
          publishedScenarioName(lobby.scenario.id, () =>
            this.requestUpdate(),
          ) ?? translateText("scenario_picker.lobby_label"),
        thumbnailUrl: scenarioThumbnailUrl(
          lobby.scenario.id,
          lobby.scenario.version,
        ),
      },
    });
  }

  private timeDisplay(
    lobby: PublicGameInfo,
    startAt: number | undefined,
  ): string {
    if (startAt === undefined) {
      if (lobby.publicGameType === "hosted") {
        return translateText("public_lobby.waiting_for_players");
      }
      // Use the full server queue so filtering doesn't renumber waiting lobbies.
      const queue = this.lobbies?.games[lobby.publicGameType]?.filter(
        (candidate) => candidate.startsAt === undefined,
      );
      const position =
        (queue?.findIndex((candidate) => candidate.gameID === lobby.gameID) ??
          -1) + 1;
      return translateText("detailed_view.queue_position", { position });
    }
    const seconds = getSecondsUntilServerTimestamp(
      startAt,
      this.serverTimeOffset,
    );
    return seconds > 0
      ? renderDuration(seconds)
      : translateText("public_lobby.starting_game");
  }

  // ---- Filter panel ----

  private renderFilterPanel() {
    return html`
      <div
        class="flex flex-col gap-4 p-4 rounded-2xl bg-black/20 border border-white/10"
      >
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${this.renderChipGroup(
            translateText("detailed_view.mode"),
            LOBBY_MODES.map((mode) => ({
              value: mode,
              label: translateText(`detailed_view.mode_${mode}`),
              active: this.filters.modes.includes(mode),
            })),
            (value) =>
              this.patchFilters({
                modes: toggle(this.filters.modes, value as LobbyModeFilter),
              }),
          )}
          ${this.renderChipGroup(
            translateText("detailed_view.source"),
            LOBBY_SOURCES.map((source) => ({
              value: source,
              label: translateText(`detailed_view.source_${source}`),
              active: this.filters.sources.includes(source),
            })),
            (value) =>
              this.patchFilters({
                sources: toggle(
                  this.filters.sources,
                  value as LobbySourceFilter,
                ),
              }),
          )}
        </div>

        ${this.renderMapFilter()}

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${this.renderChipGroup(
            translateText("detailed_view.per_team"),
            NAMED_TEAM_CONFIGS.map((name) => ({
              value: name as string,
              label: translateText(
                `detailed_view.layout_${name.toLowerCase()}`,
              ),
              active: this.filters.teamConfigs.includes(name),
            })),
            (value) => this.toggleTeamConfig(value),
          )}
          ${this.renderChipGroup(
            translateText("detailed_view.team_count"),
            NUMERIC_TEAM_CONFIGS.map((count) => ({
              value: count,
              label: count,
              active: this.filters.teamConfigs.includes(count),
            })),
            (value) => this.toggleTeamConfig(value),
          )}
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
          ${this.renderRange(
            translateText("detailed_view.joined_players"),
            "minJoined",
            "maxJoined",
          )}
          ${this.renderRange(
            translateText("detailed_view.capacity"),
            "minCapacity",
            "maxCapacity",
          )}
          ${this.renderRange(
            translateText("detailed_view.team_size"),
            "minTeamSize",
            "maxTeamSize",
          )}
        </div>

        <div class="flex items-center justify-between gap-3 flex-wrap">
          <label
            class="flex items-center gap-2 text-sm text-white/70 cursor-pointer"
          >
            <input
              type="checkbox"
              class="w-4 h-4 accent-malibu-blue"
              .checked=${this.filters.hideEmpty}
              @change=${(e: Event) =>
                this.patchFilters({
                  hideEmpty: (e.target as HTMLInputElement).checked,
                })}
            />
            ${translateText("detailed_view.hide_empty")}
          </label>
          <button @click=${() => this.resetFilters()} class="${BUTTON_CLASS}">
            ${translateText("detailed_view.reset")}
          </button>
        </div>

        ${this.renderProfiles()}
      </div>
    `;
  }

  private renderChipGroup(
    label: string,
    options: { value: string; label: string; active: boolean }[],
    onToggle: (value: string) => void,
  ) {
    return html`
      <div>
        <span class="${SECTION_LABEL}">${label}</span>
        <div class="flex flex-wrap gap-1.5">
          ${options.map(
            (option) =>
              html`<button
                @click=${() => onToggle(option.value)}
                aria-pressed=${option.active ? "true" : "false"}
                class="${CHIP_BASE} ${option.active ? CHIP_ON : CHIP_OFF}"
              >
                ${option.label}
              </button>`,
          )}
        </div>
      </div>
    `;
  }

  private renderMapFilter() {
    const selected = this.filters.maps
      .map((type) => listedMaps.find((map) => map.type === type))
      .filter((map): map is MapInfo => map !== undefined)
      .sort((a, b) => mapName(a).localeCompare(mapName(b)));
    const query = this.mapQuery.trim().toLowerCase();
    const matches = query === "" ? [] : searchMaps(query);
    const label = translateText("detailed_view.maps");
    return html`
      <div>
        <span class="${SECTION_LABEL}">${label}</span>
        <div class="flex flex-col gap-2">
          ${
            selected.length > 0
              ? html`<div class="flex flex-wrap gap-1.5">
                  ${selected.map((map) => this.renderMapChip(map, true))}
                </div>`
              : nothing
          }
          <input
            type="text"
            class="${FIELD_CLASS} w-full sm:w-64"
            placeholder=${translateText("map_component.search_maps")}
            aria-label=${label}
            .value=${this.mapQuery}
            @input=${(e: Event) =>
              (this.mapQuery = (e.target as HTMLInputElement).value)}
          />
          ${
            query === ""
              ? nothing
              : matches.length === 0
                ? html`<p class="text-xs text-white/40">
                    ${translateText("map_component.no_results")}
                  </p>`
                : html`<div class="flex flex-wrap items-center gap-1.5">
                    ${matches
                      .slice(0, MAX_MAP_RESULTS)
                      .map((map) => this.renderMapChip(map, false))}
                    ${
                      matches.length > MAX_MAP_RESULTS
                        ? html`<span class="text-xs text-white/40">
                            ${translateText("detailed_view.more_maps", {
                              count: matches.length - MAX_MAP_RESULTS,
                            })}
                          </span>`
                        : nothing
                    }
                  </div>`
          }
        </div>
      </div>
    `;
  }

  /** A selected chip carries a remove mark; a search result toggles in place. */
  private renderMapChip(map: MapInfo, removable: boolean) {
    const active = this.filters.maps.includes(map.type);
    return html`<button
      @click=${() =>
        this.patchFilters({ maps: toggle(this.filters.maps, map.type) })}
      aria-pressed=${active ? "true" : "false"}
      class="${CHIP_BASE} ${active ? CHIP_ON : CHIP_OFF}"
    >
      ${mapName(map)}${
        removable
          ? html`<span class="ml-1.5" aria-hidden="true">×</span>`
          : nothing
      }
    </button>`;
  }

  private renderRange(label: string, minKey: BoundKey, maxKey: BoundKey) {
    return html`
      <div>
        <span class="${SECTION_LABEL}">${label}</span>
        <div class="flex items-center gap-2">
          <input
            type="number"
            min="0"
            class="${FIELD_CLASS} w-full min-w-0 text-center"
            aria-label="${label} ${translateText("detailed_view.min")}"
            placeholder=${translateText("detailed_view.min")}
            .value=${boundValue(this.filters[minKey])}
            @change=${(e: Event) => this.setBound(minKey, e)}
          />
          <span class="text-sm text-white/30">–</span>
          <input
            type="number"
            min="0"
            class="${FIELD_CLASS} w-full min-w-0 text-center"
            aria-label="${label} ${translateText("detailed_view.max")}"
            placeholder=${translateText("detailed_view.max")}
            .value=${boundValue(this.filters[maxKey])}
            @change=${(e: Event) => this.setBound(maxKey, e)}
          />
        </div>
      </div>
    `;
  }

  private renderProfiles() {
    const names = Object.keys(this.profiles).sort((a, b) => a.localeCompare(b));
    return html`
      <div class="pt-3 border-t border-white/10">
        <span class="${SECTION_LABEL}"
          >${translateText("detailed_view.profiles")}</span
        >
        <div class="flex flex-wrap items-center gap-2">
          ${styledSelect({
            options: [
              {
                value: "",
                label: translateText("detailed_view.no_profile"),
              },
              ...names.map((name) => ({ value: name, label: name })),
            ],
            value: this.selectedProfile,
            onChange: (value) => this.applyProfile(value),
            ariaLabel: translateText("detailed_view.profiles"),
            className: "flex-1 min-w-[8rem]",
          })}
          <input
            type="text"
            maxlength="32"
            class="${FIELD_CLASS} flex-1 min-w-[8rem]"
            placeholder=${translateText("detailed_view.profile_name")}
            aria-label=${translateText("detailed_view.profile_name")}
            .value=${this.profileName}
            @input=${(e: Event) =>
              (this.profileName = (e.target as HTMLInputElement).value)}
          />
          <button @click=${() => this.saveProfile()} class="${BUTTON_CLASS}">
            ${translateText("detailed_view.save_profile")}
          </button>
          <button
            @click=${() => this.deleteProfile()}
            ?disabled=${this.selectedProfile === ""}
            class="${BUTTON_CLASS} ${
              this.selectedProfile === "" ? "opacity-40 cursor-not-allowed" : ""
            }"
          >
            ${translateText("detailed_view.delete_profile")}
          </button>
        </div>
        <span class="${SECTION_LABEL} mt-3"
          >${translateText("detailed_view.default_profile")}</span
        >
        ${styledSelect({
          options: [
            {
              value: "",
              label: translateText("detailed_view.no_default_profile"),
            },
            ...names.map((name) => ({ value: name, label: name })),
          ],
          value: this.defaultProfile,
          onChange: (value) => this.setDefaultProfile(value),
          ariaLabel: translateText("detailed_view.default_profile"),
          className: "w-full sm:w-1/2",
        })}
      </div>
    `;
  }

  // ---- Actions ----

  /** How many filters are narrowing the list, for the Filters button badge. */
  private activeFilterCount(): number {
    const f = this.filters;
    const bounds: (number | null)[] = [
      f.minJoined,
      f.maxJoined,
      f.minCapacity,
      f.maxCapacity,
      f.minTeamSize,
      f.maxTeamSize,
    ];
    return (
      (f.modes.length > 0 ? 1 : 0) +
      (f.sources.length > 0 ? 1 : 0) +
      (f.maps.length > 0 ? 1 : 0) +
      (f.teamConfigs.length > 0 ? 1 : 0) +
      (f.hideEmpty ? 1 : 0) +
      bounds.filter((b) => b !== null).length
    );
  }

  private toggleTeamConfig(value: string) {
    this.patchFilters({ teamConfigs: toggle(this.filters.teamConfigs, value) });
  }

  private patchFilters(patch: Partial<LobbyFilters>) {
    this.filters = { ...this.filters, ...patch };
  }

  private setBound(key: BoundKey, event: Event) {
    const raw = (event.target as HTMLInputElement).value.trim();
    if (raw === "") {
      this.patchFilters({ [key]: null } as Partial<LobbyFilters>);
      return;
    }
    // Number() (not parseInt) so "12abc" is rejected outright rather than
    // silently read as 12; fractions floor, matching normalizeFilters.
    const parsed = Number(raw);
    this.patchFilters({
      [key]: Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null,
    } as Partial<LobbyFilters>);
  }

  private resetFilters() {
    this.filters = { ...DEFAULT_FILTERS };
    this.selectedProfile = "";
    this.mapQuery = "";
  }

  private applyProfile(name: string) {
    this.selectedProfile = name;
    if (name === "") return;
    const profile = hasFilterProfile(this.profiles, name)
      ? this.profiles[name]
      : undefined;
    if (profile) {
      this.filters = { ...profile };
      this.profileName = name;
    }
  }

  private saveProfile() {
    const name = this.profileName.trim();
    if (name === "") return;
    this.profiles = saveFilterProfile(name, this.filters);
    this.selectedProfile = hasFilterProfile(this.profiles, name)
      ? name
      : this.selectedProfile;
  }

  private deleteProfile() {
    if (this.selectedProfile === "") return;
    this.profiles = deleteFilterProfile(this.selectedProfile);
    this.selectedProfile = "";
    this.defaultProfile = loadDefaultFilterProfile(this.profiles);
  }

  private setDefaultProfile(name: string) {
    saveDefaultFilterProfile(name);
    this.defaultProfile = loadDefaultFilterProfile(this.profiles);
  }

  // Silent backstop, mirroring the homepage buttons: an invalid username can't
  // start a game, and the input itself surfaces the reason.
  private canPlay(): boolean {
    const usernameInput = document.querySelector(
      "username-input",
    ) as UsernameInput | null;
    return usernameInput ? usernameInput.canPlay() : true;
  }

  private join(lobby: PublicGameInfo) {
    if (!this.canPlay()) return;
    this.close();

    // Hosted lobbies are private games a subscriber listed publicly: joining
    // one goes through the join modal's tracking flow, not the public path.
    if (lobby.publicGameType === "hosted") {
      whenModalLoaded("join-lobby-modal", () =>
        (
          document.querySelector("join-lobby-modal") as JoinLobbyModal | null
        )?.open({ lobbyId: lobby.gameID }),
      );
      return;
    }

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

function toggle<T extends string>(values: T[], value: T): T[] {
  return values.includes(value)
    ? values.filter((v) => v !== value)
    : [...values, value];
}

function mapName(map: MapInfo): string {
  return translateText(map.translationKey);
}

/** Maps whose name or id contains the query, name-prefix matches first. */
function searchMaps(query: string): MapInfo[] {
  return listedMaps
    .map((map) => ({ map, name: mapName(map) }))
    .filter(
      ({ map, name }) =>
        name.toLowerCase().includes(query) ||
        map.id.toLowerCase().includes(query),
    )
    .sort(
      (a, b) =>
        Number(!a.name.toLowerCase().startsWith(query)) -
          Number(!b.name.toLowerCase().startsWith(query)) ||
        a.name.localeCompare(b.name),
    )
    .map(({ map }) => map);
}

function boundValue(value: number | null): string {
  return value === null ? "" : String(value);
}

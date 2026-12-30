import {
  BuildableUnit,
  BuildMenus,
  Gold,
  PlayerBuildableUnitType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { renderNumber } from "@openfront/engine-lib/Format";
import { EventBus } from "@openfront/shared/EventBus";
import { html, LitElement, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import "../../components/OfIcon";
import type { OfIconName } from "../../components/OfIcon";
import { Controller } from "../../Controller";
import {
  ConfirmGhostStructureEvent,
  InputHandler,
  ToggleBuildMaxEvent,
  ToggleStructureEvent,
  TouchGhostPlacementMoveEvent,
  TouchGhostPlacementSelectEvent,
  highlightTypesForUnit,
  isForwardedTouchClick,
} from "../../InputHandler";
import { KeyboardLayoutController } from "../../KeyboardLayout";
import { KEYBOARD_DETECTED_EVENT, Platform } from "../../Platform";
import { UIState } from "../../UIState";
import { UserSettings } from "../../UserSettings";
import { resolveKeybindLabel, translateText } from "../../Utils";
import { GameView } from "../../view";
import type { PlayerView } from "../../view/PlayerView";
import { keepPressKeysFromGame } from "../HudKeys";

/** Why a unit can or cannot be picked: no gold for it, or something it needs is missing. */
type BuildState = "ready" | "poor" | "locked";

/** What picking a unit depends on, read once per render. */
interface BuildNeeds {
  gold: Gold;
  hasSilo: boolean;
  hasPort: boolean;
}

type UnitDetails = {
  unitType: PlayerBuildableUnitType;
  structureKey: string;
  hotkey: string;
  element: HTMLElement;
};

// Keep a real border for the tutorial's highlight. On short portrait screens
// the eleven tiles shrink to keep more of them in view.
const TILE =
  "relative flex w-full items-center justify-center rounded-sm border cursor-pointer h-8 lg:min-w-10 lg:px-0.5 side-bar:h-[clamp(2rem,calc((100dvh/var(--hud-zoom,1)-6.75rem)/12),2.75rem)] side-bar:min-w-9 focus-visible:outline-2 focus-visible:-outline-offset-2 motion-safe:transition-colors";
const TILE_SELECTION = {
  idle: "border-transparent bg-atlas-ink text-atlas-paper focus-visible:outline-atlas-paper pointer-fine:hover:bg-atlas-raised active:bg-atlas-raised",
  selected:
    "border-atlas-amber bg-atlas-amber text-atlas-ink focus-visible:outline-atlas-ink pointer-fine:hover:bg-atlas-amber-hover",
} as const;
const ICON_STATE: Record<BuildState, string> = {
  ready: "",
  poor: "opacity-75",
  locked: "opacity-55",
};
const BADGE = "absolute end-0.5 bottom-0.5";
const REASON_STATE: Record<Exclude<BuildState, "ready">, string> = {
  poor: "text-orange-300",
  locked: "text-atlas-paper/80",
};
// The price in the details takes the warning colour when you cannot afford
// the unit.
const DETAILS_PRICE: Record<BuildState, string> = {
  ready: "text-atlas-amber",
  poor: "text-orange-300",
  locked: "text-atlas-amber",
};
// In the corner, out of the tile's flow, so it does not push the icon aside.
const HOTKEY =
  "absolute top-0.5 start-0.5 max-w-full truncate text-[9px] leading-none opacity-75";
const COUNT = "hidden lg:inline text-xs leading-none tabular-nums hud-caps";
const COUNT_EMPTY = "opacity-70";

/** How long a build button has to be held before it shows its details (cost etc.) */
const PEEK_HOLD_MS = 450;
/** How long the details stay up after the browser cancels the touch itself. */
const PEEK_GRACE_MS = 1200;

// A unit dragged from the bar sits this far above the finger (about 7mm on a
// phone), so the finger doesn't hide where it will be built.
const DRAG_GHOST_LIFT_PX = 44;

@customElement("unit-display")
export class UnitDisplay extends LitElement implements Controller {
  public game: GameView;
  public eventBus: EventBus;
  public uiState: UIState;
  public inputHandler: InputHandler;
  private playerBuildables: BuildableUnit[] | null = null;
  // What this render builds from, read once in willUpdate().
  private needs: BuildNeeds = { gold: 0n, hasSilo: false, hasPort: false };
  // drawnState() as of the bar's last render, whatever asked for it.
  private lastDrawnState: string | null = null;
  // A measure of the hidden actions waits for the next frame.
  private measureQueued = false;
  private keybinds: Record<string, { value: string; key: string }> = {};
  private keyboardLayout = new KeyboardLayoutController(this);
  private _cities = 0;
  private _warships = 0;
  private _factories = 0;
  private _reactors = 0;
  private _missileSilo = 0;
  private _port = 0;
  private _defensePost = 0;
  private _samLauncher = 0;
  private allDisabled = false;
  private enabledUnitCount = 0;
  private tutorialMode = false;
  private _hoveredUnitTooltip: UnitDetails | null = null;
  private _focusedUnitTooltip: UnitDetails | null = null;
  /**
   * The unit the player is holding down. A touch device has no hover, so a
   * press-and-hold is how the cost and description are read before the unit
   * is picked.
   */
  private _peekedUnitTooltip: UnitDetails | null = null;
  private peekTimer: ReturnType<typeof setTimeout> | null = null;
  private peekGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressNextClick = false;
  // Keep the hold's release click suppressed, but not a later physical click.
  private suppressReleaseClick = false;
  private lastTouchClickItem: HTMLElement | null = null;
  private peekPointerId: number | null = null;
  private peekTouchIdentifier: number | null = null;
  private activeTouchIdentifiers = new Set<number>();
  // Where the tooltip is centred along the bar, in the bar's own coordinates:
  // x for the bottom row, y for the side column. Kept for the clamp after the
  // render, since the tooltip cannot be measured before it exists.
  private _tooltipCenter: number | null = null;
  private tutorialHighlight: PlayerBuildableUnitType | null = null;
  // Whether the build bar has actions hidden off either edge. The fade on that
  // edge tells the player there is more to scroll to.
  private moreActionsStart = false;
  private moreActionsEnd = false;
  private observedScroller: HTMLElement | null = null;
  // Tells when the bar or its actions change size, which can hide actions
  // off an edge or bring them back.
  private scrollerResize: ResizeObserver | null = null;
  // Below lg in portrait the bar is a column on the right edge of the
  // screen, scrolling up and down; everywhere else it is a row in the bottom
  // panel. Matches the `side-bar:` variant (styles.css) used by the bar and
  // its host in index.html. Kept: a list's `matches` follows the window.
  private readonly sideBarQuery: MediaQueryList | null =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(width < 64rem) and (orientation: portrait)")
      : null;
  private windowListenersAttached = false;
  /**
   * A touch on a build button that may become a drag onto the map. It
   * becomes active once the finger leaves the bar: the unit is picked and
   * its ghost follows the finger. Letting go on the map builds there; letting
   * go back over the bar cancels.
   */
  private placeDrag: {
    pointerId: number;
    unitType: PlayerBuildableUnitType;
    active: boolean;
  } | null = null;

  createRenderRoot() {
    return this;
  }

  init() {
    const config = this.game.config();
    const userSettings = new UserSettings();

    this.keybinds = userSettings.parsedUserKeybinds();

    this.eventBus?.on(ToggleBuildMaxEvent, (e) => {
      this.uiState.buildMax = e.buildMax;
      this.requestUpdate();
    });

    this.tutorialMode = config.gameConfig().tutorial ?? false;
    // The bar is hidden on small screens, where the radial menu builds, but
    // the onboarding tutorial fires its atom bomb from here on every screen.
    if (this.tutorialMode) this.classList.remove("hidden");

    this.enabledUnitCount = BuildMenus.types.filter((unitType) =>
      this.isUnitDisplayed(unitType),
    ).length;
    this.allDisabled = this.enabledUnitCount === 0;
    this.requestUpdate();
  }

  connectedCallback() {
    super.connectedCallback();
    if (this.windowListenersAttached) return;
    window.addEventListener("resize", this.onLayoutChange);
    window.addEventListener(
      KEYBOARD_DETECTED_EVENT,
      this.handleKeyboardDetected,
    );
    document.addEventListener("pointerdown", this.handleDocumentPointerDown);
    document.addEventListener("pointermove", this.handleDocumentPointerMove);
    document.addEventListener("pointerup", this.handleDocumentPointerUp);
    document.addEventListener(
      "pointercancel",
      this.handleDocumentPointerCancel,
    );
    document.addEventListener("touchstart", this.handlePeekTouchEvent, true);
    document.addEventListener("touchend", this.handlePeekTouchEvent, true);
    document.addEventListener("touchcancel", this.handlePeekTouchEvent, true);
    this.windowListenersAttached = true;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("resize", this.onLayoutChange);
    window.removeEventListener(
      KEYBOARD_DETECTED_EVENT,
      this.handleKeyboardDetected,
    );
    document.removeEventListener("pointerdown", this.handleDocumentPointerDown);
    document.removeEventListener("pointermove", this.handleDocumentPointerMove);
    document.removeEventListener("pointerup", this.handleDocumentPointerUp);
    document.removeEventListener(
      "pointercancel",
      this.handleDocumentPointerCancel,
    );
    document.removeEventListener("touchstart", this.handlePeekTouchEvent, true);
    document.removeEventListener("touchend", this.handlePeekTouchEvent, true);
    document.removeEventListener(
      "touchcancel",
      this.handlePeekTouchEvent,
      true,
    );
    this.dismissPeek();
    this._hoveredUnitTooltip = null;
    this._focusedUnitTooltip = null;
    this.placeDrag = null;
    this.activeTouchIdentifiers.clear();
    this.suppressNextClick = false;
    this.suppressReleaseClick = false;
    this.clearTouchClickTarget();
    this.scrollerResize?.disconnect();
    this.scrollerResize = null;
    this.observedScroller = null;
    this.windowListenersAttached = false;
  }

  /** The bar moved or resized: the tooltip and the edge fades have to follow. */
  private onLayoutChange = () => {
    this.measureScrollState();
    this.requestUpdate();
  };

  /**
   * A keyboard can show up after the page loaded (a tablet with a Bluetooth
   * keyboard, a desktop user who only now typed). Show the hotkeys from then on.
   */
  private handleKeyboardDetected = () => {
    this.requestUpdate();
  };

  /**
   * Holding a build button shows its cost and description. Touch devices have
   * no hover, and a tap selects the unit right away, so the details need a
   * press of their own.
   */
  private startPeek = (
    event: PointerEvent,
    unitType: PlayerBuildableUnitType,
    structureKey: string,
    hotkey: string,
  ) => {
    if (event.pointerType !== "touch") return;
    // A new press replaces the peek of the previous one.
    this.dismissPeek();
    this.peekPointerId = event.pointerId;
    // The press that follows is a new gesture: it may select the unit.
    this.suppressNextClick = false;
    const element = event.currentTarget as HTMLElement;
    this.peekTimer = setTimeout(() => {
      this.peekTimer = null;
      // The hold becomes a peek: releasing it must not select the unit.
      this.suppressNextClick = true;
      this._peekedUnitTooltip = { unitType, structureKey, hotkey, element };
      this.requestUpdate();
    }, PEEK_HOLD_MS);
  };

  private cancelPeekTimer() {
    if (this.peekTimer === null) return;
    clearTimeout(this.peekTimer);
    this.peekTimer = null;
  }

  private dismissPeek() {
    this.cancelPeekTimer();
    this.peekPointerId = null;
    this.peekTouchIdentifier = null;
    if (this.peekGraceTimer !== null) {
      clearTimeout(this.peekGraceTimer);
      this.peekGraceTimer = null;
    }
    if (this._peekedUnitTooltip === null) return;
    this._peekedUnitTooltip = null;
    this.requestUpdate();
  }

  /** A press outside the bar dismisses the peek it opened. */
  private handleDocumentPointerDown = (event: PointerEvent) => {
    this.suppressReleaseClick = false;
    if (event.pointerType !== "touch") this.clearTouchClickTarget();
    if (this._peekedUnitTooltip === null) return;
    const root = this.querySelector(".unit-display-root");
    if (root && event.target instanceof Node && root.contains(event.target)) {
      return;
    }
    this.dismissPeek();
  };

  private armPlaceDrag(event: PointerEvent, unitType: PlayerBuildableUnitType) {
    if (event.pointerType !== "touch") return;
    this.placeDrag = { pointerId: event.pointerId, unitType, active: false };
  }

  private isOverBar(x: number, y: number): boolean {
    const bounds =
      this.querySelector(".unit-display-root")?.getBoundingClientRect();
    return (
      bounds !== undefined &&
      x >= bounds.left &&
      x <= bounds.right &&
      y >= bounds.top &&
      y <= bounds.bottom
    );
  }

  /**
   * The touch keeps its button as target (implicit pointer capture), so its
   * moves arrive here even over the map, and the map's input never sees it.
   */
  private handleDocumentPointerMove = (event: PointerEvent) => {
    const drag = this.placeDrag;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    if (!drag.active) {
      if (this.isOverBar(event.clientX, event.clientY)) return;
      if (!this.canBuild(drag.unitType)) {
        this.placeDrag = null;
        return;
      }
      drag.active = true;
      // A drag is not a hold: no details, and no selection on release.
      this.dismissPeek();
      // Picking the unit that's already held would raise its upgrade
      // multiplier, as a second click does.
      if (this.uiState.ghostStructure !== drag.unitType) {
        this.inputHandler.setGhostStructure(drag.unitType, "GUIclick");
      }
      this.eventBus?.emit(new TouchGhostPlacementSelectEvent());
      this.eventBus?.emit(
        new ToggleStructureEvent(highlightTypesForUnit(drag.unitType)),
      );
      this.requestUpdate();
    }
    this.eventBus?.emit(
      new TouchGhostPlacementMoveEvent(
        event.clientX,
        event.clientY - DRAG_GHOST_LIFT_PX,
      ),
    );
  };

  /**
   * Ends a drag from the bar: a release on the map builds where the ghost
   * is, just above the finger. Either way the unit is dropped afterwards.
   * Returns whether the pointer was dragging, so the hold logic skips it.
   */
  private finishPlaceDrag(event: PointerEvent): boolean {
    const drag = this.placeDrag;
    if (drag === null || drag.pointerId !== event.pointerId) return false;
    this.placeDrag = null;
    if (!drag.active) return false;
    this.suppressReleaseClick = true;
    if (
      event.type === "pointerup" &&
      !this.isOverBar(event.clientX, event.clientY)
    ) {
      this.eventBus?.emit(
        new TouchGhostPlacementMoveEvent(
          event.clientX,
          event.clientY - DRAG_GHOST_LIFT_PX,
        ),
      );
      // Letting go ends the placement: the unit is dropped whether it builds
      // there or not, nukes included.
      this.eventBus?.emit(new ConfirmGhostStructureEvent(true));
    } else {
      this.inputHandler.setGhostStructure(null, "GUIclick");
    }
    this.requestUpdate();
    return true;
  }

  /** Releasing anywhere ends the hold, wherever the finger ended up. */
  private handleDocumentPointerUp = (event: PointerEvent) => {
    if (this.finishPlaceDrag(event)) return;
    if (this.peekPointerId !== event.pointerId) return;
    this.suppressReleaseClick = this.suppressNextClick;
    this.suppressNextClick = false;
    this.cancelPeekTimer();
    this.peekPointerId = null;
    this.peekTouchIdentifier = null;
    // The details are only useful while the button is held down.
    if (this._peekedUnitTooltip !== null) this.dismissPeek();
  };

  /** Pointer cancellation can precede touchend; the touch event ends the peek. */
  private handleDocumentPointerCancel = (event: PointerEvent) => {
    if (this.finishPlaceDrag(event)) return;
    if (this.peekPointerId !== event.pointerId) return;
    this.cancelPeekTimer();
    if (
      this._peekedUnitTooltip !== null &&
      this.activeTouchIdentifiers.size > 1
    ) {
      this.startPeekGraceTimer();
    }
  };

  private handlePeekTouchEvent = (event: TouchEvent) => {
    const root = this.querySelector(".unit-display-root");
    const isInBuildBar =
      event.target instanceof Node && root?.contains(event.target);
    const changedTouches = Array.from(event.changedTouches);

    if (event.type === "touchstart") {
      this.clearTouchClickTarget();
      for (const touch of changedTouches) {
        this.activeTouchIdentifiers.add(touch.identifier);
      }
      if (isInBuildBar && this.peekTouchIdentifier === null) {
        this.peekTouchIdentifier = changedTouches[0]?.identifier ?? null;
      }
    } else {
      if (event.type === "touchend" && isInBuildBar) {
        this.lastTouchClickItem =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>(".unit-display-grid > div")
            : null;
      }
      const trackedTouchEnded = changedTouches.some(
        (touch) => touch.identifier === this.peekTouchIdentifier,
      );
      for (const touch of changedTouches) {
        this.activeTouchIdentifiers.delete(touch.identifier);
      }

      if (!trackedTouchEnded) return;
      this.peekTouchIdentifier = null;
      this.peekPointerId = null;
      this.cancelPeekTimer();
      if (event.type === "touchend") {
        this.suppressReleaseClick ||= this.suppressNextClick;
        this.suppressNextClick = false;
        if (this._peekedUnitTooltip !== null) this.dismissPeek();
      } else {
        this.clearTouchClickTarget();
        this.suppressNextClick = false;
        this.suppressReleaseClick = false;
        if (this._peekedUnitTooltip !== null) {
          this.startPeekGraceTimer();
        }
      }
    }
  };

  private clearTouchClickTarget() {
    this.lastTouchClickItem = null;
  }

  private isTouchClick(event: Event, item: Element | null): boolean {
    const isTouch =
      (event instanceof PointerEvent && event.pointerType === "touch") ||
      isForwardedTouchClick(event) ||
      (event instanceof MouseEvent &&
        event.detail > 0 &&
        item === this.lastTouchClickItem);
    this.clearTouchClickTarget();
    return isTouch;
  }

  private startPeekGraceTimer() {
    if (this.peekGraceTimer !== null) clearTimeout(this.peekGraceTimer);
    this.peekGraceTimer = setTimeout(() => {
      this.peekGraceTimer = null;
      if (this._peekedUnitTooltip !== null) this.dismissPeek();
    }, PEEK_GRACE_MS);
  }

  private onScroll = () => {
    this.measureScrollState();
    // An open tooltip follows its tile.
    if (this.tooltipOpen()) this.requestUpdate();
  };

  private isSideBar(): boolean {
    return this.sideBarQuery?.matches === true;
  }

  /**
   * Track which end of the build bar still hides actions, so the fade can
   * point at it. The bar only scrolls where it does not fit, so on a big
   * screen neither end is marked. Measured when the bar scrolls or changes
   * size, never on a tick: read before a render, the sizes would make the
   * browser lay the page out again ten times a second.
   */
  private measureScrollState() {
    const scroller = this.getScroller();
    if (!scroller) return;
    const [scrolled, visible, total] = this.isSideBar()
      ? [scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight]
      : [scroller.scrollLeft, scroller.clientWidth, scroller.scrollWidth];
    const start = scrolled > 1;
    const end = scrolled + visible < total - 1;
    if (start === this.moreActionsStart && end === this.moreActionsEnd) return;
    this.moreActionsStart = start;
    this.moreActionsEnd = end;
    this.requestUpdate();
  }

  private getScroller(): HTMLElement | null {
    return this.querySelector<HTMLElement>(".unit-display-scroll");
  }

  willUpdate() {
    const player = this.game?.myPlayer();
    this.needs = this.buildNeeds();
    this.lastDrawnState = player ? this.drawnState(player, this.needs) : null;
  }

  updated() {
    const scroller = this.getScroller();
    if (scroller !== this.observedScroller) {
      this.observedScroller = scroller;
      this.watchScroller(scroller);
    }
    this.measureNextFrame();
    this.clampTooltipToViewport();
  }

  /**
   * What a render changed in the tiles (a count, a lock, the hotkeys once a
   * keyboard shows up) can hide actions without resizing the bar or its
   * grid, which the ResizeObserver would see. So the bar is measured again
   * at the next frame, once the browser has laid it out for that frame
   * anyway, never before a render.
   */
  private measureNextFrame() {
    if (this.measureQueued || typeof requestAnimationFrame !== "function") {
      return;
    }
    this.measureQueued = true;
    requestAnimationFrame(() => {
      this.measureQueued = false;
      if (this.isConnected) this.measureScrollState();
    });
  }

  /**
   * A new bar (the first one, or one drawn again after the spawn phase or a
   * death) is measured once it is laid out, then each time it or its actions
   * change size.
   */
  private watchScroller(scroller: HTMLElement | null) {
    this.scrollerResize?.disconnect();
    if (scroller === null) return;
    if (typeof ResizeObserver === "undefined") {
      this.measureScrollState();
      return;
    }
    this.scrollerResize ??= new ResizeObserver(() => this.measureScrollState());
    this.scrollerResize.observe(scroller);
    const grid = scroller.firstElementChild;
    if (grid !== null) this.scrollerResize.observe(grid);
  }

  /**
   * Keep the tooltip on the mobile screen: next to an edge it would
   * otherwise hang off. The bottom row clamps it sideways, the side column
   * up and down.
   */
  private clampTooltipToViewport() {
    const tooltip = this.querySelector<HTMLElement>(".unit-display-tooltip");
    const root = this.querySelector<HTMLElement>(".unit-display-root");
    if (!tooltip || !root || this._tooltipCenter === null) return;
    const rootBounds = root.getBoundingClientRect();
    const tooltipBounds = tooltip.getBoundingClientRect();
    // Measured on screen, placed in the HUD's zoomed pixels.
    const zoom = root.currentCSSZoom ?? 1;
    const center = this._tooltipCenter * zoom;
    const margin = 8;
    if (this.isSideBar()) {
      let top = rootBounds.top + center - tooltipBounds.height / 2;
      const maxTop = window.innerHeight - margin - tooltipBounds.height;
      if (top > maxTop) top = maxTop;
      if (top < margin) top = margin;
      tooltip.style.top = `${(top - rootBounds.top + tooltipBounds.height / 2) / zoom}px`;
      return;
    }
    // The tooltip is centred on the item, so its left edge sits half its
    // width to the left of that centre.
    let left = rootBounds.left + center - tooltipBounds.width / 2;
    const max = window.innerWidth - margin - tooltipBounds.width;
    if (left < margin) left = margin;
    else if (left > max) left = max;
    // The tooltip is pulled left by half its width with the transform, so the
    // style has to put that half back, or the box ends up twice shifted.
    tooltip.style.left = `${(left - rootBounds.left + tooltipBounds.width / 2) / zoom}px`;
  }

  private cost(item: UnitType): Gold {
    for (const bu of this.playerBuildables ?? []) {
      if (bu.type === item) {
        return bu.cost;
      }
    }
    return 0n;
  }

  // gold() makes a new BigInt and units() filters on every call, so a render
  // reads them once here instead of once per tile.
  private buildNeeds(): BuildNeeds {
    const player = this.game?.myPlayer();
    return {
      gold: player?.gold() ?? 0n,
      hasSilo: (player?.units(UnitType.MissileSilo).length ?? 0) > 0,
      hasPort: (player?.units(UnitType.Port).length ?? 0) > 0,
    };
  }

  // A missing silo or port wins over missing gold: more gold would not help.
  private buildState(item: UnitType, needs = this.buildNeeds()): BuildState {
    if (this.game?.config().isUnitDisabled(item)) return "locked";
    switch (item) {
      case UnitType.AtomBomb:
      case UnitType.HydrogenBomb:
      case UnitType.MIRV:
        if (!needs.hasSilo) return "locked";
        break;
      case UnitType.Warship:
        if (!needs.hasPort) return "locked";
        break;
    }
    return this.cost(item) <= needs.gold ? "ready" : "poor";
  }

  private canBuild(item: UnitType): boolean {
    return this.buildState(item) === "ready";
  }

  /** Why a drawn unit cannot be picked. A unit the game disables has no tile. */
  private unbuildableReason(
    item: UnitType,
    state: Exclude<BuildState, "ready">,
  ): string {
    if (state === "poor") return translateText("build_menu.not_enough_money");
    return translateText("build_menu.requires", {
      unit: translateText(
        item === UnitType.Warship ? "unit_type.port" : "unit_type.missile_silo",
      ),
    });
  }

  private isUnitDisplayed(unitType: PlayerBuildableUnitType): boolean {
    return (
      !this.game.config().isUnitDisabled(unitType) &&
      (!this.tutorialMode || unitType === UnitType.AtomBomb)
    );
  }

  tick() {
    const player = this.game?.myPlayer();
    if (!player) return;
    player
      .buildables(undefined, BuildMenus.types)
      .then((buildables) => {
        this.playerBuildables = buildables;
      })
      .catch((error) => console.warn("Failed to refresh unit costs", error));
    this._cities = player.totalUnitLevels(UnitType.City);
    this._missileSilo = player.totalUnitLevels(UnitType.MissileSilo);
    this._port = player.totalUnitLevels(UnitType.Port);
    this._defensePost = player.totalUnitLevels(UnitType.DefensePost);
    this._samLauncher = player.totalUnitLevels(UnitType.SAMLauncher);
    this._factories = player.totalUnitLevels(UnitType.Factory);
    this._reactors = player.totalUnitLevels(UnitType.Reactor);
    this._warships = player.totalUnitLevels(UnitType.Warship);
    // Most ticks change nothing the bar shows: it draws again only when
    // something did since it last drew, or while a tooltip (with its live
    // cost) is open.
    if (this.drawnState(player) === this.lastDrawnState && !this.tooltipOpen())
      return;
    this.requestUpdate();
  }

  private tooltipOpen(): boolean {
    return (
      this._hoveredUnitTooltip !== null || this._peekedUnitTooltip !== null
    );
  }

  /**
   * What the bar draws from the game, as a string to compare between ticks:
   * whether it shows, the counts, which unit is held, and each unit's state
   * (locked, too dear or ready).
   */
  private drawnState(player: PlayerView, needs = this.buildNeeds()): string {
    return [
      this.game.inSpawnPhase(),
      player.isAlive(),
      needs.hasSilo,
      this.uiState?.ghostStructure,
      this.uiState?.buildMax,
      this._cities,
      this._factories,
      this._reactors,
      this._port,
      this._defensePost,
      this._missileSilo,
      this._samLauncher,
      this._warships,
      ...BuildMenus.types.map((type) => this.buildState(type, needs)),
    ].join();
  }

  render() {
    const myPlayer = this.game?.myPlayer();
    if (
      !this.game ||
      !myPlayer ||
      this.game.inSpawnPhase() ||
      !myPlayer.isAlive()
    ) {
      return null;
    }
    if (this.allDisabled) {
      return null;
    }
    // The onboarding tutorial's one build is the atom bomb, fired from the
    // nation's silo once captured.
    if (
      this.tutorialMode &&
      myPlayer.units(UnitType.MissileSilo).length === 0
    ) {
      return null;
    }
    const needs = this.needs;
    // A row in the bottom panel: below the control panel from lg up, above
    // it on landscape phones (index.html orders it), spread over the panel's
    // width there. Below lg in portrait (side-bar) it is a column on the
    // right edge of the screen, where index.html fixes the host.
    return html`
      <div
        class="unit-display-root relative w-full px-2 pb-1.5 pt-0.5 side-bar:w-auto side-bar:rounded-l-md side-bar:bg-atlas-panel side-bar:p-1
          ${this.moreActionsStart ? "unit-display-more-start" : ""}
          ${this.moreActionsEnd ? "unit-display-more-end" : ""}"
        data-radial-click-through
        @contextmenu=${(event: Event) => event.preventDefault()}
      >
        <div
          class="flex items-center gap-0.5 lg:justify-center lg:gap-0.75 side-bar:flex-col side-bar:items-stretch"
        >
          ${this.renderMaxToggle()}
          <div
            class="unit-display-scroll min-w-0 flex-1 lg:flex-none overflow-x-auto overflow-y-hidden overscroll-x-contain touch-none lg:overflow-visible side-bar:overflow-x-hidden side-bar:overflow-y-auto side-bar:overscroll-y-contain side-bar:max-h-[calc(100dvh/var(--hud-zoom,1)-8.5rem)]"
            @scroll=${this.onScroll}
          >
            <div
              class="unit-display-grid grid gap-0.5 lg:gap-0.75 grid-rows-1 grid-flow-col auto-cols-fr lg:auto-cols-max lg:w-fit lg:mx-auto side-bar:grid-rows-none side-bar:grid-flow-row side-bar:grid-cols-1"
              role="group"
              aria-label=${translateText("user_setting.build_controls")}
            >
              ${this.renderUnitItem(
                "city",
                this._cities,
                UnitType.City,
                "city",
                this.getHotkey("buildCity", "Digit1"),
                needs,
              )}
              ${this.renderUnitItem(
                "factory",
                this._factories,
                UnitType.Factory,
                "factory",
                this.getHotkey("buildFactory", "Digit2"),
                needs,
              )}
              ${this.renderUnitItem(
                "reactor",
                this._reactors,
                UnitType.Reactor,
                "reactor",
                this.getHotkey("buildReactor", "KeyH"),
                needs,
              )}
              ${this.renderUnitItem(
                "port",
                this._port,
                UnitType.Port,
                "port",
                this.getHotkey("buildPort", "Digit3"),
                needs,
              )}
              ${this.renderUnitItem(
                "shield",
                this._defensePost,
                UnitType.DefensePost,
                "defense_post",
                this.getHotkey("buildDefensePost", "Digit4"),
                needs,
              )}
              ${this.renderUnitItem(
                "missile-silo",
                this._missileSilo,
                UnitType.MissileSilo,
                "missile_silo",
                this.getHotkey("buildMissileSilo", "Digit5"),
                needs,
              )}
              ${this.renderUnitItem(
                "sam-launcher",
                this._samLauncher,
                UnitType.SAMLauncher,
                "sam_launcher",
                this.getHotkey("buildSamLauncher", "Digit6"),
                needs,
              )}
              ${this.renderUnitItem(
                "warship",
                this._warships,
                UnitType.Warship,
                "warship",
                this.getHotkey("buildWarship", "Digit7"),
                needs,
              )}
              ${this.renderUnitItem(
                "atom-bomb",
                null,
                UnitType.AtomBomb,
                "atom_bomb",
                this.getHotkey("buildAtomBomb", "Digit8"),
                needs,
              )}
              ${this.renderUnitItem(
                "hydrogen-bomb",
                null,
                UnitType.HydrogenBomb,
                "hydrogen_bomb",
                this.getHotkey("buildHydrogenBomb", "Digit9"),
                needs,
              )}
              ${this.renderUnitItem(
                "mirv",
                null,
                UnitType.MIRV,
                "mirv",
                this.getHotkey("buildMIRV", "Digit0"),
                needs,
              )}
            </div>
          </div>
        </div>
        ${this.renderUnitTooltip(needs)}
      </div>
    `;
  }

  // Max mode sits beside the bar's scroller, so it is in reach however far
  // the units are scrolled. The tutorial has a single build: nothing to max.
  private renderMaxToggle() {
    if (this.tutorialMode) return nothing;
    const on = this.uiState?.buildMax === true;
    const hotkey = this.getHotkey("toggleBuildMax", "Backquote")
      .replace("Backquote", "`")
      .replace(/Digit|Key/, "")
      .toUpperCase();
    return html`
      <button
        type="button"
        data-build-max
        class="${TILE.replace("w-full", "w-11 side-bar:w-full")} ${TILE_SELECTION[on ? "selected" : "idle"]} shrink-0 text-xs font-bold"
        aria-pressed=${on}
        aria-label=${translateText("bulk_buy.max_mode")}
        title=${translateText("bulk_buy.max_mode_desc")}
        @click=${(event: MouseEvent) => {
          if (event.detail > 0) (event.currentTarget as HTMLElement).blur();
          this.eventBus?.emit(new ToggleBuildMaxEvent(!on));
        }}
        @keydown=${keepPressKeysFromGame}
        @keyup=${keepPressKeysFromGame}
      >
        ${
          hotkey
            ? html`<span aria-hidden="true" class=${HOTKEY}>${hotkey}</span>`
            : nothing
        }
        ${translateText("bulk_buy.max")}
      </button>
    `;
  }

  private getHotkey(action: string, defaultCode: string): string {
    // Without a keyboard the hotkeys cannot be used, so don't resolve them
    // (or the keyboard layout behind them) and don't show them.
    if (!Platform.hasKeyboard) return "";
    return resolveKeybindLabel(
      this.keybinds[action],
      defaultCode,
      this.keyboardLayout.map,
    );
  }

  private renderUnitItem(
    icon: OfIconName,
    number: number | null,
    unitType: PlayerBuildableUnitType,
    structureKey: string,
    hotkey: string,
    needs: BuildNeeds,
  ) {
    if (!this.isUnitDisplayed(unitType)) {
      return html``;
    }
    const selected = this.uiState.ghostStructure === unitType;
    const state = this.buildState(unitType, needs);
    const name = translateText("unit_type." + structureKey);
    const highlighted = this.tutorialHighlight === unitType;
    // The label stands in for what the tile holds, so the count goes in it.
    const label = [
      name,
      ...(number !== null && state !== "locked" ? [renderNumber(number)] : []),
      ...(state === "ready" ? [] : [this.unbuildableReason(unitType, state)]),
    ].join(", ");
    const displayHotkey = hotkey
      .replace("Digit", "")
      .replace("Key", "")
      .toUpperCase();
    const detailsFor = (event: Event): UnitDetails => ({
      unitType,
      structureKey,
      hotkey,
      element: event.currentTarget as HTMLElement,
    });

    return html`
      <div
        class="flex flex-col items-center relative"
        data-unit=${structureKey}
        @mouseenter=${(event: MouseEvent) => {
          this._hoveredUnitTooltip = detailsFor(event);
          this.requestUpdate();
        }}
        @mouseleave=${() => {
          this._hoveredUnitTooltip = null;
          this.requestUpdate();
        }}
        @pointerdown=${(event: PointerEvent) => {
          this.startPeek(event, unitType, structureKey, hotkey);
          this.armPlaceDrag(event, unitType);
        }}
      >
        <button
          type="button"
          class="${TILE} ${TILE_SELECTION[selected ? "selected" : "idle"]} ${
            highlighted ? "tutorial-highlight" : ""
          }"
          aria-label=${label}
          aria-describedby=${
            !this._peekedUnitTooltip &&
            this._focusedUnitTooltip?.unitType === unitType
              ? "build-unit-tooltip"
              : nothing
          }
          aria-pressed=${selected}
          aria-disabled=${!selected && state !== "ready"}
          data-build-state=${state}
          @click=${(event: MouseEvent) =>
            this.onUnitClick(event, detailsFor(event), selected)}
          @focus=${(event: FocusEvent) => {
            const details = detailsFor(event);
            if (details.element.matches(":focus-visible")) {
              this._focusedUnitTooltip = details;
              this.requestUpdate();
            }
          }}
          @blur=${() => {
            this._focusedUnitTooltip = null;
            this.requestUpdate();
          }}
          @keydown=${keepPressKeysFromGame}
          @keyup=${keepPressKeysFromGame}
          @pointerenter=${(event: PointerEvent) =>
            this.onUnitPointerEnter(event, unitType)}
          @pointerleave=${(event: PointerEvent) =>
            this.onUnitPointerLeave(event)}
        >
          ${
            hotkey
              ? html`<span
                  aria-hidden="true"
                  class="unit-display-hotkey ${HOTKEY}"
                >
                  ${displayHotkey}
                </span>`
              : nothing
          }
          <span
            aria-hidden="true"
            class="flex items-center gap-0.5 ${selected ? "" : ICON_STATE[state]}"
          >
            <of-icon
              name=${icon}
              size="20"
              class="side-bar:scale-120"
            ></of-icon>
            ${
              number !== null && state !== "locked"
                ? html`<span
                    data-unit-count
                    class="${COUNT} ${number === 0 ? COUNT_EMPTY : ""}"
                    >${renderNumber(number)}</span
                  >`
                : null
            }
          </span>
          ${
            selected
              ? html`<of-icon
                  name="check"
                  size="9"
                  class=${BADGE}
                  aria-hidden="true"
                ></of-icon>`
              : state === "locked"
                ? html`<of-icon
                    name="lock"
                    size="10"
                    data-unit-lock
                    aria-hidden="true"
                    class=${BADGE}
                  ></of-icon>`
                : state === "poor"
                  ? html`<of-icon
                      name="warning"
                      size="9"
                      class="${BADGE} text-orange-300"
                      aria-hidden="true"
                    ></of-icon>`
                  : nothing
          }
        </button>
      </div>
    `;
  }

  private onUnitClick(
    event: MouseEvent,
    details: UnitDetails,
    selected: boolean,
  ) {
    const { element, unitType } = details;
    const item = element.closest(".unit-display-grid > div");
    const fromTouch = this.isTouchClick(event, item);
    // Pointer users can still press Enter to confirm a ghost on the map.
    if (fromTouch || event.detail > 0) element.blur();
    // A press that turned into a peek shows the details instead of
    // selecting the unit
    if (this.suppressNextClick || this.suppressReleaseClick) {
      this.suppressNextClick = false;
      this.suppressReleaseClick = false;
      return;
    }
    if (selected) {
      this.inputHandler.setGhostStructure(null, "GUIclick");
    } else if (this.canBuild(unitType)) {
      this.inputHandler.setGhostStructure(unitType, "GUIclick");
      if (fromTouch) {
        this.eventBus?.emit(new TouchGhostPlacementSelectEvent());
        this.eventBus?.emit(
          new ToggleStructureEvent(highlightTypesForUnit(unitType)),
        );
      }
    } else if (fromTouch) {
      this.dismissPeek();
      this._peekedUnitTooltip = details;
      this.peekGraceTimer = setTimeout(() => this.dismissPeek(), PEEK_GRACE_MS);
      // Restore the existing selection's map highlight if the tap failed.
      const selectedGhost = this.uiState.ghostStructure;
      this.eventBus?.emit(
        new ToggleStructureEvent(
          selectedGhost === null ? null : highlightTypesForUnit(selectedGhost),
        ),
      );
    }
    this.requestUpdate();
  }

  private onUnitPointerEnter(
    event: PointerEvent,
    unitType: PlayerBuildableUnitType,
  ) {
    if (event.pointerType === "touch") return;
    this.eventBus?.emit(
      new ToggleStructureEvent(highlightTypesForUnit(unitType)),
    );
  }

  private onUnitPointerLeave(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    this.eventBus?.emit(new ToggleStructureEvent(null));
  }

  private renderUnitTooltip(needs: BuildNeeds) {
    // A peek wins over a hover: it is the one the player asked for by
    // holding the button.
    const peek = this._peekedUnitTooltip;
    const focused = this._focusedUnitTooltip;
    const tooltip = peek ?? focused ?? this._hoveredUnitTooltip;
    if (!tooltip) return nothing;
    // The item can go away (a unit gets disabled) while it is hovered.
    if (!tooltip.element.isConnected) return nothing;
    const state = this.buildState(tooltip.unitType, needs);
    const displayHotkey = tooltip.hotkey
      .replace("Digit", "")
      .replace("Key", "")
      .toUpperCase();
    // Measured at render time so the tooltip follows the item when the bar
    // scrolls or the layout changes, instead of staying where it was hovered.
    const root = this.querySelector<HTMLElement>(".unit-display-root");
    const itemBounds = tooltip.element.getBoundingClientRect();
    const rootBounds = root?.getBoundingClientRect();
    // The bounds are on screen; left and top are in the HUD's zoomed pixels.
    const zoom = root?.currentCSSZoom ?? 1;
    const sideBar = this.isSideBar();
    let left: number;
    let top: number;
    let placement: string;
    if (sideBar) {
      // Left of the item, centred on it, so it doesn't cover the bar.
      left = (itemBounds.left - (rootBounds?.left ?? 0)) / zoom - 6;
      top =
        (itemBounds.top + itemBounds.height / 2 - (rootBounds?.top ?? 0)) /
        zoom;
      placement =
        "-translate-x-full -translate-y-1/2 max-w-[min(16rem,100vw/var(--hud-zoom,1)_-_5rem)]";
      this._tooltipCenter = top;
    } else {
      left =
        (itemBounds.left + itemBounds.width / 2 - (rootBounds?.left ?? 0)) /
        zoom;
      top = (itemBounds.top - (rootBounds?.top ?? 0)) / zoom - 4;
      placement =
        "-translate-x-1/2 -translate-y-full max-w-[min(100%_-_1rem,100vw/var(--hud-zoom,1)_-_1rem)]";
      this._tooltipCenter = left;
    }

    return html`
      <div
        id="build-unit-tooltip"
        role="tooltip"
        class="unit-display-tooltip ${peek || focused ? "block" : "hidden pointer-fine:block"} absolute ${placement} text-atlas-paper/80 text-start w-max break-words text-xs bg-atlas-ink border border-atlas-paper/20 rounded-md p-2.5 z-[100] pointer-events-none"
        style=${`left: ${left}px; top: ${top}px;`}
      >
        <div class="font-semibold text-sm text-atlas-paper mb-1">
          ${translateText("unit_type." + tooltip.structureKey)}${
            tooltip.hotkey ? ` [${displayHotkey}]` : ""
          }
        </div>
        <div>${translateText("build_menu.desc." + tooltip.structureKey)}</div>
        ${
          tooltip.unitType === UnitType.Warship && Platform.hasKeyboard
            ? html`<div
                class="mt-1 py-1 text-xs text-atlas-paper/80 border-t border-atlas-paper/15"
              >
                ⇧ ${translateText("build_menu.warship_shift_hint")}
              </div>`
            : null
        }
        ${
          state === "ready"
            ? nothing
            : html`<div class="mt-1 ${REASON_STATE[state]}">
                ${this.unbuildableReason(tooltip.unitType, state)}
              </div>`
        }
        <div class="mt-1 flex items-center gap-1 tabular-nums">
          <of-icon name="gold" size="13"></of-icon>
          <span class=${DETAILS_PRICE[state]}
            >${renderNumber(this.cost(tooltip.unitType))}</span
          >
        </div>
      </div>
    `;
  }
}

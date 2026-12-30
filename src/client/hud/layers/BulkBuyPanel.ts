import {
  BULK_UPGRADE_TYPES,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { renderNumber } from "@openfront/engine-lib/Format";
import { EventBus } from "@openfront/shared/EventBus";
import { LitElement, html } from "lit";
import { customElement, state } from "lit/decorators.js";
import "../../components/OfIcon";
import { Controller } from "../../Controller";
import { ArmMaxBuildEvent, BuildMaxWarshipsEvent } from "../../InputHandler";
import { SendMaxUpgradeIntentEvent } from "../../Transport";
import { translateText } from "../../Utils";
import { GameView } from "../../view";
import { handleDisclosureKey } from "../HudKeys";
import { PanelDrag } from "./lib/PanelDrag";

const POS_KEY = "bulkBuyPanelPos";
const LABELS: Partial<Record<UnitType, string>> = {
  [UnitType.City]: "Cities",
  [UnitType.Port]: "Ports",
  [UnitType.Factory]: "Factories",
  [UnitType.SAMLauncher]: "SAMs",
  [UnitType.MissileSilo]: "Missile silos",
};
// A buy shows "no gold" if no level lands within this many ms.
const RESULT_TIMEOUT_MS = 3000;
const BUY_ROW =
  "flex h-9 items-center justify-between rounded-sm px-2 text-start hover:bg-atlas-raised disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-atlas-amber";

interface Row {
  type: UnitType;
  count: number;
  levels: number;
  enabled: boolean;
}

interface Pending {
  types: readonly UnitType[];
  levels: number;
  sentAt: number;
}

// Draggable panel (center left by default) that spends all gold on upgrades
// in one max_upgrade intent. The engine prices and applies every level, so a
// click costs one message and one tick, whatever the amount.
@customElement("bulk-buy-panel")
export class BulkBuyPanel extends LitElement implements Controller {
  public game: GameView;
  public eventBus: EventBus;

  @state() private rows: Row[] = [];
  @state() private gold = 0n;
  @state() private visible = false;
  @state() private message = "";
  // Warships owned, and whether one can be built (warships on, a port done).
  @state() private warships = 0;
  @state() private canBuildWarships = false;
  // Loaded silo slots: the most MIRVs that can leave now.
  @state() private readyMissiles = 0;

  private pending: Pending | null = null;
  private lastKey = "";
  private readonly drag = new PanelDrag(this, POS_KEY, ".bulk-buy-panel");

  createRenderRoot() {
    return this;
  }

  init() {}

  getTickIntervalMs() {
    return 250;
  }

  tick() {
    const me = this.game?.myPlayer();
    const visible = !!me && me.isAlive() && !this.game.inSpawnPhase();
    if (!visible || !me) {
      this.visible = false;
      return;
    }
    const config = this.game.config();
    const units = me.units(...BULK_UPGRADE_TYPES);
    const rows = BULK_UPGRADE_TYPES.map((type) => {
      let count = 0;
      let levels = 0;
      for (const u of units) {
        if (u.type() !== type || u.isUnderConstruction()) continue;
        count++;
        levels += u.level();
      }
      return { type, count, levels, enabled: !config.isUnitDisabled(type) };
    });
    this.resolvePending(rows);
    const warships = me.units(UnitType.Warship).length;
    const canBuildWarships =
      !config.isUnitDisabled(UnitType.Warship) &&
      me
        .units(UnitType.Port)
        .some((p) => p.isActive() && !p.isUnderConstruction());

    const readyMissiles = me.readyMissileCount();

    // Re-render only when something shown has changed.
    const gold = me.gold();
    const key = `${gold}|${readyMissiles}|${warships}|${canBuildWarships}|${rows.map((r) => `${r.count}:${r.levels}`).join(",")}`;
    this.visible = true;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.rows = rows;
    this.gold = gold;
    this.warships = warships;
    this.canBuildWarships = canBuildWarships;
    this.readyMissiles = readyMissiles;
  }

  private resolvePending(rows: Row[]) {
    const p = this.pending;
    if (p === null) return;
    const now = sumLevels(rows, p.types);
    if (now > p.levels) {
      this.message = `+${now - p.levels} levels`;
      this.pending = null;
    } else if (performance.now() - p.sentAt > RESULT_TIMEOUT_MS) {
      this.message = "Not enough gold";
      this.pending = null;
    }
  }

  private buy(types: readonly UnitType[]) {
    const owned = types.filter((t) =>
      this.rows.some((r) => r.type === t && r.enabled && r.count > 0),
    );
    if (owned.length === 0) {
      this.message = "Nothing to upgrade";
      return;
    }
    this.pending = {
      types: owned,
      levels: sumLevels(this.rows, owned),
      sentAt: performance.now(),
    };
    this.message = "Buying…";
    this.eventBus.emit(new SendMaxUpgradeIntentEvent(owned));
  }

  render() {
    if (!this.visible) return html``;
    const place = this.drag.style("left:12px;");
    const anyOwned = this.rows.some((r) => r.enabled && r.count > 0);
    return html`
      <details
        name="game-economy"
        class="bulk-buy-panel group fixed z-[1000] open:z-[1001] w-max max-w-[calc(100vw-1.5rem)] open:w-60 max-h-[calc(100dvh-2rem)] overflow-auto rounded-md border border-atlas-paper/15 bg-atlas-panel text-sm text-atlas-paper select-none ${
          this.drag.pos
            ? ""
            : "top-[calc(50%-2.5rem)] open:top-1/2 open:-translate-y-1/2"
        }"
        style=${place}
        @toggle=${() => this.drag.clampToViewport()}
        @keydown=${handleDisclosureKey}
        @keyup=${handleDisclosureKey}
        @contextmenu=${(e: Event) => e.preventDefault()}
      >
        <summary
          class="sticky top-0 z-10 flex min-h-9 cursor-pointer list-none items-center gap-2 bg-atlas-panel px-2.5 font-semibold hover:bg-atlas-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-atlas-amber [&::-webkit-details-marker]:hidden"
        >
          <of-icon name="gold" size="14"></of-icon>
          ${translateText("bulk_buy.title")}
          <of-icon
            name="chevron-right"
            size="12"
            class="ms-auto group-open:rotate-90"
          ></of-icon>
        </summary>
        <div
          class="flex cursor-move items-center justify-between border-t border-atlas-paper/15 px-3 py-2 touch-none"
          @pointerdown=${this.drag.handlers.pointerdown}
          @pointermove=${this.drag.handlers.pointermove}
          @pointerup=${this.drag.handlers.pointerup}
          @pointercancel=${this.drag.handlers.pointercancel}
        >
          <span>${translateText("leaderboard.gold")}</span>
          <span class="tabular-nums text-atlas-amber"
            >${renderNumber(this.gold)}</span
          >
        </div>
        <div class="flex flex-col px-2 pb-3">
          ${this.rows
            .filter((r) => r.enabled)
            .map(
              (r) => html`
                <button
                  class=${BUY_ROW}
                  ?disabled=${r.count === 0}
                  title="Spend all gold on ${
                    LABELS[r.type]
                  } upgrades, spread equally"
                  @click=${() => this.buy([r.type])}
                >
                  <span>Max ${LABELS[r.type]}</span>
                  <span class="text-xs tabular-nums text-atlas-paper/75"
                    >${r.count} · L${r.levels}</span
                  >
                </button>
              `,
            )}
          <button
            class="mt-2 h-9 rounded-sm bg-atlas-amber px-3 font-semibold text-atlas-ink hover:bg-atlas-amber-hover disabled:cursor-not-allowed disabled:bg-atlas-raised disabled:text-atlas-paper/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-atlas-amber"
            ?disabled=${!anyOwned}
            title="Spend all gold on upgrades, spread equally over every building you own"
            @click=${() => this.buy(BULK_UPGRADE_TYPES)}
          >
            Max all, equal
          </button>
          ${
            this.game.config().isUnitDisabled(UnitType.Warship)
              ? ""
              : html`<button
                  class="mt-2 ${BUY_ROW}"
                  ?disabled=${!this.canBuildWarships}
                  title=${translateText("bulk_buy.max_warships_desc")}
                  @click=${() =>
                    this.eventBus.emit(
                      new BuildMaxWarshipsEvent(false, (message) => {
                        this.message = message;
                      }),
                    )}
                >
                  <span>${translateText("bulk_buy.max_warships")}</span>
                  <span class="text-xs tabular-nums text-atlas-paper/75"
                    >${this.warships}</span
                  >
                </button>`
          }
          ${
            this.game.config().isUnitDisabled(UnitType.MIRV)
              ? ""
              : html`<button
                  class=${BUY_ROW}
                  data-max-mirvs
                  ?disabled=${this.readyMissiles === 0}
                  title=${translateText("bulk_buy.max_mirvs_desc")}
                  @click=${() => {
                    this.eventBus.emit(new ArmMaxBuildEvent(UnitType.MIRV));
                    this.message = translateText("bulk_buy.pick_mirv_target");
                  }}
                >
                  <span>${translateText("bulk_buy.max_mirvs")}</span>
                  <span class="text-xs tabular-nums text-atlas-paper/75"
                    >${translateText("bulk_buy.silos_ready", {
                      amount: this.readyMissiles,
                    })}</span
                  >
                </button>`
          }
          ${
            this.message
              ? html`<div
                  role="status"
                  class="px-2 pt-2 text-xs text-atlas-paper/80"
                >
                  ${this.message}
                </div>`
              : ""
          }
        </div>
      </details>
    `;
  }
}

function sumLevels(rows: Row[], types: readonly UnitType[]): number {
  return rows.reduce((a, r) => (types.includes(r.type) ? a + r.levels : a), 0);
}

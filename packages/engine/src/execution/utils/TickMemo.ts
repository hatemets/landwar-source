import { Tick } from "@openfront/engine-api/game/GameTypes";
import { Game } from "../../game/Game";

/**
 * Values computed once per game, tick and key. The nukes of a salvo launch and
 * land together on one tile, so they ask the same costly questions hundreds of
 * times on one tick. Nothing outlives its tick, so snapshots don't need it.
 */
export class TickMemo<V> {
  private readonly games = new WeakMap<
    Game,
    { tick: Tick; values: Map<string, V> }
  >();

  /** This tick's value for `key`, or undefined when there is none yet. */
  get(mg: Game, key: string): V | undefined {
    return this.valuesOf(mg).get(key);
  }

  set(mg: Game, key: string, value: V): V {
    this.valuesOf(mg).set(key, value);
    return value;
  }

  private valuesOf(mg: Game): Map<string, V> {
    const tick = mg.ticks();
    let entry = this.games.get(mg);
    if (entry === undefined || entry.tick !== tick) {
      entry = { tick, values: new Map() };
      this.games.set(mg, entry);
    }
    return entry.values;
  }
}

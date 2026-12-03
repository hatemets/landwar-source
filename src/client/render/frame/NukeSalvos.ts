/**
 * NukeSalvos — groups the nukes of one send from one silo into one salvo.
 *
 * The engine launches every nuke of a send from a silo on the same tick, on
 * the same trajectory (see packages/engine/src/execution/NukeSalvo.ts). The
 * client draws one of them (the leader) with a count card, and hides the
 * rest. When SAMs intercept members, the count drops.
 *
 * Group key: owner, type, launch tile, target tile and departure tick. The
 * launch tile is where the unit was first seen (it waits on its silo) and the
 * departure tick is `firstSeenTick + waitTicks`. Both are the same for every
 * member of a salvo. A unit first seen mid-flight (seek, rejoin) gets its
 * current tile and tick, which still match its fellow members.
 *
 * The tracker writes `salvoHidden` on each member's UnitState, so the passes
 * that walk units (UnitPass, PointLightPass, telegraphs, trails) skip
 * followers without extra plumbing.
 */

import type { UnitState } from "../types";
import { UT_ATOM_BOMB, UT_HYDROGEN_BOMB } from "../types/UnitType";

const SALVO_TYPES: ReadonlySet<string> = new Set([
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
]);

/** One count card, refreshed each tick. Positions come from the leader. */
export interface SalvoCard {
  /** The unit the card follows; its lastPos/pos give the position. */
  leaderId: number;
  ownerID: number;
  count: number;
  /** The count before the last change; fades out while `count` fades in. */
  prevCount: number;
  /** performance.now() of the last count change, or -Infinity. */
  changedAtMs: number;
  /** Launcher vs local player: 0 = self, 1 = ally/teammate, 2 = enemy. */
  relation: number;
}

interface Salvo {
  key: string;
  ownerID: number;
  members: number[];
  leaderId: number;
  count: number;
  prevCount: number;
  changedAtMs: number;
  /** Last tick a death FX / sound was let through, per kind. */
  lastDetonateTick: number;
  lastInterceptTick: number;
}

export class NukeSalvoTracker {
  private readonly salvos = new Map<string, Salvo>();
  private readonly salvoOf = new Map<number, Salvo>();
  /** Cards for salvos of two or more live nukes. Rebuilt each update. */
  readonly cards: SalvoCard[] = [];
  /** Old leader id → new leader id, for trails. Rebuilt each update. */
  readonly handoffs: [number, number][] = [];

  /**
   * Assign new nukes to salvos, recount, pick leaders and flag followers.
   * Call once per tick after unit states are updated.
   */
  update(
    units: ReadonlyMap<number, UnitState>,
    tick: number,
    nowMs: number,
  ): void {
    this.cards.length = 0;
    this.handoffs.length = 0;

    for (const u of units.values()) {
      if (!u.isActive || !SALVO_TYPES.has(u.unitType)) continue;
      if (this.salvoOf.has(u.id) || u.targetTile === null) continue;
      const key = `${u.ownerID}|${u.unitType}|${u.pos}|${u.targetTile}|${tick + u.waitTicks}`;
      let salvo = this.salvos.get(key);
      if (salvo === undefined) {
        salvo = {
          key,
          ownerID: u.ownerID,
          members: [],
          leaderId: u.id,
          count: 0,
          prevCount: 0,
          changedAtMs: -Infinity,
          lastDetonateTick: -1,
          lastInterceptTick: -1,
        };
        this.salvos.set(key, salvo);
      }
      salvo.members.push(u.id);
      salvo.count++;
      salvo.prevCount = salvo.count;
      this.salvoOf.set(u.id, salvo);
    }

    for (const salvo of this.salvos.values()) {
      let alive = 0;
      let firstAlive = -1;
      let present = 0;
      for (const id of salvo.members) {
        const u = units.get(id);
        if (u === undefined) continue;
        present++;
        if (!u.isActive) continue;
        alive++;
        if (firstAlive === -1) firstAlive = id;
      }
      if (present === 0) {
        this.drop(salvo);
        continue;
      }
      if (alive !== salvo.count) {
        salvo.prevCount = salvo.count;
        salvo.count = alive;
        salvo.changedAtMs = nowMs;
      }
      // Keep the leader while it lives. When the last members die together
      // the leader stays, so its death plays the salvo's one FX and sound.
      const leader = units.get(salvo.leaderId);
      if ((leader === undefined || !leader.isActive) && firstAlive !== -1) {
        this.handoffs.push([salvo.leaderId, firstAlive]);
        salvo.leaderId = firstAlive;
      }
      for (const id of salvo.members) {
        const u = units.get(id);
        if (u !== undefined) u.salvoHidden = id !== salvo.leaderId;
      }
      if (salvo.members.length >= 2 && alive >= 1) {
        this.cards.push({
          leaderId: salvo.leaderId,
          ownerID: salvo.ownerID,
          count: salvo.count,
          prevCount: salvo.prevCount,
          changedAtMs: salvo.changedAtMs,
          relation: 2,
        });
      }
    }
  }

  /** True if `id` belongs to a salvo and is not its leader. */
  isFollower(id: number): boolean {
    const salvo = this.salvoOf.get(id);
    return salvo !== undefined && salvo.leaderId !== id;
  }

  /**
   * True for the first death of its kind in a salvo on `tick`: one blast or
   * one interception burst per salvo per tick. Non-salvo units always pass.
   */
  claimDeathFx(id: number, reachedTarget: boolean, tick: number): boolean {
    const salvo = this.salvoOf.get(id);
    if (salvo === undefined) return true;
    if (reachedTarget) {
      if (salvo.lastDetonateTick === tick) return false;
      salvo.lastDetonateTick = tick;
    } else {
      if (salvo.lastInterceptTick === tick) return false;
      salvo.lastInterceptTick = tick;
    }
    return true;
  }

  /** Forget everything (replay seek). */
  reset(): void {
    this.salvos.clear();
    this.salvoOf.clear();
    this.cards.length = 0;
    this.handoffs.length = 0;
  }

  private drop(salvo: Salvo): void {
    this.salvos.delete(salvo.key);
    for (const id of salvo.members) this.salvoOf.delete(id);
  }
}

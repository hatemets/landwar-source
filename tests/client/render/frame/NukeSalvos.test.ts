import { describe, expect, it } from "vitest";
import { NukeSalvoTracker } from "../../../../src/client/render/frame/NukeSalvos";
import type { UnitState } from "../../../../src/client/render/types";
import {
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV_WARHEAD,
} from "../../../../src/client/render/types";

function nuke(id: number, overrides: Partial<UnitState> = {}): UnitState {
  return {
    id,
    unitType: UT_ATOM_BOMB,
    ownerID: 1,
    lastOwnerID: null,
    pos: 10,
    lastPos: 10,
    isActive: true,
    reachedTarget: false,
    retreating: false,
    targetable: true,
    waitTicks: 0,
    markedForDeletion: false,
    health: null,
    underConstruction: false,
    targetUnitId: null,
    targetTile: 500,
    troops: 0,
    missileTimerQueue: [],
    level: 1,
    veterancy: 0,
    hasTrainStation: false,
    trainType: null,
    loaded: null,
    constructionStartTick: null,
    samUpgradeStartTick: null,
    samUpgradeStartRange: null,
    samUpgradeTargetLevel: null,
    samUpgradeDuration: null,
    ...overrides,
  };
}

function mapOf(...us: UnitState[]): Map<number, UnitState> {
  return new Map(us.map((u) => [u.id, u]));
}

describe("NukeSalvoTracker", () => {
  it("groups one send from one silo and hides all but the leader", () => {
    const t = new NukeSalvoTracker();
    const units = mapOf(nuke(1), nuke(2), nuke(3));
    t.update(units, 5, 0);
    expect(units.get(1)!.salvoHidden).toBe(false);
    expect(units.get(2)!.salvoHidden).toBe(true);
    expect(units.get(3)!.salvoHidden).toBe(true);
    expect(t.cards).toEqual([
      expect.objectContaining({ leaderId: 1, count: 3, prevCount: 3 }),
    ]);
  });

  it("keeps sends apart by silo, target, owner, type and departure", () => {
    const t = new NukeSalvoTracker();
    const units = mapOf(
      nuke(1),
      nuke(2),
      nuke(3, { pos: 11, lastPos: 11 }), // other silo
      nuke(4, { targetTile: 501 }), // other target
      nuke(5, { ownerID: 2 }), // other owner
      nuke(6, { unitType: UT_HYDROGEN_BOMB }), // other type
      nuke(7, { waitTicks: 3 }), // departs later
    );
    t.update(units, 5, 0);
    expect(t.cards).toHaveLength(1);
    for (const id of [3, 4, 5, 6, 7]) {
      expect(units.get(id)!.salvoHidden).toBe(false);
    }
  });

  it("does not group MIRV warheads, and gives no card to a lone nuke", () => {
    const t = new NukeSalvoTracker();
    const units = mapOf(
      nuke(1, { unitType: UT_MIRV_WARHEAD }),
      nuke(2, { unitType: UT_MIRV_WARHEAD }),
      nuke(3, { targetTile: 900 }),
    );
    t.update(units, 5, 0);
    expect(t.cards).toHaveLength(0);
    expect(units.get(2)!.salvoHidden).toBeUndefined();
  });

  it("drops the count as members are intercepted and records the change time", () => {
    const t = new NukeSalvoTracker();
    const units = mapOf(nuke(1), nuke(2), nuke(3), nuke(4));
    t.update(units, 5, 0);
    units.get(3)!.isActive = false;
    units.get(4)!.isActive = false;
    t.update(units, 6, 1000);
    expect(t.cards[0]).toMatchObject({
      count: 2,
      prevCount: 4,
      changedAtMs: 1000,
    });
  });

  it("hands the leader role and trail to a survivor when the leader dies", () => {
    const t = new NukeSalvoTracker();
    const units = mapOf(nuke(1), nuke(2), nuke(3));
    t.update(units, 5, 0);
    units.get(1)!.isActive = false;
    t.update(units, 6, 0);
    expect(t.handoffs).toEqual([[1, 2]]);
    expect(units.get(2)!.salvoHidden).toBe(false);
    expect(units.get(3)!.salvoHidden).toBe(true);
    expect(t.cards[0]).toMatchObject({ leaderId: 2, count: 2 });
    expect(t.isFollower(1)).toBe(true);
    expect(t.isFollower(2)).toBe(false);
  });

  it("keeps the card while one nuke of the salvo survives", () => {
    const t = new NukeSalvoTracker();
    const units = mapOf(nuke(1), nuke(2));
    t.update(units, 5, 0);
    units.get(2)!.isActive = false;
    t.update(units, 6, 0);
    expect(t.cards[0]).toMatchObject({ count: 1, prevCount: 2 });
  });

  it("lets one death FX through per salvo, tick and kind", () => {
    const t = new NukeSalvoTracker();
    const units = mapOf(nuke(1), nuke(2), nuke(3), nuke(9, { targetTile: 7 }));
    t.update(units, 5, 0);
    expect(t.claimDeathFx(1, false, 8)).toBe(true);
    expect(t.claimDeathFx(2, false, 8)).toBe(false);
    expect(t.claimDeathFx(3, true, 8)).toBe(true);
    expect(t.claimDeathFx(2, false, 9)).toBe(true);
    // Not in a salvo: always passes.
    expect(t.claimDeathFx(9, true, 8)).toBe(true);
    expect(t.claimDeathFx(42, true, 8)).toBe(true);
  });

  it("forgets a salvo once all its units leave the map", () => {
    const t = new NukeSalvoTracker();
    const units = mapOf(nuke(1), nuke(2));
    t.update(units, 5, 0);
    t.update(new Map(), 6, 0);
    expect(t.cards).toHaveLength(0);
    expect(t.isFollower(2)).toBe(false);
  });

  it("groups waiting nukes by departure tick, not by when they are seen", () => {
    const t = new NukeSalvoTracker();
    const first = mapOf(nuke(1, { waitTicks: 4 }), nuke(2, { waitTicks: 4 }));
    t.update(first, 10, 0);
    // A second send one tick later that leaves on the same tick (wait 3):
    // same silo, same target, same departure — indistinguishable, so it joins.
    first.set(3, nuke(3, { waitTicks: 3 }));
    t.update(first, 11, 0);
    expect(t.cards[0]).toMatchObject({ count: 3 });
  });
});

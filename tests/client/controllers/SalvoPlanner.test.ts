import { describe, expect, it } from "vitest";
import {
  fillSilos,
  samMissilesAt,
  samsOnPath,
  sizeBreakSams,
  type PlannerSam,
  type PlannerSilo,
} from "../../../src/client/controllers/SalvoPlanner";

const MAP_H = 1000;

function sam(x: number, y: number, level: number, r = 100): PlannerSam {
  return { x, y, r, level, firedAt: [] };
}

describe("fillSilos", () => {
  it("fills the nearest silo first, then the next, skipping empty ones", () => {
    const near: PlannerSilo = { x: 90, y: 90, free: 3 };
    const empty: PlannerSilo = { x: 95, y: 95, free: 0 };
    const far: PlannerSilo = { x: 0, y: 0, free: 10 };
    expect(fillSilos([far, empty, near], 100, 100, 5)).toEqual([
      { silo: near, count: 3 },
      { silo: far, count: 2 },
    ]);
  });

  it("stops at the loaded slots", () => {
    const silo: PlannerSilo = { x: 0, y: 0, free: 4 };
    expect(fillSilos([silo], 100, 100, 10)).toEqual([{ silo, count: 4 }]);
  });
});

describe("samsOnPath", () => {
  it("finds SAMs covering the target or the launch end, not mid-flight ones", () => {
    const sams = [
      sam(800, 500, 1, 60), // at the target
      sam(100, 500, 1, 60), // at the silo
      // Far from both ends, where the nuke is untargetable.
      sam(450, 300, 1, 40),
    ];
    const { hit, length } = samsOnPath(100, 500, 800, 500, MAP_H, true, sams);
    expect(hit.sort()).toEqual([0, 1]);
    expect(length).toBeGreaterThan(700);
  });

  it("ignores SAMs off the arc", () => {
    const { hit } = samsOnPath(100, 500, 800, 500, MAP_H, true, [
      sam(800, 900, 5, 50),
    ]);
    expect(hit).toEqual([]);
  });
});

describe("samMissilesAt", () => {
  it("counts missiles reloaded by the arrival tick", () => {
    const s: PlannerSam = { x: 0, y: 0, r: 1, level: 5, firedAt: [10, 50] };
    // At tick 80 with a 90-tick cooldown, both are still reloading.
    expect(samMissilesAt(s, 80, 90)).toBe(3);
    // By tick 110 the first one is back.
    expect(samMissilesAt(s, 110, 90)).toBe(4);
    expect(samMissilesAt(s, 200, 90)).toBe(5);
  });
});

describe("sizeBreakSams", () => {
  const base = {
    dstX: 800,
    dstY: 500,
    mapH: MAP_H,
    directionUp: true,
    nowTick: 0,
    samCooldown: 90,
  };

  it("sends one per SAM missile on the path plus the ones to land", () => {
    const sizing = sizeBreakSams({
      ...base,
      silos: [{ x: 100, y: 500, free: 200 }],
      sams: [sam(800, 500, 70), sam(2000, 2000, 30)],
      extra: 1,
      max: 200,
    });
    expect(sizing).toEqual({ amount: 71, interceptions: 70, canBreak: true });
  });

  it("adds SAMs that only a farther silo's arc crosses", () => {
    const near: PlannerSilo = { x: 700, y: 500, free: 5 };
    const far: PlannerSilo = { x: 100, y: 900, free: 100 };
    const sizing = sizeBreakSams({
      ...base,
      silos: [near, far],
      // One stack by the target; one by the far silo, only on its arc.
      sams: [sam(800, 500, 10), sam(100, 900, 20, 60)],
      extra: 2,
      max: 105,
    });
    // 12 would fit the near silo's 5 slots plus 7 from the far one, whose
    // launch area adds 20 more SAM missiles: 10 + 20 + 2.
    expect(sizing).toEqual({ amount: 32, interceptions: 30, canBreak: true });
  });

  it("reports when the player cannot break the SAMs", () => {
    const sizing = sizeBreakSams({
      ...base,
      silos: [{ x: 100, y: 500, free: 50 }],
      sams: [sam(800, 500, 70)],
      extra: 1,
      max: 50,
    });
    expect(sizing).toEqual({ amount: 50, interceptions: 70, canBreak: false });
  });

  it("counts SAM missiles still reloading at arrival as spent", () => {
    const sizing = sizeBreakSams({
      ...base,
      silos: [{ x: 100, y: 500, free: 100 }],
      sams: [{ ...sam(800, 500, 10), firedAt: [0, 0, 0, 0] }],
      extra: 1,
      max: 100,
    });
    // ~70 ticks of flight: the four fired at tick 0 are not back yet.
    expect(sizing.interceptions).toBe(6);
    expect(sizing.amount).toBe(7);
  });
});

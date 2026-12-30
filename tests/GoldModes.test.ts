import {
  DEFAULT_GOLD_MODE,
  GOLD_MODES,
  toGoldMode,
} from "@openfront/shared/GoldModes";
import { describe, expect, it } from "vitest";

describe("gold modes", () => {
  it("are 10x, 25x, 50x, 100x and 500x", () => {
    expect(GOLD_MODES).toEqual([10, 25, 50, 100, 500]);
  });

  it("keeps a mode, and moves any other multiplier onto one", () => {
    for (const mode of GOLD_MODES) expect(toGoldMode(mode)).toBe(mode);
    expect(toGoldMode(undefined)).toBe(DEFAULT_GOLD_MODE);
    expect(toGoldMode(null)).toBe(DEFAULT_GOLD_MODE);
    expect(toGoldMode(0.1)).toBe(10);
    expect(toGoldMode(3)).toBe(10);
    expect(toGoldMode(99)).toBe(50);
    expect(toGoldMode(1000)).toBe(500);
  });
});

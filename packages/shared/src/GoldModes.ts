/**
 * The game modes of Kleopolis: how much every gold income is multiplied by.
 * Every game plays one of them, in ascending order here. The engine still
 * takes any multiplier, so replays of older games keep theirs.
 */
export const GOLD_MODES = [10, 25, 50, 100, 500] as const;
export type GoldMode = (typeof GOLD_MODES)[number];

export const DEFAULT_GOLD_MODE: GoldMode = 10;

/**
 * The mode for a multiplier from outside (a client's config, an older link or
 * a scenario): the highest mode it reaches, else the lowest.
 */
export function toGoldMode(multiplier: number | null | undefined): GoldMode {
  if (multiplier === null || multiplier === undefined) return DEFAULT_GOLD_MODE;
  let reached: GoldMode = GOLD_MODES[0];
  for (const mode of GOLD_MODES) {
    if (mode <= multiplier) reached = mode;
  }
  return reached;
}

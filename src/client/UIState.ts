import { PlayerBuildableUnitType } from "@openfront/engine-api/game/GameTypes";

export interface UIState {
  preventStacking?: boolean;
  attackRatio: number;
  ghostStructure: PlayerBuildableUnitType | null;
  rocketDirectionUp: boolean;
  upgradeMultiplier: number;
  /**
   * Break SAMs: size each nuke send to exhaust the SAMs on its path, plus
   * `upgradeMultiplier` that land.
   */
  breakSams?: boolean;
  /**
   * Max mode, on until toggled off: every build and launch spends all the gold
   * it can. A structure takes it all as levels.
   */
  buildMax?: boolean;
  /** The same for the held unit only. Cleared when it is dropped. */
  armedMax?: boolean;
}

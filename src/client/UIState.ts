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
}

// LandWar has no desktop shell, so the Steam Workshop bridge is never present.
// The types match the upstream DesktopShell so the scenario editor compiles.

export type WorkshopPublishResult =
  | {
      ok: true;
      itemId: string;
      /** False when an existing item for the scenario was updated. */
      created: boolean;
      /** Steam hides the item until the author accepts the Workshop agreement. */
      legalAgreementRequired: boolean;
    }
  | {
      ok: false;
      error:
        | "unavailable"
        | "invalid"
        | "query_failed"
        | "create_failed"
        | "submit_failed";
    };

export interface DesktopWorkshopBridge {
  publish: (request: {
    scenarioId: string;
    title: string;
    description: string;
    previewPng: Uint8Array;
    changeNote: string;
  }) => Promise<WorkshopPublishResult>;
  subscribedScenarios: () => Promise<{ itemId: string; scenarioId: string }[]>;
  /** Opens the item's page, or the Workshop home, in the Steam overlay. */
  open: (itemId?: string) => Promise<boolean>;
}

export function desktopWorkshop(): DesktopWorkshopBridge | null {
  return null;
}

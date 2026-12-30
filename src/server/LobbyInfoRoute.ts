import type { Express } from "express";
import type { Logger } from "winston";
import type { GameManager } from "./GameManager";

// Unauthenticated, so it only serves what someone outside the lobby may see.
export function registerLobbyInfoRoute({
  app,
  gm,
  log,
}: {
  app: Express;
  gm: GameManager;
  log: Logger;
}): void {
  app.get("/api/game/:id", async (req, res) => {
    const game = gm.game(req.params.id);
    if (game === null) {
      log.info(`lobby ${req.params.id} not found`);
      return res.status(404).json({ error: "Game not found" });
    }
    res.json(game.previewInfo());
  });
}

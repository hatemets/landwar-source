import express from "express";
import http from "http";
import type { AddressInfo } from "net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { masterRateLimit } from "../../src/server/MasterRateLimit";

describe("masterRateLimit", () => {
  let server: http.Server;
  let origin: string;

  beforeEach(async () => {
    const app = express();
    app.use(masterRateLimit());
    app.use((_req, res) => {
      res.send("ok");
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const statuses = (path: string, count: number) =>
    Promise.all(
      Array.from({ length: count }, async () => {
        const res = await fetch(origin + path);
        await res.text();
        return res.status;
      }),
    );

  it.each(["/_assets/images/ShareIconWhite.0c9e1787de3e.svg", "/assets/a.js"])(
    "serves a burst of %s",
    async (path) => {
      expect(new Set(await statuses(path, 60))).toEqual(new Set([200]));
    },
  );

  it("still limits other requests", async () => {
    expect(await statuses("/api/leaderboard", 60)).toContain(429);
  });
});

import express from "express";
import fs from "fs";
import type { Server } from "http";
import type { AddressInfo } from "net";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  registerVersionedAssets,
  registerVersionedShellRoute,
  versionedShellFile,
} from "../../src/server/VersionedShells";

describe("versionedShellFile", () => {
  test("names the kept shell of a /v/<short-commit>/ path", () => {
    expect(versionedShellFile("/srv/v", "/v/0123abc/game/abcd1234")).toBe(
      path.join("/srv/v", "index-0123abc.html"),
    );
    expect(versionedShellFile("/srv/v", "/v/0123abc")).toBe(
      path.join("/srv/v", "index-0123abc.html"),
    );
  });

  test.each([
    "/",
    "/game/abcd1234",
    "/v/0123ab/game/x", // too short
    "/v/0123abcd/game/x", // too long
    "/v/../../etc/game/x",
    "/v/0123ABC/game/x", // short commits are lowercase
  ])("ignores %s", (p) => {
    expect(versionedShellFile("/srv/v", p)).toBeNull();
  });
});

describe("kept builds over HTTP", () => {
  let server: Server;
  let base: string;
  let dir: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "versions-"));
    fs.writeFileSync(path.join(dir, "index-0123abc.html"), "<p>old build</p>");
    fs.mkdirSync(path.join(dir, "_assets"));
    fs.writeFileSync(path.join(dir, "_assets", "map.abc.bin"), "old map");
    const current = fs.mkdtempSync(path.join(os.tmpdir(), "static-"));
    fs.mkdirSync(path.join(current, "_assets"));
    fs.writeFileSync(path.join(current, "_assets", "new.bin"), "new");

    const app = express();
    registerVersionedShellRoute(app, dir);
    app.use(express.static(current));
    registerVersionedAssets(app, dir);
    app.get("/{*splat}", (_req, res) => {
      res.send("current shell");
    });
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
  });

  test("serves a kept build's shell as html", async () => {
    const res = await fetch(`${base}/v/0123abc/game/abcd1234`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toBe("<p>old build</p>");
  });

  test("answers the client's HEAD probe", async () => {
    const res = await fetch(`${base}/v/0123abc/game/abcd1234`, {
      method: "HEAD",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });

  test("a build with no kept shell falls through to the current one", async () => {
    const res = await fetch(`${base}/v/fffffff/game/abcd1234`);
    expect(await res.text()).toBe("current shell");
  });

  test("assets: the current build first, then the kept ones", async () => {
    expect(await (await fetch(`${base}/_assets/new.bin`)).text()).toBe("new");
    const old = await fetch(`${base}/_assets/map.abc.bin`);
    expect(old.status).toBe(200);
    expect(await old.text()).toBe("old map");
    expect(old.headers.get("cache-control")).toContain("immutable");
  });

  test("does not serve the shells as assets", async () => {
    const res = await fetch(`${base}/_assets/../index-0123abc.html`);
    expect(await res.text()).not.toBe("<p>old build</p>");
  });
});

// Keeps archived games replayable after a deploy (#4934). A replay must run
// on the build that played the game, so every deploy keeps its rendered app
// shell and its content-hashed assets in VERSIONS_DIR (infra/vm/deploy.sh):
//
//   <dir>/index-<short-commit>.html   the shell, rendered by RenderStaticIndex
//   <dir>/assets/, <dir>/_assets/     every build's hashed files, merged
//
// The client opens a record from another build at /v/<short-commit>/game/<id>
// (src/client/VersionedReplay.ts). This serves that shell, and serves an
// older build's assets after the current build's static handler misses.
// Hashed names never collide, so one merged folder serves every build.
import express, { type Express } from "express";
import fs from "fs/promises";
import path from "path";

const VERSION_PATH_RE = /^\/v\/([0-9a-f]{7})(?:\/|$)/;

/** The folder of kept builds, or null when this server keeps none (dev). */
export function versionsDir(): string | null {
  const dir = process.env.VERSIONS_DIR;
  return dir === undefined || dir === "" ? null : dir;
}

/** The kept shell file for a request path, or null if it names no build. */
export function versionedShellFile(
  dir: string,
  requestPath: string,
): string | null {
  const m = requestPath.match(VERSION_PATH_RE);
  if (m === null) return null;
  return path.join(dir, `index-${m[1]}.html`);
}

/**
 * Serves /v/<short-commit>/... from the kept shell of that build. Register it
 * before the SPA fallback. A build with no kept shell falls through, so the
 * current shell answers and the client shows its usual message.
 */
export function registerVersionedShellRoute(app: Express, dir: string): void {
  app.use(async (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const file = versionedShellFile(dir, req.path);
    if (file === null) return next();
    let html: string;
    try {
      html = await fs.readFile(file, "utf8");
    } catch {
      return next();
    }
    // The shell of a build never changes, but the folder can lose it.
    res.setHeader("Cache-Control", "no-cache");
    res.type("html").send(html);
  });
}

/**
 * Older builds' hashed assets. Register it after the current build's static
 * handler, so it only answers what that one does not have. Only the asset
 * folders: the shells are served by registerVersionedShellRoute.
 */
export function registerVersionedAssets(app: Express, dir: string): void {
  const options = { index: false, maxAge: "1y", immutable: true } as const;
  for (const folder of ["assets", "_assets"]) {
    app.use(`/${folder}`, express.static(path.join(dir, folder), options));
  }
}

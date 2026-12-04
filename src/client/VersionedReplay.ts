// Versioned app shells let archived games from older builds be replayed after
// their deployment is gone (#4934). Every deploy keeps its rendered app shell
// and its content-hashed assets on the server (infra/vm/deploy.sh), and the
// server serves that shell at /v/<short-commit>/ (src/server/
// VersionedShells.ts). A record from another build opens at
// /v/<its commit>/game/<id> on the same origin, where the page runs the
// record's own build and replays the game with the rules it was played under.

import { GameID } from "@openfront/engine-api/Schemas";
import { isCommitLike, versionedPath } from "@openfront/shared/ServerList";
import { pagePin } from "./PagePin";

// Upstream served shells on a replay.<domain> host. Kept as a loop guard for
// pages that are still served that way; Kleopolis has no such host.
export function isReplayShellHost(hostname: string): boolean {
  return hostname.startsWith("replay.");
}

/** The record's gitCommit, read without its schema (it may be older). */
export function recordGitCommit(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const commit = (raw as { gitCommit?: unknown }).gitCommit;
  return typeof commit === "string" && isCommitLike(commit) ? commit : null;
}

/**
 * The same-origin path of the versioned shell that replays a game played on
 * `gitCommit`. Null when the commit names no build (a DEV record).
 */
export function versionedReplayPath(
  gameID: GameID,
  gitCommit: string,
): string | null {
  if (!isCommitLike(gitCommit)) return null;
  return versionedPath(gitCommit, `/game/${encodeURIComponent(gameID)}`, "");
}

// The versioned shell path for a game from another build, if the server
// actually serves it. Null on a page that is already pinned to a version or
// served from a replay host (redirecting again could loop), for a DEV
// record, or when the probe fails. The probe requires text/html so a path
// that answers 200 with something else can't strand the player on a broken
// page.
export async function findVersionedShell(
  gameID: GameID,
  gitCommit: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  if (gitCommit === null) return null;
  if (pagePin() !== null || isReplayShellHost(window.location.hostname)) {
    return null;
  }
  const path = versionedReplayPath(gameID, gitCommit);
  if (path === null) return null;
  try {
    const probe = await fetchFn.call(globalThis, path, { method: "HEAD" });
    if (!probe.ok) return null;
    const contentType = probe.headers.get("content-type") ?? "";
    return contentType.includes("text/html") ? path : null;
  } catch {
    return null;
  }
}

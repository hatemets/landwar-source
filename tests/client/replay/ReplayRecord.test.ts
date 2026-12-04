/**
 * Fetching the record the viewer processes: only a record this build can
 * replay comes back as one.
 */

import type { GameRecord } from "@openfront/shared/WireSchemas";
import {
  fetchReplayRecord,
  hasRecordedHashes,
} from "../../../src/client/replay/ReplayRecord";
import { config, human, playAndArchive } from "./util/ArchiveGame";

const API = "https://api.example";
// Records carry full commit hashes (GameRecordSchema).
const OWN = "abc1234".padEnd(40, "0");
const OTHER = "fff0000".padEnd(40, "0");

let archived: unknown;
beforeAll(async () => {
  const { record } = await playAndArchive({
    gameID: "recFETCH1",
    config: config({ bots: 0 }),
    players: [human(1)],
    ticks: 5,
    intents: () => [],
  });
  record.gitCommit = OWN;
  // As the API serves it.
  archived = JSON.parse(
    JSON.stringify(record, (_k, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v,
    ),
  );
}, 60_000);

const answering = (res: Response | Error) =>
  vi.fn(async (url: string) => {
    expect(url).toBe(`${API}/games/recFETCH1`);
    if (res instanceof Error) throw res;
    return res;
  });

test("a record from this build", async () => {
  const got = await fetchReplayRecord("recFETCH1", {
    apiBase: API,
    ownCommit: OWN,
    fetchFn: answering(Response.json(archived)) as typeof fetch,
  });
  expect(got.kind).toBe("record");
  if (got.kind === "record") expect(got.record.info.gameID).toBe("recFETCH1");
});

test("a DEV build replays any record", async () => {
  const got = await fetchReplayRecord("recFETCH1", {
    apiBase: API,
    ownCommit: "DEV",
    fetchFn: answering(Response.json(archived)) as typeof fetch,
  });
  expect(got.kind).toBe("record");
});

test.each([
  [
    "another build's commit",
    () => Response.json(archived),
    { kind: "other_build", gitCommit: OWN },
  ],
  [
    "a record this build's schema doesn't read",
    () => Response.json({ info: {}, turns: "?", gitCommit: OWN }),
    { kind: "other_build", gitCommit: OWN },
  ],
  [
    "a record with no commit",
    () => Response.json({ info: {}, turns: "?" }),
    { kind: "other_build", gitCommit: null },
  ],
  [
    "no such game",
    () => new Response("{}", { status: 404 }),
    { kind: "not_found" },
  ],
  [
    "a server error",
    () => new Response("", { status: 502 }),
    { kind: "unreachable" },
  ],
  ["not JSON", () => new Response("<html>"), { kind: "unreachable" }],
  [
    "no network",
    () => new TypeError("Failed to fetch"),
    { kind: "unreachable" },
  ],
])("%s", async (_name, res, expected) => {
  const got = await fetchReplayRecord("recFETCH1", {
    apiBase: API,
    ownCommit: OTHER,
    fetchFn: answering(res()) as typeof fetch,
  });
  expect(got).toEqual(expected);
});

test("a record can be verified only if it has hashes", () => {
  const record = (hashes: (number | undefined)[]) =>
    ({
      turns: hashes.map((hash, turnNumber) => ({
        turnNumber,
        intents: [],
        hash,
      })),
    }) as unknown as GameRecord;
  expect(hasRecordedHashes(record([undefined, 123, undefined]))).toBe(true);
  expect(hasRecordedHashes(record([undefined, undefined]))).toBe(false);
  expect(hasRecordedHashes(record([]))).toBe(false);
});

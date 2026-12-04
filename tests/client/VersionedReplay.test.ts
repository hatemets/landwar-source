import { resetPagePinForTests } from "../../src/client/PagePin";
import {
  findVersionedShell,
  recordGitCommit,
  versionedReplayPath,
} from "../../src/client/VersionedReplay";

const SHA = "0123456789abcdef0123456789abcdef01234567";

afterEach(() => {
  history.replaceState(null, "", "/");
  resetPagePinForTests();
});

describe("versionedReplayPath", () => {
  test("the record's build page, on this origin, at the game's path", () => {
    expect(versionedReplayPath("abcd1234", SHA)).toBe(
      "/v/0123456/game/abcd1234",
    );
  });

  test("null for a record that names no build (DEV)", () => {
    expect(versionedReplayPath("abcd1234", "DEV")).toBeNull();
  });
});

describe("recordGitCommit", () => {
  test("reads the commit of a record of any shape", () => {
    expect(recordGitCommit({ gitCommit: SHA, info: "old shape" })).toBe(SHA);
  });

  test.each([null, "x", {}, { gitCommit: "DEV" }, { gitCommit: 7 }])(
    "null when there is no commit (%j)",
    (raw) => {
      expect(recordGitCommit(raw)).toBeNull();
    },
  );
});

describe("findVersionedShell", () => {
  const html = () =>
    new Response("", { headers: { "content-type": "text/html" } });

  test("the shell's path once the probe finds it served", async () => {
    const fetchFn = vi.fn(async () => html());
    expect(await findVersionedShell("abcd1234", SHA, fetchFn)).toBe(
      "/v/0123456/game/abcd1234",
    );
    expect(fetchFn).toHaveBeenCalledWith("/v/0123456/game/abcd1234", {
      method: "HEAD",
    });
  });

  test("no shell: missing, not a page, or unreachable", async () => {
    for (const fetchFn of [
      async () => new Response("", { status: 404 }),
      async () =>
        new Response("", { headers: { "content-type": "application/json" } }),
      async (): Promise<Response> => {
        throw new TypeError("offline");
      },
    ]) {
      expect(await findVersionedShell("abcd1234", SHA, fetchFn)).toBeNull();
    }
  });

  test("not probed without a commit, or from a pinned page (it would loop)", async () => {
    const fetchFn = vi.fn(async () => html());
    expect(await findVersionedShell("abcd1234", null, fetchFn)).toBeNull();
    history.replaceState(null, "", "/v/fedcba9/game/abcd1234");
    resetPagePinForTests();
    expect(await findVersionedShell("abcd1234", SHA, fetchFn)).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

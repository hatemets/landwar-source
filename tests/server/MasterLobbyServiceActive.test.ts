import EventEmitter from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MasterLobbyService } from "../../src/server/MasterLobbyService";
import { startPolling } from "../../src/server/PollingLoop";
import { ServerEnv } from "../../src/server/ServerEnv";

vi.mock("../../src/server/Logger", () => ({
  logger: {
    child: () => ({
      error: vi.fn(),
      info: vi.fn(),
    }),
  },
}));

// Capture the scheduling loop instead of running it, so a test can invoke a
// single scheduling pass by hand.
vi.mock("../../src/server/PollingLoop", () => ({
  startPolling: vi.fn(),
}));

function createMockWorker(): EventEmitter & { send: ReturnType<typeof vi.fn> } {
  const emitter = new EventEmitter() as EventEmitter & {
    send: ReturnType<typeof vi.fn>;
  };
  emitter.send = vi.fn();
  return emitter;
}

// Every startPolling(task, 1000) call is the lobby scheduler; the 500ms one is
// the broadcast loop.
function schedulerTask(): () => Promise<void> {
  const calls = vi.mocked(startPolling).mock.calls;
  const call = calls.find(([, intervalMs]) => intervalMs === 1000);
  if (call === undefined) throw new Error("scheduler loop was not started");
  return call[0];
}

function createGameMessages(worker: ReturnType<typeof createMockWorker>) {
  return worker.send.mock.calls.filter(([msg]) => msg.type === "createGame");
}

function broadcastTask(): () => Promise<void> {
  const calls = vi.mocked(startPolling).mock.calls;
  const call = calls.find(([, intervalMs]) => intervalMs === 500);
  if (call === undefined) throw new Error("broadcast loop was not started");
  return call[0];
}

describe("MasterLobbyService active/inactive deployment", () => {
  let worker: ReturnType<typeof createMockWorker>;
  let service: MasterLobbyService;

  beforeEach(() => {
    // Scheduling mints game ids under the own instance letter, which resolves
    // through DOMAIN against the dev-default cluster map.
    vi.stubEnv("DOMAIN", "localhost");
    vi.spyOn(ServerEnv, "numWorkers").mockReturnValue(1);
    const playlist = {
      gameConfig: vi.fn(async () => ({})),
      openLobbyConfig: vi.fn(async () => ({})),
    };
    const log = { info: vi.fn(), error: vi.fn() } as any;
    service = new MasterLobbyService(playlist as any, log);
    worker = createMockWorker();
    service.registerWorker(0, worker as any);
    worker.emit("message", { type: "workerReady", workerId: 0 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.mocked(startPolling).mockClear();
  });

  it("schedules public lobbies by default (standalone deployment)", async () => {
    await schedulerTask()();
    expect(createGameMessages(worker).length).toBeGreaterThan(0);
  });

  it("stops scheduling public lobbies once inactive", async () => {
    service.setActive(false);
    await schedulerTask()();
    expect(createGameMessages(worker)).toHaveLength(0);
  });

  it("resumes scheduling when active again", async () => {
    service.setActive(false);
    await schedulerTask()();
    expect(createGameMessages(worker)).toHaveLength(0);

    service.setActive(true);
    await schedulerTask()();
    expect(createGameMessages(worker).length).toBeGreaterThan(0);
  });

  // Workers stamp this flag onto the public-lobby feed so pinned tabs on a
  // draining deployment get told to reload instead of watching the lobby
  // list empty out.
  it("tells workers whether the deployment is active in every broadcast", async () => {
    await broadcastTask()();
    let broadcasts = worker.send.mock.calls.filter(
      ([msg]) => msg.type === "lobbiesBroadcast",
    );
    expect(broadcasts[broadcasts.length - 1]?.[0].active).toBe(true);

    service.setActive(false);
    await broadcastTask()();
    broadcasts = worker.send.mock.calls.filter(
      ([msg]) => msg.type === "lobbiesBroadcast",
    );
    expect(broadcasts[broadcasts.length - 1]?.[0].active).toBe(false);
  });
});

describe("MasterLobbyService counts down every queued lobby", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.mocked(startPolling).mockClear();
  });

  it("gives each queued lobby its own start, with or without players", async () => {
    vi.stubEnv("DOMAIN", "localhost");
    vi.spyOn(ServerEnv, "numWorkers").mockReturnValue(1);
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const rate = ServerEnv.gameCreationRate();
    const playlist = {
      gameConfig: vi.fn(async () => ({})),
      openLobbyConfig: vi.fn(async () => ({})),
    };
    const log = { info: vi.fn(), error: vi.fn() } as any;
    const service = new MasterLobbyService(playlist as any, log);
    const worker = createMockWorker();
    service.registerWorker(0, worker as any);
    worker.emit("message", { type: "workerReady", workerId: 0 });

    // One lobby counts down; two empty ones wait behind it.
    worker.emit("message", {
      type: "lobbyList",
      lobbies: [
        {
          gameID: "QUEUED01",
          publicGameType: "ffa",
          numClients: 0,
          createdAt: 1,
          startsAt: 1_000_000 + 1000,
        },
        {
          gameID: "QUEUED02",
          publicGameType: "ffa",
          numClients: 0,
          createdAt: 2,
        },
        {
          gameID: "QUEUED03",
          publicGameType: "ffa",
          numClients: 0,
          createdAt: 3,
        },
      ],
    });
    await schedulerTask()();

    const updates = worker.send.mock.calls
      .map(([msg]) => msg)
      .filter((msg) => msg.type === "updateLobby");
    expect(updates).toEqual([
      expect.objectContaining({
        gameID: "QUEUED02",
        startsAt: 1_000_000 + 1000 + rate,
      }),
      expect.objectContaining({
        gameID: "QUEUED03",
        startsAt: 1_000_000 + 1000 + 2 * rate,
      }),
    ]);
    // The queue is full, so nothing new is created for ffa.
    const ffaCreates = createGameMessages(worker).filter(
      ([msg]) => msg.publicGameType === "ffa",
    );
    expect(ffaCreates).toHaveLength(0);

    // The next pass, before a worker reports them, sends nothing again.
    await schedulerTask()();
    expect(
      worker.send.mock.calls.filter(([msg]) => msg.type === "updateLobby"),
    ).toHaveLength(2);
  });

  it("creates a queued lobby with its countdown already set", async () => {
    vi.stubEnv("DOMAIN", "localhost");
    vi.spyOn(ServerEnv, "numWorkers").mockReturnValue(1);
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const rate = ServerEnv.gameCreationRate();
    const playlist = {
      gameConfig: vi.fn(async () => ({})),
      openLobbyConfig: vi.fn(async () => ({})),
    };
    const log = { info: vi.fn(), error: vi.fn() } as any;
    const service = new MasterLobbyService(playlist as any, log);
    const worker = createMockWorker();
    service.registerWorker(0, worker as any);
    worker.emit("message", { type: "workerReady", workerId: 0 });

    await schedulerTask()();
    await schedulerTask()();
    const ffaStarts = createGameMessages(worker)
      .map(([msg]) => msg)
      .filter((msg) => msg.publicGameType === "ffa")
      .map((msg) => msg.startsAt);
    // The queue holds one lobby, so the second pass adds none.
    expect(ffaStarts).toEqual([1_000_000 + rate]);
  });
});

describe("MasterLobbyService awaiting the API's first answer", () => {
  let worker: ReturnType<typeof createMockWorker>;
  let service: MasterLobbyService;

  beforeEach(() => {
    // The describe above leaves its loops registered; schedulerTask() takes
    // the first match.
    vi.mocked(startPolling).mockClear();
    vi.stubEnv("DOMAIN", "localhost");
    vi.spyOn(ServerEnv, "numWorkers").mockReturnValue(1);
    const playlist = {
      gameConfig: vi.fn(async () => ({})),
      openLobbyConfig: vi.fn(async () => ({})),
    };
    const log = { info: vi.fn(), error: vi.fn() } as any;
    service = new MasterLobbyService(playlist as any, log, true);
    worker = createMockWorker();
    service.registerWorker(0, worker as any);
    worker.emit("message", { type: "workerReady", workerId: 0 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.mocked(startPolling).mockClear();
  });

  function lastBroadcastActive(): boolean | undefined {
    const broadcasts = worker.send.mock.calls.filter(
      ([msg]) => msg.type === "lobbiesBroadcast",
    );
    return broadcasts[broadcasts.length - 1]?.[0].active;
  }

  it("schedules nothing until the API says open, and stays healthy", async () => {
    await schedulerTask()();
    expect(createGameMessages(worker)).toHaveLength(0);
    expect(service.isHealthy()).toBe(true);

    service.setActive(true);
    await schedulerTask()();
    expect(createGameMessages(worker).length).toBeGreaterThan(0);
  });

  // active:false on the feed makes every connected tab prompt a reload; a
  // server that merely has not heard from the API yet must not send it.
  it("does not tell clients to leave before the API has answered", async () => {
    await broadcastTask()();
    expect(lastBroadcastActive()).toBe(true);

    service.setActive(false);
    await broadcastTask()();
    expect(lastBroadcastActive()).toBe(false);
  });
});

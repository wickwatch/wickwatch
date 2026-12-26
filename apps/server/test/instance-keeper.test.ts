import { AdapterError, type LogLine, type RuntimeAdapter, type RuntimeInstance } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dbAccountDirectory } from "../src/accounts";
import { loadAlgoTimes, noteAlgo } from "../src/services/instance-algos";
import { InstanceKeeper, setShouldRun, startOnPurpose, stopAccount } from "../src/services/instance-keeper";
import { withLogEvents } from "../src/services/log-tracker";
import { loginAs, startApp, type TestApp } from "./helpers";

let t: TestApp;
let instances: RuntimeInstance[];
let logs: Record<string, string[]>;
let started: string[];
let stopped: string[];
let stopFails: boolean;
let listFails: boolean;
let now: number;

const plainRuntime = {
  list: async () => {
    if (listFails) throw new Error("docker down");
    return instances;
  },
  async *logs(ref: string): AsyncIterable<LogLine> {
    for (const text of logs[ref] ?? []) yield { time: "2026-09-30T09:30:00.000Z", text };
  },
  start: async (ref: string) => {
    started.push(ref);
  },
  stop: async (ref: string) => {
    if (stopFails) throw new Error("proxy timeout");
    stopped.push(ref);
  },
} as unknown as RuntimeAdapter;
// As createAdapters hands it out: with the broker's log events.
const runtime = withLogEvents(plainRuntime, {
  logEvent: (text) => (text === "cBot stopped itself" ? "algo_stopped" : undefined),
});

const bot = (status: RuntimeInstance["status"], exitCode?: number): RuntimeInstance => ({
  ref: "bot-a",
  labels: {},
  status,
  restartCount: 0,
  ...(exitCode !== undefined ? { exitCode } : {}),
});
const shouldRun = async () =>
  (await t.db.selectFrom("instances").select("should_run").where("name", "=", "bot-a").executeTakeFirstOrThrow())
    .should_run;
const audits = async () =>
  (await t.db.selectFrom("audit_log").select(["action", "target"]).where("action", "like", "instance.%").execute()).map(
    (r) => `${r.action} ${r.target}`,
  );

beforeEach(async () => {
  t = await startApp();
  const account = await t.db.selectFrom("accounts").select("id").executeTakeFirstOrThrow();
  await t.db
    .insertInto("instances")
    .values({ name: "bot-a", account_id: account.id, created_by: null, created_at: "2026-09-30T00:00:00.000Z" })
    .execute();
  instances = [];
  logs = {};
  started = [];
  stopped = [];
  stopFails = false;
  listFails = false;
  now = Date.parse("2026-09-30T10:00:00.000Z");
});
afterEach(async () => {
  await t.app.close();
});

const keeper = () =>
  new InstanceKeeper({ labelPrefix: "wickwatch", db: t.db, runtime, log: t.app.log, now: () => now });

describe("instance keeper", () => {
  it("notes the algo an instance runs by its labels, not the one only saved", async () => {
    const { id, account_id } = await t.db.selectFrom("instances").selectAll().executeTakeFirstOrThrow();
    const config = { instance_id: id, algo_id: null, algo_version: "1", symbol: "GER40", period: "h1" };
    const rest = { parameters: "{}", attribution: "auto", created_at: "2026-09-30T00:00:00.000Z" };
    await t.db
      .insertInto("instance_configs")
      .values([
        { ...config, ...rest, version: 1, algo_name: "A" },
        { ...config, ...rest, version: 2, algo_name: "B" },
      ])
      .execute();
    // As the migration takes it over: B was saved last, but A runs.
    const since = new Date("2026-09-30T05:00:00.000Z");
    await noteAlgo(t.db, { accountId: account_id, instance: "bot-a", algo: { id: null, name: "B" }, since });
    const run = (version: number, startedAt: string) => {
      instances = [{ ...bot("running"), labels: { "wickwatch.config-version": String(version) }, startedAt }];
      return keeper().check();
    };
    await run(1, "2026-09-30T04:00:00.000Z");
    await run(1, "2026-09-30T04:00:00.000Z");
    await run(2, "2026-09-30T08:00:00.000Z");
    const algoAt = await loadAlgoTimes(t.db);
    const at = (hour: string) => algoAt(account_id, "bot-a", `2026-09-30T${hour}:00:00.000Z`)?.name;
    expect(["04", "07", "09"].map(at)).toEqual(["A", "A", "B"]);
    expect(await t.db.selectFrom("instance_algos").select("id").execute()).toHaveLength(3);
  });

  it("takes over a running instance as meant to run", async () => {
    instances = [bot("running")];
    await keeper().check();
    expect(await shouldRun()).toBe(1);
    expect(started).toEqual([]);
  });

  it("does not take an instance over again while wickwatch stops it", async () => {
    await t.db.updateTable("instances").set({ should_run: 1 }).execute();
    const k = keeper();
    instances = [bot("running")];
    await k.check();
    // A stop (here the loss guard) clears "should run" first; the container is still up during the next check.
    await t.db.updateTable("instances").set({ should_run: 0 }).execute();
    await k.check();
    expect(await shouldRun()).toBe(0);
    instances = [bot("stopped", 0)];
    await k.check();
    expect(started).toEqual([]);
  });

  it("starts an instance again that a restart ended cleanly, and audits it", async () => {
    const k = keeper();
    instances = [bot("running")];
    await k.check();
    // Docker restarted: SIGTERM, "stopped by user", exit 0.
    instances = [bot("stopped", 0)];
    logs = { "bot-a": ["Info | CBot instance [probe, EURUSD, m1] stopped by user."] };
    await k.check();
    expect(started).toEqual(["bot-a"]);
    expect(await audits()).toContain("instance.autostart bot-a");
  });

  it("leaves an instance stopped that stopped itself, and forgets that it should run", async () => {
    await t.db.updateTable("instances").set({ should_run: 1 }).execute();
    instances = [bot("stopped", 0)];
    logs = { "bot-a": ["Info | CBot instance [probe, EURUSD, m1] stopped.", "cBot stopped itself"] };
    await keeper().check();
    expect(started).toEqual([]);
    expect(await shouldRun()).toBe(0);
  });

  it("leaves crashes, never-started instances and ones not meant to run alone", async () => {
    await t.db.updateTable("instances").set({ should_run: 1 }).execute();
    for (const instance of [bot("error", 1), bot("stopped")]) {
      instances = [instance];
      await keeper().check();
    }
    await t.db.updateTable("instances").set({ should_run: 0 }).execute();
    instances = [bot("stopped", 0)];
    await keeper().check();
    expect(started).toEqual([]);
  });

  it("gives up when an instance ends again right after an automatic start", async () => {
    await t.db.updateTable("instances").set({ should_run: 1 }).execute();
    const k = keeper();
    instances = [bot("stopped", 0)];
    await k.check();
    now += 60_000;
    await k.check();
    expect(started).toEqual(["bot-a"]);
    expect(await shouldRun()).toBe(0);
    expect(await audits()).toContain("instance.autostart_gave_up bot-a");
  });

  it("does nothing while the runtime cannot be reached", async () => {
    await t.db.updateTable("instances").set({ should_run: 1 }).execute();
    listFails = true;
    await keeper().check();
    expect(started).toEqual([]);
    expect(await shouldRun()).toBe(1);
  });
});

describe("a stop that failed", () => {
  const pending = async () =>
    (await t.db.selectFrom("instances").select("stop_pending").where("name", "=", "bot-a").executeTakeFirstOrThrow())
      .stop_pending;
  /** As left by an emergency stop this many seconds ago. */
  const toStop = (secondsAgo: number) =>
    t.db
      .updateTable("instances")
      .set({ should_run: 0, stopped_by_user: 1, stop_pending: new Date(now - secondsAgo * 1000).toISOString() })
      .execute();

  it("is tried again until the instance is down, also after a restart of wickwatch", async () => {
    await toStop(60);
    instances = [bot("running")];
    stopFails = true;
    // A new keeper would otherwise take the running instance over as meant to run.
    await keeper().check();
    expect(await shouldRun()).toBe(0);
    expect(await pending()).not.toBeNull();

    stopFails = false;
    const k = keeper();
    await k.check();
    expect(stopped).toEqual(["bot-a"]);
    expect(await audits()).toContain("instance.stop_retry bot-a");
    instances = [bot("stopped", 0)];
    await k.check();
    await k.check();
    expect(await pending()).toBeNull();
    // Started by hand on the server later: not stopped again.
    instances = [bot("running")];
    await k.check();
    expect(stopped).toEqual(["bot-a"]);
    expect(started).toEqual([]);
  });

  it("is tried again during the global pause, but not while the first stop may still be under way", async () => {
    instances = [bot("running")];
    const k = new InstanceKeeper({
      labelPrefix: "wickwatch",
      db: t.db,
      runtime,
      log: t.app.log,
      now: () => now,
      paused: () => true,
    });
    await toStop(10);
    await k.check();
    expect(stopped).toEqual([]);
    now += 30_000;
    await k.check();
    expect(stopped).toEqual(["bot-a"]);
  });

  it("is noted by the emergency stop even when the runtime cannot be reached", async () => {
    const [entry] = await dbAccountDirectory(t.db, t.cipher, "demo").list();
    listFails = true;
    const options = { runtime, broker: t.adapters.broker, labelPrefix: "wickwatch" };
    await expect(stopAccount(t.db, entry!, options)).rejects.toThrow("docker down");
    expect(await pending()).not.toBeNull();
  });

  it("stays noted while the instance is down only for a moment, as when it is restarted or replaced", async () => {
    await toStop(60);
    const k = keeper();
    for (const status of ["stopped", "running", "stopped"] as const) {
      instances = [bot(status, status === "stopped" ? 0 : undefined)];
      await k.check();
      expect(await pending()).not.toBeNull();
    }
    expect(stopped).toEqual(["bot-a"]);
  });

  it("is tried again for an instance the runtime could not read, and done once that is gone", async () => {
    await toStop(60);
    instances = [];
    stopFails = true;
    const k = keeper();
    await k.check();
    await k.check();
    expect(await pending()).not.toBeNull();
    const stop = vi.spyOn(runtime, "stop").mockRejectedValue(new AdapterError("not_found", "gone"));
    await k.check();
    await k.check();
    stop.mockRestore();
    expect(await pending()).toBeNull();
  });

  it("holds up neither other instances nor the next check while it hangs", async () => {
    await toStop(60);
    const row = await t.db.selectFrom("instances").selectAll().executeTakeFirstOrThrow();
    const { id: _, ...rest } = row;
    await t.db
      .insertInto("instances")
      .values([
        { ...rest, name: "bot-b" },
        { ...rest, name: "bot-c", should_run: 1, stop_pending: null },
      ])
      .execute();
    instances = [bot("running"), { ...bot("running"), ref: "bot-b" }, { ...bot("stopped", 0), ref: "bot-c" }];
    const real = runtime.stop.bind(runtime);
    const stop = vi
      .spyOn(runtime, "stop")
      .mockImplementation((ref) => (ref === "bot-a" ? new Promise<void>(() => undefined) : real(ref)));
    void keeper().check();
    await vi.waitFor(() => {
      expect(stopped).toEqual(["bot-b"]);
      expect(started).toEqual(["bot-c"]);
    });
    stop.mockRestore();
  });

  it("is sent again when it got no answer", async () => {
    await toStop(60);
    instances = [bot("running")];
    const stop = vi.spyOn(runtime, "stop").mockReturnValueOnce(new Promise<void>(() => undefined));
    const k = new InstanceKeeper({
      labelPrefix: "wickwatch",
      db: t.db,
      runtime,
      log: t.app.log,
      now: () => now,
      answerLimitMs: 10,
    });
    await k.check();
    await k.check();
    stop.mockRestore();
    expect(stopped).toEqual(["bot-a"]);
  });

  it("is tried again after a query to the runtime that got no answer", async () => {
    await toStop(60);
    instances = [bot("running")];
    const k = new InstanceKeeper({
      labelPrefix: "wickwatch",
      db: t.db,
      runtime,
      log: t.app.log,
      now: () => now,
      answerLimitMs: 10,
      paused: () => true,
    });
    const list = vi.spyOn(runtime, "list").mockReturnValueOnce(new Promise(() => undefined));
    await k.check();
    await k.check();
    list.mockRestore();
    expect(stopped).toEqual(["bot-a"]);
  });

  it("does not leave a bot down that was started while it was being stopped again", async () => {
    await toStop(60);
    instances = [bot("running")];
    const stop = vi.spyOn(runtime, "stop").mockImplementationOnce(async () => {
      await startOnPurpose(t.db, "bot-a", async () => undefined);
    });
    await keeper().check();
    stop.mockRestore();
    expect(started).toEqual(["bot-a"]);
  });

  it("does not count one moment twice when the runtime answers slowly", async () => {
    await toStop(60);
    const answers: (() => void)[] = [];
    const list = vi.spyOn(runtime, "list").mockImplementation(
      () =>
        new Promise((resolve) =>
          answers.push(() => {
            resolve([bot("stopped", 0)]);
          }),
        ),
    );
    const k = keeper();
    const checks = [k.check(), k.check()];
    await vi.waitFor(() => {
      expect(answers.length).toBeGreaterThanOrEqual(2);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const answer of answers) answer();
    await Promise.all(checks);
    list.mockRestore();
    expect(await pending()).not.toBeNull();
  });

  it("keeps the time of the first stop when it is repeated, so the alert is not delayed", async () => {
    await toStop(60);
    const first = await pending();
    await setShouldRun(t.db, "bot-a", false, true);
    const [entry] = await dbAccountDirectory(t.db, t.cipher, "demo").list();
    listFails = true;
    const options = { runtime, broker: t.adapters.broker, labelPrefix: "wickwatch" };
    await expect(stopAccount(t.db, entry!, options)).rejects.toThrow();
    expect(await pending()).toBe(first);
  });

  it("stays noted when the start by hand fails, or when it came during a restart by hand", async () => {
    const cookie = await loginAs(t, "admin");
    const post = (action: string) =>
      t.app.inject({ method: "POST", url: `/api/v1/instances/bot-a/${action}`, headers: { cookie } });
    await toStop(60);
    const first = await pending();
    vi.spyOn(t.adapters.runtime, "start").mockRejectedValueOnce(new Error("proxy timeout"));
    expect((await post("start")).statusCode).toBeGreaterThanOrEqual(500);
    expect(await pending()).toBe(first);

    vi.spyOn(t.adapters.runtime, "restart").mockImplementationOnce(async () => {
      expect(await pending()).toBeNull();
      await setShouldRun(t.db, "bot-a", false, true);
    });
    expect((await post("restart")).statusCode).toBe(204);
    expect(await pending()).not.toBeNull();
    expect(await shouldRun()).toBe(0);
  });

  it("is noted by a stop by hand, and dropped before a start by hand", async () => {
    const cookie = await loginAs(t, "admin");
    const post = (action: string) =>
      t.app.inject({ method: "POST", url: `/api/v1/instances/bot-a/${action}`, headers: { cookie } });
    vi.spyOn(t.adapters.runtime, "stop").mockRejectedValueOnce(new Error("proxy timeout"));
    expect((await post("stop")).statusCode).toBeGreaterThanOrEqual(500);
    expect(await pending()).not.toBeNull();

    let atStart: string | null = "not started";
    vi.spyOn(t.adapters.runtime, "start").mockImplementationOnce(async () => {
      atStart = await pending();
    });
    expect((await post("start")).statusCode).toBe(204);
    expect(atStart).toBeNull();
    expect(await shouldRun()).toBe(1);
  });
});

import {
  buildLabels,
  isAdapterError,
  readLabels,
  type BrokerAdapter,
  type RuntimeAdapter,
  type RuntimeInstance,
} from "@wickwatch/core";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InstanceKeeper } from "../src/services/instance-keeper";
import { GlobalPauseService, withPause } from "../src/services/global-pause";
import { NewsCalendar } from "../src/services/news-calendar";
import { Scheduler } from "../src/services/scheduler";
import { writeSetting } from "../src/services/settings";
import { loginAs, startApp, type TestApp } from "./helpers";

let t: TestApp;
let admin: string;
let status: Record<string, RuntimeInstance["status"]>;
let calls: string[];
let now: Date;
let accountNumber: string;
/** Labels by ref, e.g. of a bot wickwatch does not manage. */
let labels: Record<string, Record<string, string>>;
let failStop: Set<string>;
let failStart: Set<string>;
let failList: boolean;
let onLogs: () => void;
/** Exit codes by ref, for containers that exited; others report 0, or none while `error` (running unhealthy). */
let exitCodes: Record<string, number>;

const runtime = {
  list: async () => {
    if (failList) throw new Error("docker unreachable");
    return Object.entries(status).map(([ref, s]) => ({
      ref,
      labels: labels[ref] ?? {},
      status: s,
      restartCount: 0,
      ...(exitCodes[ref] !== undefined ? { exitCode: exitCodes[ref] } : s === "error" ? {} : { exitCode: 0 }),
    }));
  },
  start: async (ref: string) => {
    if (failStart.has(ref)) throw new Error("docker unreachable");
    calls.push(`start ${ref}`);
    status[ref] = "running";
  },
  stop: async (ref: string) => {
    if (failStop.has(ref)) throw new Error("docker unreachable");
    calls.push(`stop ${ref}`);
    status[ref] = "stopped";
  },
  // eslint-disable-next-line require-yield -- a log without lines
  logs: async function* () {
    onLogs();
  },
} as unknown as RuntimeAdapter;

const inject = (method: "GET" | "POST" | "DELETE", url: string, payload?: object, cookie = admin) =>
  t.app.inject({ method, url: `/api/v1${url}`, headers: { cookie }, ...(payload ? { payload } : {}) });
const rows = () =>
  t.db
    .selectFrom("instances")
    .select(["name", "should_run", "stopped_by_user", "held_by_pause", "paused_until"])
    .orderBy("name")
    .execute();
const service = () =>
  new GlobalPauseService({
    db: t.db,
    runtime,
    brokerId: t.adapters.broker.id,
    labelPrefix: "wickwatch",
    log: t.app.log,
    now: () => now,
  });

beforeEach(async () => {
  t = await startApp();
  admin = await loginAs(t, "admin");
  const account = await t.db.selectFrom("accounts").select(["id", "number"]).executeTakeFirstOrThrow();
  accountNumber = account.number;
  for (const name of ["bot-a", "bot-b", "bot-c"]) {
    await t.db
      .insertInto("instances")
      .values({ name, account_id: account.id, created_by: null, created_at: "2026-09-30T00:00:00.000Z" })
      .execute();
  }
  // bot-a runs, bot-b is meant to run but down, bot-c was stopped by the user.
  await t.db.updateTable("instances").set({ should_run: 1 }).where("name", "in", ["bot-a", "bot-b"]).execute();
  await t.db.updateTable("instances").set({ stopped_by_user: 1 }).where("name", "=", "bot-c").execute();
  status = { "bot-a": "running", "bot-b": "stopped", "bot-c": "stopped" };
  calls = [];
  labels = {};
  failStop = new Set();
  failStart = new Set();
  failList = false;
  onLogs = () => undefined;
  exitCodes = {};
  now = new Date("2026-12-05T08:00:00Z");
});
afterEach(async () => {
  await t.app.close();
});

describe("global pause", () => {
  it("stops what runs, and resuming starts exactly those again through the scheduler", async () => {
    const pause = service();
    const scheduler = new Scheduler({
      db: t.db,
      runtime,
      news: new NewsCalendar({ db: t.db, log: t.app.log, url: undefined }),
      log: t.app.log,
      now: () => now,
      paused: () => pause.active(),
    });
    pause.onResume = () => scheduler.check();

    const result = await pause.pause({ by: "admin-user" }, { userId: undefined });
    // bot-b is meant to run but down: not stopped, not held, left to the keeper after the pause.
    expect(result?.stopped).toEqual(["bot-a"]);
    expect(await pause.pause({}, { userId: undefined })).toBeUndefined();
    expect(calls).toEqual(["stop bot-a"]);
    expect(await rows()).toMatchObject([
      { name: "bot-a", should_run: 0, stopped_by_user: 1, held_by_pause: 1 },
      { name: "bot-b", should_run: 1, stopped_by_user: 0, held_by_pause: 0 },
      { name: "bot-c", should_run: 0, held_by_pause: 0 },
    ]);

    // Neither the keeper nor the scheduler starts anything meanwhile.
    const keeper = new InstanceKeeper({
      labelPrefix: "wickwatch",
      db: t.db,
      runtime,
      log: t.app.log,
      paused: () => pause.active(),
    });
    await keeper.check();
    await scheduler.check();
    expect(calls).toEqual(["stop bot-a"]);

    await pause.resume({ userId: undefined });
    expect(pause.active()).toBe(false);
    expect(calls.sort()).toEqual(["start bot-a", "stop bot-a"]);
    expect(await rows()).toMatchObject([
      { name: "bot-a", should_run: 1, stopped_by_user: 0, held_by_pause: 0, paused_until: null },
      { name: "bot-b", should_run: 1, stopped_by_user: 0, held_by_pause: 0, paused_until: null },
      { name: "bot-c", should_run: 0, stopped_by_user: 1 },
    ]);
    const actions = await t.db.selectFrom("audit_log").select(["action", "details"]).execute();
    expect(actions.map((a) => a.action)).toEqual(expect.arrayContaining(["system.pause", "system.resume"]));
    expect(pause.holds(accountNumber)).toBe(false);
  });

  it("stops a bot whose emergency stop had failed, but does not start it on resume", async () => {
    await t.db
      .updateTable("instances")
      .set({ should_run: 0, stopped_by_user: 1, stop_pending: "2026-12-05T07:59:00.000Z" })
      .where("name", "=", "bot-a")
      .execute();
    const pause = service();
    expect((await pause.pause({}, { userId: undefined }))?.stopped).toEqual(["bot-a"]);
    expect((await rows())[0]).toMatchObject({ name: "bot-a", held_by_pause: 0, paused_until: null });
    await pause.resume({ userId: undefined });
    expect((await rows())[0]).toMatchObject({ should_run: 0, stopped_by_user: 1, paused_until: null });
    expect(calls).toEqual(["stop bot-a"]);
  });

  it("also stops a running bot it does not manage, starts it on resume, and counts its account as busy", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    const result = await pause.pause({}, { userId: undefined });
    expect(result?.stopped).toEqual(["bot-a", "loose-bot"]);
    expect(calls).toContain("stop loose-bot");
    await pause.resume({ userId: undefined });
    expect(calls).toContain("start loose-bot");

    // All managed instances paused by a schedule, but the loose bot runs: the account is still asked.
    await t.db.updateTable("instances").set({ paused_until: "2026-12-06T22:00:00.000Z" }).execute();
    await pause.refresh();
    expect(pause.holds(accountNumber)).toBe(false);
  });

  it("stops what may still trade, holds only what is up, and leaves crashed bots alone", async () => {
    status = { "bot-a": "restarting", "bot-b": "unknown", "bot-c": "running", "loose-sick": "error" };
    status["loose-crashed"] = "error";
    exitCodes["loose-crashed"] = 1;
    labels["loose-sick"] = buildLabels("wickwatch", { account: accountNumber });
    labels["loose-crashed"] = buildLabels("wickwatch", { account: accountNumber });
    // bot-c's schedule pause began, but its stop failed: it keeps the schedule's mark and is not held.
    await t.db
      .updateTable("instances")
      .set({ paused_until: "2026-12-06T22:00:00.000Z" })
      .where("name", "=", "bot-c")
      .execute();
    const pause = service();
    const result = await pause.pause({}, { userId: undefined });
    // The crashed container (exited 1) neither trades nor logs in: not stopped, not started on resume.
    expect(result).toMatchObject({ stopped: ["bot-a", "bot-b", "bot-c", "loose-sick"], failed: [] });
    expect(await rows()).toMatchObject([
      { name: "bot-a", held_by_pause: 1 },
      { name: "bot-b", held_by_pause: 0 },
      { name: "bot-c", held_by_pause: 0, paused_until: "2026-12-06T22:00:00.000Z" },
    ]);
    calls = [];
    // The one stopped running unhealthy is not started again, but named, in the answer and the audit entry.
    expect(await pause.resume({ userId: undefined })).toEqual({
      failed: [],
      leftStopped: ["loose-sick"],
      notStopped: [],
    });
    expect(calls.filter((c) => c.includes("loose"))).toEqual([]);
    const entry = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "system.resume")
      .executeTakeFirstOrThrow();
    expect(JSON.parse(entry.details ?? "{}")).toMatchObject({ ok: true, leftStopped: ["loose-sick"] });
  });

  it("keeps an account quiet although a crashed container of it is left over", async () => {
    await t.db.updateTable("instances").set({ paused_until: "2026-12-06T22:00:00.000Z" }).execute();
    status = { "bot-a": "stopped", "bot-b": "stopped", "bot-c": "stopped", "old-bot": "error" };
    exitCodes["old-bot"] = 1;
    labels["old-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    await pause.refresh();
    expect(pause.holds(accountNumber)).toBe(true);
  });

  it("leaves bots without a managed row stopped that were released meanwhile, also after a restart", async () => {
    for (const [ref, account] of [
      ["loose-a", accountNumber],
      ["loose-b", accountNumber],
      ["loose-other", "999"],
    ] as const) {
      status[ref] = "running";
      labels[ref] = buildLabels("wickwatch", { account });
    }
    await service().pause({}, { userId: undefined });
    const pause = service();
    await pause.load();
    // Started or stopped by hand, or its account emergency-stopped: the user's decision stands.
    pause.release({ ref: "loose-other", run: false });
    pause.release({ account: accountNumber });
    // Saved after what runs in the pause's queue: a second pause request waits for it (and finds it paused).
    expect(await pause.pause({}, { userId: undefined })).toBeUndefined();
    calls = [];
    const restarted = service();
    await restarted.load();
    expect(await restarted.resume({ userId: undefined })).toEqual({ failed: [], leftStopped: [], notStopped: [] });
    expect(calls.filter((c) => c.includes("loose"))).toEqual([]);
  });

  it("stays paused when the stored pause cannot be read, instead of failing to start, and keeps its time", async () => {
    for (const damaged of ["{not json", "null", "{}"]) {
      await writeSetting(t.db, "global_pause", damaged, now);
      const pause = service();
      await pause.load();
      expect(pause.current()).toEqual({ since: now.toISOString() });
      now = new Date(now.getTime() + 60_000);
      const restarted = service();
      await restarted.load();
      expect(restarted.current()).toEqual(pause.current());
    }
  });

  it("reads bots stored as bare refs by an earlier build", async () => {
    status["loose-bot"] = "stopped";
    const stored = { pause: { since: now.toISOString() }, unmanaged: ["loose-bot"] };
    await writeSetting(t.db, "global_pause", JSON.stringify(stored), now);
    const pause = service();
    await pause.load();
    expect(await pause.resume({ userId: undefined })).toEqual({ failed: [], leftStopped: [], notStopped: [] });
    expect(calls).toContain("start loose-bot");
  });

  it("names the instances it could not stop instead of counting them as stopped", async () => {
    failStop.add("bot-a");
    const result = await service().pause({}, { userId: undefined });
    expect(result).toMatchObject({ stopped: [], failed: ["bot-a"] });
    const entry = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "system.pause")
      .executeTakeFirstOrThrow();
    expect(JSON.parse(entry.details ?? "{}")).toMatchObject({ ok: false, failed: ["bot-a"] });
  });

  it("runs pause requests one at a time: a second one at the same time finds it paused", async () => {
    const pause = service();
    const [first, second] = await Promise.all([
      pause.pause({}, { userId: undefined }),
      pause.pause({}, { userId: undefined }),
    ]);
    expect(first?.stopped).toEqual(["bot-a"]);
    expect(second).toBeUndefined();
    const entries = await t.db.selectFrom("audit_log").select("id").where("action", "=", "system.pause").execute();
    expect(entries).toHaveLength(1);
  });

  it("keeps the keeper from starting an instance when the pause began during its check", async () => {
    let paused = false;
    const keeper = new InstanceKeeper({
      labelPrefix: "wickwatch",
      db: t.db,
      runtime,
      log: t.app.log,
      paused: () => paused,
    });
    // bot-b is meant to run and ended cleanly; the pause begins while the keeper reads its log.
    onLogs = () => {
      paused = true;
    };
    await keeper.check();
    expect(calls).toEqual([]);
  });

  it("survives a restart and ends by itself at its time", async () => {
    await service().pause({ until: "2026-12-05T09:00:00.000Z" }, { userId: undefined });
    const restarted = service();
    await restarted.load();
    expect(restarted.current()).toMatchObject({ until: "2026-12-05T09:00:00.000Z" });
    await restarted.tick();
    expect(restarted.active()).toBe(true);
    now = new Date("2026-12-05T09:00:01Z");
    await restarted.tick();
    expect(restarted.active()).toBe(false);
    const resume = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "system.resume")
      .executeTakeFirstOrThrow();
    expect(JSON.parse(resume.details ?? "{}")).toMatchObject({ automatic: true });
  });

  it("holds back the broker's read queries, but not trading actions", async () => {
    const asked: string[] = [];
    const broker = {
      id: "fake",
      stats: async () => asked.push("stats"),
      positions: async () => asked.push("positions"),
      closePosition: async () => asked.push("closePosition"),
      emergencyStop: async () => asked.push("emergencyStop"),
    } as unknown as BrokerAdapter;
    let holds = false;
    const guarded = withPause(broker, { holds: () => holds });
    const c = { login: "x", secret: "y" };

    await guarded.stats(c, "1");
    holds = true;
    const held = await guarded.positions(c, "1").catch((e: unknown) => e);
    expect(isAdapterError(held, "paused")).toBe(true);
    await guarded.closePosition(c, "1", "7");
    await guarded.emergencyStop(c, "1");
    expect(asked).toEqual(["stats", "closePosition", "emergencyStop"]);
  });

  it("keeps an account quiet while all its instances are held by a schedule's pause", async () => {
    const pause = service();
    await pause.load();
    expect(pause.holds(accountNumber)).toBe(false);
    await t.db
      .updateTable("instances")
      .set({ paused_until: "2026-12-06T22:00:00.000Z", pause_reasons: "weekend" })
      .execute();
    await pause.tick();
    expect(pause.holds(accountNumber)).toBe(true);
    // One instance meant to run without a pause: the account is asked again.
    await t.db.updateTable("instances").set({ paused_until: null }).where("name", "=", "bot-c").execute();
    await pause.tick();
    expect(pause.holds(accountNumber)).toBe(false);
  });

  it("keeps an account quiet when an instance was already stopped as its schedule's pause began", async () => {
    status = { "bot-a": "stopped", "bot-b": "stopped", "bot-c": "stopped" };
    await t.db
      .updateTable("instances")
      .set({ paused_until: "2026-12-06T22:00:00.000Z", pause_reasons: "weekend" })
      .where("name", "!=", "bot-c")
      .execute();
    // The scheduler marks only the window on one that was not up (e.g. never started), no paused_until.
    await t.db
      .updateTable("instances")
      .set({ schedule_window: "2026-12-04T22:00:00.000Z" })
      .where("name", "=", "bot-c")
      .execute();
    const pause = service();
    await pause.load();
    expect(pause.holds(accountNumber)).toBe(true);
    // Its window over (cleared by the scheduler): the account is asked again.
    await t.db.updateTable("instances").set({ schedule_window: null }).where("name", "=", "bot-c").execute();
    await pause.tick();
    expect(pause.holds(accountNumber)).toBe(false);
  });

  it("starts when the runtime cannot be reached yet, and counts no account quiet until it answers", async () => {
    await t.db.updateTable("instances").set({ paused_until: "2026-12-06T22:00:00.000Z" }).execute();
    failList = true;
    const pause = service();
    await pause.load();
    // A bot may run on it: the loss guard keeps watching.
    expect(pause.holds(accountNumber)).toBe(false);
    failList = false;
    await pause.tick();
    expect(pause.holds(accountNumber)).toBe(true);
  });

  it("runs refreshes one at a time, so an older answer does not overwrite a newer one", async () => {
    await t.db.updateTable("instances").set({ paused_until: "2026-12-06T22:00:00.000Z" }).execute();
    const pause = service();
    await pause.refresh();
    expect(pause.holds(accountNumber)).toBe(true);
    // The first check's answer comes late, from before a bot without a managed row started.
    const before = await runtime.list();
    let answer: () => void = () => undefined;
    const late = new Promise<void>((resolve) => (answer = resolve));
    const list = vi.spyOn(runtime, "list").mockImplementationOnce(async () => {
      await late;
      return before;
    });
    const first = pause.refresh();
    await vi.waitFor(() => {
      expect(list).toHaveBeenCalled();
    });
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const second = pause.refresh();
    await new Promise((resolve) => setTimeout(resolve, 10));
    answer();
    await Promise.all([first, second]);
    list.mockRestore();
    expect(pause.holds(accountNumber)).toBe(false);
  });

  it("keeps the managed instances it stopped without holding them out of the alerts, also after a restart", async () => {
    status["bot-a"] = "error";
    const pause = service();
    await pause.pause({}, { userId: undefined });
    expect(pause.stoppedByPause()).toEqual(["bot-a"]);
    const restarted = service();
    await restarted.load();
    expect(restarted.stoppedByPause()).toEqual(["bot-a"]);
    calls = [];
    await restarted.resume({ userId: undefined });
    expect(restarted.stoppedByPause()).toEqual([]);
    // Not held: the instance keeper's after the pause, not started by resume.
    expect(calls).not.toContain("start bot-a");
  });

  it("lets a user's action that began before the pause and was done after it read the runtime win", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    // The user's stop is under way while the pause reads the runtime (it still sees the bot running) and stops it.
    await pause.pause({}, { userId: undefined });
    pause.release({ ref: "loose-bot", run: false });
    calls = [];
    await pause.resume({ userId: undefined });
    // Stopped by the user: resume leaves it stopped.
    expect(calls).not.toContain("start loose-bot");
  });

  it("alerts for a managed instance it could not stop, and for one started by hand meanwhile", async () => {
    status["bot-a"] = "error";
    status["bot-c"] = "error";
    failStop.add("bot-c");
    const pause = service();
    await pause.pause({}, { userId: undefined });
    expect(pause.stoppedByPause()).toEqual(["bot-a"]);
    pause.release({ ref: "bot-a", run: true });
    // Saved in the pause's queue: a second pause request waits for it.
    await pause.pause({}, { userId: undefined });
    const restarted = service();
    await restarted.load();
    expect(restarted.stoppedByPause()).toEqual([]);
  });

  it("lets a user's action done while the pause waited for the runtime win: it may have seen the action's result or not", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    // The pause waits for the runtime's list while the user acts on the bot: the action came after it began.
    const realList = runtime.list.bind(runtime);
    let answer: () => void = () => undefined;
    const late = new Promise<void>((resolve) => (answer = resolve));
    const list = vi.spyOn(runtime, "list").mockImplementationOnce(async () => {
      await late;
      return realList();
    });
    const paused = pause.pause({}, { userId: undefined });
    await vi.waitFor(() => {
      expect(list).toHaveBeenCalled();
    });
    // Stopped by hand while the pause asked the runtime: leaving it stopped is the safe side.
    pause.release({ ref: "loose-bot", run: false });
    answer();
    await paused;
    list.mockRestore();
    calls = [];
    expect(await pause.resume({ userId: undefined })).toEqual({ failed: [], leftStopped: [], notStopped: [] });
    expect(calls).not.toContain("start loose-bot");
  });

  it("keeps a bot whose action was done before the pause asked the runtime", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    // Started by hand, done before the pause began: the pause saw it running, stops it and starts it again.
    pause.release({ ref: "loose-bot", run: true });
    await pause.pause({}, { userId: undefined });
    calls = [];
    await pause.resume({ userId: undefined });
    expect(calls).toContain("start loose-bot");
  });

  it("applies a release whose action began while the pause was set up and was done after it read the runtime", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    // The pause has read the runtime and waits for its stops while the user's action on the bot is done.
    const realStop = runtime.stop.bind(runtime);
    let answer: () => void = () => undefined;
    const late = new Promise<void>((resolve) => (answer = resolve));
    const stop = vi.spyOn(runtime, "stop").mockImplementationOnce(async (ref) => {
      await late;
      return realStop(ref);
    });
    const paused = pause.pause({}, { userId: undefined });
    await vi.waitFor(() => {
      expect(stop).toHaveBeenCalled();
    });
    pause.release({ ref: "loose-bot", run: false });
    answer();
    await paused;
    stop.mockRestore();
    calls = [];
    await pause.resume({ userId: undefined });
    expect(calls).not.toContain("start loose-bot");
  });

  it("forgets a bot without a managed row it could not stop: it still runs, alerts and is not started on resume", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    failStop.add("loose-bot");
    const pause = service();
    await pause.pause({}, { userId: undefined });
    expect(pause.stoppedByPause()).toEqual([]);
    const restarted = service();
    await restarted.load();
    expect(restarted.stoppedByPause()).toEqual([]);
    failStop.clear();
    calls = [];
    await pause.resume({ userId: undefined });
    expect(calls).not.toContain("start loose-bot");
  });

  it("stops again a bot it started on resume whose account was emergency-stopped meanwhile", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    await pause.pause({}, { userId: undefined });
    // The start is under way when the emergency stop releases the account (and looks at the runtime).
    const realStart = runtime.start.bind(runtime);
    let answer: () => void = () => undefined;
    const late = new Promise<void>((resolve) => (answer = resolve));
    const start = vi.spyOn(runtime, "start").mockImplementationOnce(async (ref) => {
      await late;
      return realStart(ref);
    });
    calls = [];
    const resumed = pause.resume({ userId: undefined });
    await vi.waitFor(() => {
      expect(start).toHaveBeenCalled();
    });
    pause.release({ account: accountNumber });
    answer();
    await resumed;
    start.mockRestore();
    expect(calls).toEqual(["start loose-bot", "stop loose-bot"]);
    expect(status["loose-bot"]).toBe("stopped");
    // Not audited as started: named as stopped again.
    const entry = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "system.resume")
      .executeTakeFirstOrThrow();
    const details = JSON.parse(entry.details ?? "{}") as Record<string, unknown>;
    expect(details).toMatchObject({ ok: true, stoppedAgain: ["loose-bot"] });
    expect(details.unmanaged).toBeUndefined();
  });

  it("names a bot of an emergency-stopped account it started on resume and could not stop again", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    await pause.pause({}, { userId: undefined });
    const realStart = runtime.start.bind(runtime);
    let answer: () => void = () => undefined;
    const late = new Promise<void>((resolve) => (answer = resolve));
    const start = vi.spyOn(runtime, "start").mockImplementationOnce(async (ref) => {
      await late;
      return realStart(ref);
    });
    const resumed = pause.resume({ userId: undefined });
    await vi.waitFor(() => {
      expect(start).toHaveBeenCalled();
    });
    pause.release({ account: accountNumber });
    failStop.add("loose-bot");
    answer();
    expect(await resumed).toEqual({ failed: [], leftStopped: [], notStopped: ["loose-bot"] });
    start.mockRestore();
    const entry = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "system.resume")
      .executeTakeFirstOrThrow();
    expect(JSON.parse(entry.details ?? "{}")).toMatchObject({ ok: false, notStopped: ["loose-bot"] });
  });

  it("leaves the bots of an account whose emergency stop runs to it when a pause begins meanwhile", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    // The pause reads the runtime before the stop stopped anything (here it fails): bot-a and loose-bot still run.
    let result: Awaited<ReturnType<GlobalPauseService["pause"]>>;
    await pause.halt(accountNumber, async () => {
      result = await pause.pause({}, { userId: undefined });
    });
    // Stopped all the same, in case the emergency stop fails, but not kept for resume.
    expect(result).toMatchObject({ stopped: ["bot-a", "loose-bot"], failed: [] });
    expect(status).toMatchObject({ "bot-a": "stopped", "loose-bot": "stopped" });
    expect(pause.stoppedByPause()).toEqual([]);
    expect(await rows()).toMatchObject([{ name: "bot-a", held_by_pause: 0 }, { name: "bot-b" }, { name: "bot-c" }]);
    calls = [];
    await pause.resume({ userId: undefined });
    expect(calls).toEqual([]);
  });

  it("leaves the bots to an emergency stop that began and ended while the pause waited for the runtime", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    const before = await runtime.list();
    let answer: () => void = () => undefined;
    const late = new Promise<void>((resolve) => (answer = resolve));
    // The runtime's answer is from before the stop.
    const list = vi.spyOn(runtime, "list").mockImplementationOnce(async () => {
      await late;
      return before;
    });
    const paused = pause.pause({}, { userId: undefined });
    await vi.waitFor(() => {
      expect(list).toHaveBeenCalled();
    });
    await pause.halt(accountNumber, async () => {
      status["bot-a"] = "stopped";
      status["loose-bot"] = "stopped";
    });
    answer();
    await paused;
    list.mockRestore();
    expect(pause.stoppedByPause()).toEqual([]);
    expect(await rows()).toMatchObject([{ name: "bot-a", held_by_pause: 0 }, { name: "bot-b" }, { name: "bot-c" }]);
  });

  it("no longer holds a managed instance the user stopped by hand while the pause read the runtime", async () => {
    const pause = service();
    await pause.pause({}, { userId: undefined });
    expect(await rows()).toMatchObject([{ name: "bot-a", held_by_pause: 1 }, { name: "bot-b" }, { name: "bot-c" }]);
    // Done after the pause read the runtime: the user's stop wins, resume does not hand it to the scheduler.
    pause.release({ ref: "bot-a", run: false });
    // Applied in the pause's queue: a second pause request waits for it.
    await pause.pause({}, { userId: undefined });
    expect(await rows()).toMatchObject([
      { name: "bot-a", held_by_pause: 0, should_run: 0, stopped_by_user: 1 },
      { name: "bot-b" },
      { name: "bot-c" },
    ]);
  });

  it("marks a held instance started by hand while the pause was set up as meant to run again", async () => {
    const pause = service();
    await pause.pause({}, { userId: undefined });
    // The pause's flags overwrote the user's start; the release puts it back, so its being stopped shows.
    pause.release({ ref: "bot-a", run: true });
    await pause.pause({}, { userId: undefined });
    expect(await rows()).toMatchObject([
      { name: "bot-a", held_by_pause: 0, should_run: 1, stopped_by_user: 0 },
      { name: "bot-b" },
      { name: "bot-c" },
    ]);
  });

  it("does not start the bots of an account emergency-stopped while the resume waited in the queue", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    await pause.pause({}, { userId: undefined });
    calls = [];
    // Asked for, but not begun yet: the resume waits for its turn in the pause's queue when the account is stopped.
    const resumed = pause.resume({ userId: undefined });
    pause.release({ account: accountNumber });
    await resumed;
    expect(calls).not.toContain("start loose-bot");
  });

  it("lists the runtime once for a burst of changes", async () => {
    const pause = service();
    const list = vi.spyOn(runtime, "list");
    await Promise.all([pause.refresh(), pause.refresh(), pause.refresh()]);
    // Asked for before the first one began: all three share one list.
    expect(list).toHaveBeenCalledTimes(1);
    list.mockRestore();
  });

  it("saves a release again at the next check when saving it failed, so a restart keeps it", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    await pause.pause({}, { userId: undefined });
    await sql`ALTER TABLE settings RENAME TO settings_away`.execute(t.db);
    pause.release({ ref: "loose-bot", run: false });
    // The save runs in the pause's queue: a second pause request waits for it.
    await pause.pause({}, { userId: undefined });
    await sql`ALTER TABLE settings_away RENAME TO settings`.execute(t.db);
    await pause.tick();
    calls = [];
    const restarted = service();
    await restarted.load();
    await restarted.resume({ userId: undefined });
    expect(calls).not.toContain("start loose-bot");
  });

  it("leaves out what it cannot read of a stored pause, and logs it", async () => {
    const error = vi.spyOn(t.app.log, "error");
    const stored = {
      pause: { since: now.toISOString(), until: "garbage", by: 5 },
      unmanaged: ["loose-a", { account: accountNumber }],
      alsoStopped: ["bot-a", 7],
    };
    await writeSetting(t.db, "global_pause", JSON.stringify(stored), now);
    const pause = service();
    await pause.load();
    expect(pause.current()).toEqual({ since: now.toISOString() });
    expect(pause.stoppedByPause()).toEqual(["loose-a", "bot-a"]);
    expect(error).toHaveBeenCalledWith(
      { dropped: ["until", "by", "unmanaged[1]", "alsoStopped[1]"] },
      expect.any(String),
    );
  });

  it("reports a resume as done once the pause ended, and audits the bots it could not start", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    await pause.pause({}, { userId: undefined });
    failStart.add("loose-bot");
    failList = true;
    await expect(pause.resume({ userId: undefined })).resolves.toEqual({
      failed: ["loose-bot"],
      leftStopped: [],
      notStopped: [],
    });
    expect(pause.active()).toBe(false);
    const entry = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "system.resume")
      .executeTakeFirstOrThrow();
    expect(JSON.parse(entry.details ?? "{}")).toMatchObject({ ok: false, failed: ["loose-bot"] });
  });

  it("runs a check asked for during a running one right after it, so a resume starts the held bots", async () => {
    let release: () => void = () => undefined;
    let block = true;
    const scheduler = new Scheduler({
      db: t.db,
      runtime,
      news: new NewsCalendar({ db: t.db, log: t.app.log, url: undefined }),
      log: t.app.log,
      now: () => now,
      checked: () => (block ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve()),
    });
    const first = scheduler.check();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The pause ended while the first check ran (as resuming marks it): the second check must see it.
    await t.db.updateTable("instances").set({ paused_until: now.toISOString() }).where("name", "=", "bot-b").execute();
    block = false;
    await scheduler.check();
    release();
    await first;
    expect(calls).toEqual(["start bot-b"]);
  });
});

describe("pause API", () => {
  it("needs an admin and the confirmation, and shows the pause in the overview without account or stop alerts", async () => {
    const viewer = await loginAs(t, "viewer");
    expect((await inject("POST", "/pause", { confirm: "pause" }, viewer)).statusCode).toBe(403);
    expect((await inject("POST", "/pause", {})).statusCode).toBe(400);
    expect((await inject("POST", "/pause", { confirm: "pause", until: "2020-01-01T00:00:00Z" })).statusCode).toBe(400);

    const paused = await inject("POST", "/pause", { confirm: "pause" });
    expect(paused.statusCode).toBe(200);
    const body = paused.json<{ pause: { by?: string }; stopped: string[] }>();
    expect(body.pause.by).toBe("admin-user");
    expect(Array.isArray(body.stopped)).toBe(true);
    expect((await inject("POST", "/pause", { confirm: "pause" })).statusCode).toBe(409);
    expect((await inject("GET", "/pause", undefined, viewer)).json()).toMatchObject({ pause: { by: "admin-user" } });

    const overview = (await inject("GET", "/overview")).json<{
      pause?: object;
      accounts: { error?: string; state: string; openPositions?: number }[];
      instances: { status: string; openPositions?: number }[];
      alerts: { code: string }[];
    }>();
    expect(overview.pause).toBeDefined();
    expect(overview.accounts.every((a) => a.error === "paused" && a.state !== "error")).toBe(true);
    // Not asked, so unknown: not "none open".
    expect(overview.accounts.every((a) => a.openPositions === undefined)).toBe(true);
    expect(overview.instances.every((i) => i.openPositions === undefined)).toBe(true);
    // The demo runtime's bots have no managed row: the pause stopped them on purpose, which is no alert.
    expect(body.stopped.length).toBeGreaterThan(0);
    expect(overview.instances.some((i) => i.status === "stopped")).toBe(true);
    expect(overview.alerts.map((a) => a.code)).not.toContain("account_error");
    expect(overview.alerts.map((a) => a.code)).not.toContain("instance_stopped");

    const audit = await t.db
      .selectFrom("audit_log")
      .select("user_id")
      .where("action", "=", "system.pause")
      .executeTakeFirstOrThrow();
    expect(audit.user_id).not.toBeNull();

    const resumed = await inject("DELETE", "/pause");
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json()).toEqual({ failed: [], leftStopped: ["beta-us500-own"], notStopped: [] });
    expect((await inject("GET", "/pause")).json()).toEqual({});
  });

  it("asks for the confirmation word as the other destructive actions do", async () => {
    const wrong = await inject("POST", "/pause", { confirm: "yes" });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toEqual({ error: "confirmation_required" });
    expect(t.app.pause.active()).toBe(false);
  });

  it("ends an account's quiet time at once when a bot without a managed row is started by hand", async () => {
    await t.db.updateTable("instances").set({ paused_until: "2026-12-06T22:00:00.000Z" }).execute();
    const own = (await t.adapters.runtime.list()).filter(
      (i) => readLabels("wickwatch", i.labels).account === accountNumber,
    );
    expect(own.length).toBeGreaterThan(0);
    for (const i of own) expect((await inject("POST", `/instances/${i.ref}/stop`)).statusCode).toBe(204);
    // Runs after the refresh the stop's change notice asked for.
    await t.app.pause.refresh({ runtime: false });
    expect(t.app.pause.holds(accountNumber)).toBe(true);
    expect((await inject("POST", `/instances/${own[0]?.ref ?? ""}/start`)).statusCode).toBe(204);
    await t.app.pause.refresh({ runtime: false });
    expect(t.app.pause.holds(accountNumber)).toBe(false);
  });

  it("keeps a bot whose start by hand failed during the pause, and names it when resume cannot start it either", async () => {
    await inject("POST", "/pause", { confirm: "pause" });
    const [bot] = t.app.pause.stoppedByPause();
    expect(bot).toBeDefined();
    const start = t.adapters.runtime.start.bind(t.adapters.runtime);
    vi.spyOn(t.adapters.runtime, "start").mockImplementation((ref) =>
      ref === bot ? Promise.reject(new Error("docker unreachable")) : start(ref),
    );
    expect((await inject("POST", `/instances/${bot ?? ""}/start`)).statusCode).toBeGreaterThanOrEqual(500);
    expect((await inject("DELETE", "/pause")).json()).toEqual({
      failed: [bot],
      leftStopped: ["beta-us500-own"],
      notStopped: [],
    });
  });

  it("alerts for a bot the automatic resume could not start", async () => {
    await inject("POST", "/pause", { confirm: "pause" });
    const [bot] = t.app.pause.stoppedByPause();
    const start = t.adapters.runtime.start.bind(t.adapters.runtime);
    vi.spyOn(t.adapters.runtime, "start").mockImplementation((ref) =>
      ref === bot ? Promise.reject(new Error("docker unreachable")) : start(ref),
    );
    expect(await t.app.pause.resume({ userId: undefined })).toEqual({
      failed: [bot],
      leftStopped: ["beta-us500-own"],
      notStopped: [],
    });
    const overview = (await inject("GET", "/overview")).json<{ alerts: { code: string; subject: string }[] }>();
    expect(overview.alerts).toContainEqual(expect.objectContaining({ code: "instance_stopped", subject: bot }));
  });

  it("does not start the bots of an account emergency-stopped during the pause when it resumes", async () => {
    await inject("POST", "/pause", { confirm: "pause" });
    // The demo runtime's bots have no managed row: the pause stopped them and keeps them for resume.
    expect((await inject("POST", "/accounts/1111111/emergency-stop", { confirm: "1111111" })).statusCode).toBe(200);
    expect((await inject("DELETE", "/pause")).json()).toEqual({
      failed: [],
      leftStopped: ["beta-us500-own"],
      notStopped: [],
    });
    const overview = (await inject("GET", "/overview")).json<{ instances: { account?: string; status: string }[] }>();
    const of = (account: string) => overview.instances.filter((i) => i.account === account).map((i) => i.status);
    expect(of("1111111").length).toBeGreaterThan(0);
    expect(of("1111111").every((s) => s === "stopped")).toBe(true);
    expect(of("2222222")).toContain("running");
  });
});

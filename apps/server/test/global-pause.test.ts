import {
  buildLabels,
  isAdapterError,
  type BrokerAdapter,
  type RuntimeAdapter,
  type RuntimeInstance,
} from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InstanceKeeper } from "../src/services/instance-keeper";
import { GlobalPauseService, withPause } from "../src/services/global-pause";
import { NewsCalendar } from "../src/services/news-calendar";
import { Scheduler } from "../src/services/scheduler";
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

const runtime = {
  list: async () => {
    if (failList) throw new Error("docker unreachable");
    return Object.entries(status).map(([ref, s]) => ({
      ref,
      labels: labels[ref] ?? {},
      status: s,
      restartCount: 0,
      exitCode: 0,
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
  now = new Date("2026-12-05T08:00:00Z");
});
afterEach(async () => {
  await t.app.close();
});

describe("global pause", () => {
  it("stops what runs or is meant to run, and resuming starts exactly those again through the scheduler", async () => {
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
    expect(result?.stopped).toEqual(["bot-a", "bot-b"]);
    expect(await pause.pause({}, { userId: undefined })).toBeUndefined();
    expect(calls).toEqual(["stop bot-a"]);
    expect(await rows()).toMatchObject([
      { name: "bot-a", should_run: 0, stopped_by_user: 1, held_by_pause: 1 },
      { name: "bot-b", should_run: 0, stopped_by_user: 1, held_by_pause: 1 },
      { name: "bot-c", should_run: 0, held_by_pause: 0 },
    ]);

    // Neither the keeper nor the scheduler starts anything meanwhile.
    const keeper = new InstanceKeeper({ db: t.db, runtime, log: t.app.log, paused: () => pause.active() });
    await keeper.check();
    await scheduler.check();
    expect(calls).toEqual(["stop bot-a"]);

    await pause.resume({ userId: undefined });
    expect(pause.active()).toBe(false);
    expect(calls.sort()).toEqual(["start bot-a", "start bot-b", "stop bot-a"]);
    expect(await rows()).toMatchObject([
      { name: "bot-a", should_run: 1, stopped_by_user: 0, held_by_pause: 0, paused_until: null },
      { name: "bot-b", should_run: 1, stopped_by_user: 0, held_by_pause: 0, paused_until: null },
      { name: "bot-c", should_run: 0, stopped_by_user: 1 },
    ]);
    const actions = await t.db.selectFrom("audit_log").select(["action", "details"]).execute();
    expect(actions.map((a) => a.action)).toEqual(expect.arrayContaining(["system.pause", "system.resume"]));
    expect(pause.holds(accountNumber)).toBe(false);
  });

  it("also stops a running bot it does not manage, starts it on resume, and counts its account as busy", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    const result = await pause.pause({}, { userId: undefined });
    expect(result?.stopped).toEqual(["bot-a", "bot-b", "loose-bot"]);
    expect(calls).toContain("stop loose-bot");
    await pause.resume({ userId: undefined });
    expect(calls).toContain("start loose-bot");

    // All managed instances paused by a schedule, but the loose bot runs: the account is still asked.
    await t.db.updateTable("instances").set({ paused_until: "2026-12-06T22:00:00.000Z" }).execute();
    await pause.refresh();
    expect(pause.holds(accountNumber)).toBe(false);
  });

  it("names the instances it could not stop instead of counting them as stopped", async () => {
    failStop.add("bot-a");
    const result = await service().pause({}, { userId: undefined });
    expect(result).toMatchObject({ stopped: ["bot-b"], failed: ["bot-a"] });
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
    expect(first?.stopped).toEqual(["bot-a", "bot-b"]);
    expect(second).toBeUndefined();
    const entries = await t.db.selectFrom("audit_log").select("id").where("action", "=", "system.pause").execute();
    expect(entries).toHaveLength(1);
  });

  it("keeps the keeper from starting an instance when the pause began during its check", async () => {
    let paused = false;
    const keeper = new InstanceKeeper({ db: t.db, runtime, log: t.app.log, paused: () => paused });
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

  it("starts when the runtime cannot be reached yet, reading the quiet accounts from the database", async () => {
    await t.db.updateTable("instances").set({ paused_until: "2026-12-06T22:00:00.000Z" }).execute();
    failList = true;
    const pause = service();
    await pause.load();
    expect(pause.holds(accountNumber)).toBe(true);
  });

  it("reports a resume as done once the pause ended, and audits the bots it could not start", async () => {
    status["loose-bot"] = "running";
    labels["loose-bot"] = buildLabels("wickwatch", { account: accountNumber });
    const pause = service();
    await pause.pause({}, { userId: undefined });
    failStart.add("loose-bot");
    failList = true;
    await expect(pause.resume({ userId: undefined })).resolves.toBeUndefined();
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

    expect((await inject("DELETE", "/pause")).statusCode).toBe(204);
    expect((await inject("GET", "/pause")).json()).toEqual({});
  });
});

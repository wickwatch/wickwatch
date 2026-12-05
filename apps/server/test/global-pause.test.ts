import { isAdapterError, type BrokerAdapter, type RuntimeAdapter, type RuntimeInstance } from "@wickwatch/core";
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

const runtime = {
  list: async () =>
    Object.entries(status).map(([ref, s]) => ({ ref, labels: {}, status: s, restartCount: 0, exitCode: 0 })),
  start: async (ref: string) => {
    calls.push(`start ${ref}`);
    status[ref] = "running";
  },
  stop: async (ref: string) => {
    calls.push(`stop ${ref}`);
    status[ref] = "stopped";
  },
  logs: async function* () {},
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
  new GlobalPauseService({ db: t.db, runtime, brokerId: t.adapters.broker.id, log: t.app.log, now: () => now });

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
});

describe("pause API", () => {
  it("needs an admin and the confirmation, and shows the pause in the overview without account alerts", async () => {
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
      accounts: { error?: string; state: string }[];
      alerts: { code: string }[];
    }>();
    expect(overview.pause).toBeDefined();
    expect(overview.accounts.every((a) => a.error === "paused" && a.state !== "error")).toBe(true);
    expect(overview.alerts.some((a) => a.code === "account_error")).toBe(false);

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

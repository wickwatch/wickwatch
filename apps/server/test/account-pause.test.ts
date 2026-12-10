import { buildLabels, type AccountStats, type Deal, type Position, type RuntimeInstance } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loginAs, startApp, type TestApp } from "./helpers";

let t: TestApp;
let admin: string;
let number: string;
let instances: RuntimeInstance[];
let positions: Position[];
let deals: Deal[];
/** The broker queries asked, as `<query> <account>`. */
let asked: string[];

const STATS: AccountStats = { balance: 9645.06, equity: 9645.06, time: "2026-12-10T08:00:00.000Z" };
const POSITION: Position = {
  id: "1",
  symbol: "US30",
  side: "buy",
  volume: 1,
  entry: 1,
  pnl: 0,
  openedAt: "2026-12-10T08:00:00.000Z",
};

const inject = (method: "GET" | "POST" | "DELETE", url: string, cookie = admin) =>
  t.app.inject({ method, url: `/api/v1${url}`, headers: { cookie } });
const bot = (status: RuntimeInstance["status"]): RuntimeInstance => ({
  ref: "bot-a",
  labels: buildLabels("wickwatch", { instance: "bot-a", account: number }),
  status,
  restartCount: 0,
});
const overviewAccount = async () => {
  const res = await inject("GET", "/overview");
  return res
    .json<{ accounts: { number: string; state: string; pausedSince?: string; balance?: number; dayPnl?: number }[] }>()
    .accounts.find((a) => a.number === number);
};
const pausedSince = async () =>
  (await t.db.selectFrom("accounts").select("paused_since").where("number", "=", number).executeTakeFirstOrThrow())
    .paused_since;

beforeEach(async () => {
  t = await startApp();
  admin = await loginAs(t, "admin");
  number = (await t.db.selectFrom("accounts").select("number").executeTakeFirstOrThrow()).number;
  instances = [];
  positions = [];
  deals = [];
  asked = [];
  const { broker, runtime } = t.adapters;
  vi.spyOn(runtime, "list").mockImplementation(async () => instances);
  vi.spyOn(broker, "stats").mockImplementation(async (_c, account) => {
    asked.push(`stats ${account}`);
    return STATS;
  });
  vi.spyOn(broker, "positions").mockImplementation(async (_c, account) => {
    asked.push(`positions ${account}`);
    return positions;
  });
  vi.spyOn(broker, "pendingOrders").mockResolvedValue([]);
  vi.spyOn(broker, "deals").mockImplementation(async () => deals);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.app.close();
});

describe("account pause", () => {
  it("stops asking the broker about the account and shows its figures from when it was paused", async () => {
    const res = await inject("POST", `/accounts/${number}/pause`);
    expect(res.statusCode).toBe(200);
    const { since } = res.json<{ since: string }>();
    expect(await pausedSince()).toBe(since);

    asked = [];
    const account = await overviewAccount();
    expect(account).toMatchObject({ state: "paused", balance: STATS.balance, pausedSince: since });
    expect(asked.filter((query) => query.endsWith(` ${number}`))).toEqual([]);

    const audit = await t.db.selectFrom("audit_log").select(["action", "target"]).execute();
    expect(audit).toContainEqual({ action: "account.pause", target: number });
  });

  it("keeps the day's result of the trades closed before the pause", async () => {
    const time = new Date(Date.now() - 1000).toISOString();
    deals = [{ id: "d1", positionId: "p1", symbol: "US30", side: "sell", volume: 1, price: 1, pnl: -49.96, time }];
    await inject("POST", `/accounts/${number}/pause`);
    deals = [];
    expect((await overviewAccount())?.dayPnl).toBeCloseTo(-49.96);
  });

  it("asks the broker again once resumed", async () => {
    await inject("POST", `/accounts/${number}/pause`);
    const res = await inject("DELETE", `/accounts/${number}/pause`);
    expect(res.statusCode).toBe(204);
    expect(await pausedSince()).toBeNull();

    asked = [];
    const account = await overviewAccount();
    expect(account?.pausedSince).toBeUndefined();
    expect(account?.state).not.toBe("paused");
    expect(asked).toContain(`stats ${number}`);
  });

  it("refuses an account with a running bot or an open position", async () => {
    instances = [bot("running")];
    const running = await inject("POST", `/accounts/${number}/pause`);
    expect(running.statusCode).toBe(409);
    expect(running.json()).toMatchObject({ error: "bot_running" });

    instances = [];
    positions = [POSITION];
    const open = await inject("POST", `/accounts/${number}/pause`);
    expect(open.statusCode).toBe(409);
    expect(open.json()).toMatchObject({ error: "positions_open" });
    expect(await pausedSince()).toBeNull();
  });

  it("ends by itself once a bot runs on the account", async () => {
    await inject("POST", `/accounts/${number}/pause`);
    instances = [bot("running")];
    await t.app.pause.refresh();
    expect(await pausedSince()).toBeNull();
    expect(t.app.pause.holds(number)).toBe(false);
    const audit = await t.db.selectFrom("audit_log").select(["action", "details"]).execute();
    expect(audit.find((a) => a.action === "account.resume")?.details).toContain('"automatic":true');
  });

  it("is for admins only", async () => {
    const viewer = await loginAs(t, "viewer");
    expect((await inject("POST", `/accounts/${number}/pause`, viewer)).statusCode).toBe(403);
    expect((await inject("DELETE", `/accounts/${number}/pause`, viewer)).statusCode).toBe(403);
  });
});

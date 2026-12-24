import { buildLabels, type Deal, type RuntimeInstance, type Statistics } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dbAccountDirectory } from "../src/accounts";
import { DealStore } from "../src/services/deal-store";
import { loginAs, startApp, type TestApp } from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;
let t: TestApp;
let cookie: string;
let store: DealStore;
let accountId: number;

const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
const deal = (days: number, extra: Partial<Deal> = {}): Deal => ({
  id: `d${days}`,
  positionId: `p${days}`,
  symbol: "GER40",
  side: "buy",
  volume: 1,
  price: 110,
  pnl: 10,
  label: "bot-a",
  time: daysAgo(days).toISOString(),
  ...extra,
});
const get = async (query = "") => {
  const res = await t.app.inject({ url: `/api/v1/statistics${query}`, headers: { cookie } });
  return { status: res.statusCode, body: res.json<Statistics>() };
};
const instance = (ref: string): RuntimeInstance => ({
  ref,
  labels: buildLabels("wickwatch", { instance: ref, account: "1111111", symbol: "GER40" }),
  status: "running",
  restartCount: 0,
});

beforeEach(async () => {
  t = await startApp();
  cookie = await loginAs(t, "viewer");
  store = new DealStore({ db: t.db, accounts: dbAccountDirectory(t.db, t.cipher, "demo"), log: {} as never });
  ({ id: accountId } = await t.db
    .selectFrom("accounts")
    .select("id")
    .where("number", "=", "1111111")
    .executeTakeFirstOrThrow());
  vi.spyOn(t.adapters.runtime, "list").mockResolvedValue([instance("bot-a"), instance("bot-b")]);
});
afterEach(async () => {
  await t.app.close();
});

describe("GET /statistics", () => {
  it("needs a login and knows its accounts", async () => {
    expect((await t.app.inject("/api/v1/statistics")).statusCode).toBe(401);
    expect((await get("?account=999")).status).toBe(404);
  });

  it("answers from the stored deals without asking the broker, for the range and account", async () => {
    const asked = vi.spyOn(t.adapters.broker, "deals");
    await store.record(accountId, daysAgo(200), new Date(), [deal(100), deal(5)], new Date());

    const all = await get();
    expect(all.body.total.trades).toBe(2);
    expect(all.body.range.from).toBeUndefined();
    // Nothing is known about how far the history goes back; the other accounts have no deals stored at all.
    expect(all.body.incomplete).toHaveLength(3);

    const recent = await get("?days=30&account=1111111");
    expect(recent.body.total.trades).toBe(1);
    expect(recent.body.incomplete).toEqual([]);
    expect((await get("?account=2222222")).body.total).toMatchObject({ trades: 0, money: [] });
    expect(asked).not.toHaveBeenCalled();
  });

  it("follows manual corrections and remembered owners, and links existing instances only", async () => {
    await store.record(
      accountId,
      daysAgo(30),
      new Date(),
      [deal(4), deal(3, { label: "bot-b" }), deal(2), deal(1)],
      new Date(),
    );
    const at = new Date().toISOString();
    await t.db
      .insertInto("attribution_overrides")
      .values({ account_id: accountId, position_id: "p2", instance: null, user_id: null, created_at: at })
      .execute();
    await t.db
      .insertInto("attribution_remembered")
      .values({ account_id: accountId, position_id: "p1", instance: "deleted-bot", created_at: at })
      .execute();
    const { body } = await get("?account=1111111");
    expect(body.groups.instance.map((g) => [g.name, g.ref])).toEqual([
      ["bot-a", "bot-a"],
      ["bot-b", "bot-b"],
      [undefined, undefined],
      ["deleted-bot", undefined],
    ]);
  });

  it("counts a trade for the algo its instance had when the trade opened", async () => {
    const { id } = await t.db
      .insertInto("instances")
      .values({
        name: "bot-a",
        account_id: accountId,
        created_by: null,
        created_at: daysAgo(50).toISOString(),
        schedule_window: null,
        paused_until: null,
        pause_reasons: null,
        image: null,
        stop_pending: null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const config = (version: number, algo_name: string, days: number) => ({
      instance_id: id,
      version,
      algo_id: null,
      algo_name,
      algo_version: "1",
      symbol: "GER40",
      period: "h1",
      parameters: "{}",
      attribution: "auto",
      order_label: null,
      comment: null,
      created_by: null,
      created_at: daysAgo(days).toISOString(),
    });
    await t.db
      .insertInto("instance_configs")
      .values([config(1, "First-v1.0", 50), config(2, "First-v1.1", 30), config(3, "Second", 10)])
      .execute();
    await store.record(
      accountId,
      daysAgo(90),
      new Date(),
      // Before the first configuration, in the first two, opened before and closed after the change, and after it.
      [deal(60), deal(40), deal(20), deal(9, { openedAt: daysAgo(11).toISOString() }), deal(5)],
      new Date(),
    );
    const { body } = await get("?account=1111111");
    expect(body.groups.bot.map((g) => [g.name, g.stats.trades])).toEqual([
      ["First", 4],
      ["Second", 1],
    ]);
  });
});

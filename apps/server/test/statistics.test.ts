import { algoKey, buildLabels, type Deal, type RuntimeInstance, type Statistics } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dbAccountDirectory } from "../src/accounts";
import { DealStore } from "../src/services/deal-store";
import { hideTrades, refileHidden } from "../src/services/hidden-trades";
import { noteAlgo } from "../src/services/instance-algos";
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

  it("hides deleted instances and bots from the figures, not later ones of that name, and shows them again", async () => {
    const admin = await loginAs(t, "admin");
    const send = (method: "POST" | "DELETE", path: string, payload?: object, as = admin) =>
      t.app.inject({
        method,
        url: `/api/v1/statistics/hidden${path}`,
        headers: { cookie: as },
        ...(payload ? { payload } : {}),
      });
    const ran = (instance: string, algo: string) =>
      noteAlgo(t.db, { accountId, instance, algo: { id: null, name: algo }, since: daysAgo(50) });
    await ran("bot-a", "Kept");
    await ran("probe", "Probe-v1.0");
    await ran("probe-2", "Probe-v1.1");
    const at = new Date().toISOString();
    await t.db
      .insertInto("attribution_remembered")
      .values(
        [
          ["p3", "probe"],
          ["p2", "probe-2"],
        ].map(([position_id = "", instance = ""]) => ({
          account_id: accountId,
          position_id,
          instance,
          created_at: at,
        })),
      )
      .execute();
    await store.record(accountId, daysAgo(30), new Date(), [deal(4), deal(3), deal(2)], new Date());

    const query = "?account=1111111";
    const { groups } = (await get(query)).body;
    const names = (list: Statistics["groups"]["bot"]) => list.map((g) => [g.name, g.gone]);
    expect(names(groups.bot)).toEqual([
      ["Kept", undefined],
      ["Probe", true],
    ]);
    expect(names(groups.instance)).toEqual([
      ["bot-a", undefined],
      ["probe", true],
      ["probe-2", true],
    ]);
    const [kept, probe] = groups.bot.map((g) => g.key);
    expect((await send("POST", "", { dimension: "bot", key: probe }, cookie)).statusCode).toBe(403);
    expect((await send("POST", "", { dimension: "bot", key: '["none"]' })).statusCode).toBe(404);
    const refused = await send("POST", "", { dimension: "bot", key: kept });
    expect([refused.statusCode, refused.json()]).toEqual([409, { error: "bot_in_use" }]);

    // One of its instances only, then the bot with all of them.
    expect((await send("POST", "", { dimension: "instance", key: groups.instance[1]?.key })).statusCode).toBe(204);
    expect((await get(query)).body.total.trades).toBe(2);
    expect((await send("POST", "", { dimension: "bot", key: probe })).statusCode).toBe(204);
    const { body } = await get(query);
    expect([body.total.trades, body.bots.length, body.instances.length]).toEqual([1, 1, 1]);
    expect(body.hidden).toMatchObject([
      { dimension: "bot", name: "Probe" },
      { dimension: "instance", name: "probe", account: "1111111" },
    ]);
    const read = async (path: string) => await t.app.inject({ url: `/api/v1/${path}`, headers: { cookie } });
    expect((await read(`statistics/trades.csv${query}`)).body).not.toContain("probe");
    // The journal still has them.
    expect((await read(`trades${query}`)).json<{ total: { trades: number } }>().total.trades).toBe(3);

    // A new instance of that name counts.
    await t.db
      .updateTable("hidden_trades")
      .set({ since: daysAgo(2.5).toISOString() })
      .execute();
    expect((await get(query)).body.total.trades).toBe(2);

    for (const { id } of body.hidden) expect((await send("DELETE", `/${String(id)}`)).statusCode).toBe(204);
    expect((await send("DELETE", "/999")).statusCode).toBe(404);
    expect((await get(query)).body).toMatchObject({ total: { trades: 3 }, hidden: [] });
    const actions = await t.db.selectFrom("audit_log").select(["action", "target"]).orderBy("id").execute();
    expect(actions.filter((a) => a.action.startsWith("statistics."))).toEqual([
      { action: "statistics.hide", target: "probe" },
      { action: "statistics.hide", target: "Probe" },
      { action: "statistics.show", target: "Probe" },
      { action: "statistics.show", target: "probe" },
    ]);
  });

  it("hides a bot of no known algo without the trades its instance made for another bot", async () => {
    const admin = await loginAs(t, "admin");
    const at = new Date().toISOString();
    for (const position_id of ["p4", "p2"])
      await t.db
        .insertInto("attribution_remembered")
        .values({ account_id: accountId, position_id, instance: "old", created_at: at })
        .execute();
    // Before day 3 nothing is known about what it ran; bot-a runs the same algo still.
    for (const instance of ["old", "bot-a"])
      await noteAlgo(t.db, { accountId, instance, algo: { id: null, name: "Sample" }, since: daysAgo(3) });
    await store.record(accountId, daysAgo(30), new Date(), [deal(4), deal(2), deal(1)], new Date());
    const bots = async () => (await get("?account=1111111")).body.groups.bot.map((g) => [g.name, g.stats.trades]);
    expect(await bots()).toEqual([
      ["old", 1],
      ["Sample", 2],
    ]);
    const { key } = (await get("?account=1111111")).body.groups.bot[0]!;
    const payload = { dimension: "bot", key };
    const res = await t.app.inject({
      method: "POST",
      url: "/api/v1/statistics/hidden",
      headers: { cookie: admin },
      payload,
    });
    expect(res.statusCode).toBe(204);
    expect(await bots()).toEqual([["Sample", 2]]);
  });

  it("keeps a hidden bot hidden under a new algo name, and shows all where it joins one that is shown", async () => {
    const ran = (instance: string, id: number, name: string) =>
      t.db
        .insertInto("instance_algos")
        .values({ account_id: accountId, instance, algo_id: id, algo_name: name, since: daysAgo(50).toISOString() })
        .execute();
    const algo = async (name: string) =>
      (
        await t.db
          .insertInto("algos")
          .values({
            name,
            version: "1",
            file_path: `${name}/1/x`,
            sha256: name,
            size: 1,
            full_access: 0,
            metadata: "{}",
            uploaded_at: daysAgo(50).toISOString(),
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const [a, b] = [await algo("First"), await algo("Second")];
    await ran("one", a, "First");
    await ran("two", b, "Second");
    const hidden = async () =>
      (await t.db.selectFrom("hidden_trades").select(["key", "name"]).execute()).map((h) => [h.key, h.name]);
    const refile = async (algoId: number, from: string, to: string) => {
      await refileHidden(t.db, { algoId, from, to });
      await t.db.updateTable("instance_algos").set({ algo_name: to }).where("algo_id", "=", algoId).execute();
    };
    await hideTrades(t.db, { dimension: "bot", key: algoKey("First"), name: "First", accountId: null });
    await refile(a, "First", "Third-v1.0");
    expect(await hidden()).toEqual([[algoKey("Third"), "Third"]]);
    // A shown bot filed under the hidden one's name must not lose its trades.
    await refile(b, "Second", "Third");
    expect(await hidden()).toEqual([]);
    // And a hidden one that joins a shown one is part of that.
    await refile(b, "Third", "Second");
    await hideTrades(t.db, { dimension: "bot", key: algoKey("Second"), name: "Second", accountId: null });
    await refile(b, "Second", "Third");
    expect(await hidden()).toEqual([]);
  });

  it("counts a trade for the algo its instance ran when it opened, also for a name used again", async () => {
    const ran = (algo: string, days: number) =>
      noteAlgo(t.db, { accountId, instance: "bot-a", algo: { id: null, name: algo }, since: daysAgo(days) });
    await ran("First-v1.0", 50);
    await ran("First-v1.0", 40);
    await ran("First-v1.1", 30);
    await ran("Second", 10);
    // Deleted: a bot set up elsewhere under its name counts by the instance.
    await noteAlgo(t.db, { accountId, instance: "bot-a", algo: null, since: daysAgo(4) });
    expect(await t.db.selectFrom("instance_algos").select("id").execute()).toHaveLength(4);
    await store.record(
      accountId,
      daysAgo(90),
      new Date(),
      // Before the first one, under the first two, opened before and closed after the change, and after it.
      [deal(60), deal(40), deal(20), deal(9, { openedAt: daysAgo(11).toISOString() }), deal(5), deal(3)],
      new Date(),
    );
    const { body } = await get("?account=1111111");
    expect(body.groups.bot.map((g) => [g.name, g.stats.trades])).toEqual([
      ["bot-a", 2],
      ["First", 3],
      ["Second", 1],
    ]);
  });

  it("names accounts whose newest trades are missing, but not one paused since then", async () => {
    const stale = daysAgo(10);
    await store.record(accountId, daysAgo(200), stale, [deal(100)], new Date());
    await store.markWalked(accountId);
    const incomplete = async () => (await get("?account=1111111")).body.incomplete;
    expect(await incomplete()).toEqual([
      {
        number: "1111111",
        displayName: expect.any(String) as string,
        older: false,
        paused: false,
        until: stale.toISOString(),
      },
    ]);
    const holds = vi.spyOn(t.app.pause, "holds").mockReturnValue(true);
    expect(await incomplete()).toMatchObject([{ paused: true, until: stale.toISOString() }]);
    holds.mockRestore();
    const stats = { balance: 1, equity: 1, time: stale.toISOString() };
    await t.db
      .updateTable("accounts")
      .set({ paused_since: stale.toISOString(), paused_stats: JSON.stringify({ stats, deals: [] }) })
      .where("id", "=", accountId)
      .execute();
    expect(await incomplete()).toEqual([]);
  });

  it("counts for one bot and in a time zone, and refuses an unknown zone", async () => {
    await store.record(accountId, daysAgo(30), new Date(), [deal(3), deal(2, { label: "bot-b" })], new Date());
    const { body } = await get("?account=1111111&timeZone=europe/BERLIN");
    expect(body.timeZone).toBe("Europe/Berlin");
    expect(body.bots.map((b) => b.name)).toEqual(["bot-a", "bot-b"]);
    const one = await get(`?timeZone=UTC&bot=${encodeURIComponent(body.bots[1]!.key)}`);
    expect(one.body.total.trades).toBe(1);
    expect(one.body.bots).toHaveLength(2);
    expect((await get("?timeZone=Mars/Base")).status).toBe(400);
  });

  it("filters by several values, for the figures and the export alike", async () => {
    const deals = [
      deal(4, { symbol: "NAS100" }),
      deal(3, { symbol: "USTEC", side: "sell" }),
      deal(2),
      deal(1, { symbol: "NAS100", openedAt: "2026-10-05T10:00:00.000Z" }),
    ];
    await store.record(accountId, daysAgo(30), new Date(), deals, new Date());
    const count = async (query: string) => {
      const { body } = await get(`?${query}`);
      const csv = await t.app.inject({ url: `/api/v1/statistics/trades.csv?${query}`, headers: { cookie } });
      expect(csv.body.trimEnd().split("\r\n")).toHaveLength(body.total.trades + 1);
      return body.total.trades;
    };
    expect(await count("symbol=NAS100")).toBe(2);
    expect(await count("symbol=NAS100&symbol=USTEC")).toBe(3);
    expect(await count("symbol=NAS100&symbol=USTEC&side=sell")).toBe(1);
    expect(await count("weekday=1&hour=10")).toBe(1);
    expect(await count("weekday=unknown&account=1111111&account=2222222")).toBe(3);
    expect((await get("?account=1111111&account=999")).status).toBe(404);
    const months = (await get()).body.groups.month;
    expect(months.reduce((sum, m) => sum + m.stats.trades, 0)).toBe(4);
    expect(await count(`month=${months[0]!.key}`)).toBe(months[0]!.stats.trades);
    for (const wrong of ["month=2026-13", "month=2026", "weekday=7", "hour=24", "side=long"])
      expect((await get(`?${wrong}`)).status).toBe(400);
  });

  it("exports the trades as CSV, to users only", async () => {
    const url = "/api/v1/statistics/trades.csv";
    expect((await t.app.inject(url)).statusCode).toBe(401);
    await store.record(accountId, daysAgo(30), new Date(), [deal(3), deal(2, { label: "bot-b" })], new Date());
    const csv = (query: string) => t.app.inject({ url: `${url}?${query}`, headers: { cookie } });
    const res = await csv("account=1111111&days=30&decimal=comma");
    expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="wickwatch-trades-\d{8}-\d{4}\.csv"$/);
    // Older trades are not loaded yet.
    expect((await csv("account=1111111")).headers["content-disposition"]).toContain("-incomplete.csv");
    const lines = res.body.trimEnd().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(";bot-a;");
    const { key } = (await get("?account=1111111")).body.bots[1]!;
    expect((await csv(`bot=${encodeURIComponent(key)}`)).body.trimEnd().split("\r\n")).toHaveLength(2);
    expect((await csv("account=999")).statusCode).toBe(404);
    expect((await csv("timeZone=Mars/Base")).statusCode).toBe(400);
  });
});

import { buildLabels, type Deal, type JournalCalendar, type Trades } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dbAccountDirectory } from "../src/accounts";
import { DealStore } from "../src/services/deal-store";
import { saveEntry } from "../src/services/journal";
import { loginAs, startApp, type TestApp } from "./helpers";

let t: TestApp;
let cookie: string;
let store: DealStore;
let accountId: number;

const deal = (id: string, time: string, extra: Partial<Deal> = {}): Deal => ({
  id,
  positionId: `p-${id}`,
  symbol: "GER40",
  side: "buy",
  volume: 1,
  price: 110,
  pnl: 10,
  label: "bot-a",
  time,
  ...extra,
});
const record = (...deals: Deal[]) => store.record(accountId, new Date("2026-01-01"), new Date(), deals, new Date());
const get = async (query = "") => {
  const res = await t.app.inject({ url: `/api/v1/trades${query}`, headers: { cookie } });
  return { status: res.statusCode, body: res.json<Trades>() };
};
const ids = async (query = "") => (await get(query)).body.trades.map((trade) => trade.id);
const note = (positionId: string, text: string, tags: string[] = []) =>
  saveEntry(t.db, { accountId, positionId, userId: undefined }, { note: text, tags, revision: 0 });

beforeEach(async () => {
  t = await startApp();
  cookie = await loginAs(t, "viewer");
  await t.db.deleteFrom("deals").execute();
  store = new DealStore({ db: t.db, accounts: dbAccountDirectory(t.db, t.cipher, "demo"), log: {} as never });
  ({ id: accountId } = await t.db
    .selectFrom("accounts")
    .select("id")
    .where("number", "=", "1111111")
    .executeTakeFirstOrThrow());
  const labels = buildLabels("wickwatch", { instance: "bot-a", account: "1111111", symbol: "GER40", period: "m5" });
  vi.spyOn(t.adapters.runtime, "list").mockResolvedValue([
    { ref: "ww-bot-a", labels, status: "running", restartCount: 0 },
  ]);
});
afterEach(async () => {
  await t.app.close();
});

describe("GET /trades", () => {
  it("needs a login, knows its accounts and refuses a made-up page", async () => {
    expect((await t.app.inject("/api/v1/trades")).statusCode).toBe(401);
    expect((await get("?account=999")).status).toBe(404);
    expect((await get("?before=2")).status).toBe(400);
    expect((await get("?limit=201")).status).toBe(400);
    expect((await get("?timeZone=Mars/Base")).body).toEqual({ error: "invalid_timezone" });
  });

  it("lists the trades the statistics count, newest first, with result, instance and journal", async () => {
    await record(
      deal("1", "2026-12-01T10:00:00.000Z", { commission: -1, entryPrice: 100, initialStopLoss: 95 }),
      // An opening: no trade, but its commission counts in the net.
      deal("2", "2026-12-02T10:00:00.000Z", { pnl: 0, commission: -2 }),
      deal("3", "2026-12-03T10:00:00.000Z", { label: "by hand", pnl: -4 }),
    );
    await note("p-1", "Too early", ["News"]);
    const { body } = await get();
    expect(body.trades.map((trade) => trade.id)).toEqual(["3", "1"]);
    expect(body.trades[1]).toMatchObject({
      account: "1111111",
      instance: "bot-a",
      ref: "ww-bot-a",
      period: "m5",
      net: 9,
      risk: 5,
      r: 1.8,
      tags: ["News"],
      note: "Too early",
    });
    expect(body.trades[0]).toMatchObject({ net: -4, tags: [] });
    expect(body.trades[0]).not.toHaveProperty("note");
    expect(body.next).toBeUndefined();
    const statistics = await t.app.inject({ url: "/api/v1/statistics", headers: { cookie } });
    expect(body.total).toEqual(statistics.json<{ total: object }>().total);
    expect(body.total.money[0]?.net).toBe(3);
  });

  it("pages without losing or repeating a trade, also when one closes meanwhile", async () => {
    const at = "2026-12-05T10:00:00.000Z";
    await record(
      deal("a", "2026-12-04T10:00:00.000Z"),
      deal("b", at),
      // Two fills with the same id and time share their place, so they stay together.
      deal("c", at, { price: 111 }),
      deal("c", at, { price: 112 }),
      deal("d~1", at),
    );
    const first = await get("?limit=2");
    expect(first.body.trades.map((trade) => trade.id)).toEqual(["d~1", "c", "c"]);
    await record(deal("new", "2026-12-06T10:00:00.000Z"));
    const second = await get(`?limit=1&before=${encodeURIComponent(first.body.next ?? "")}`);
    expect(second.body.trades.map((trade) => trade.id)).toEqual(["b"]);
    expect(second.body.total.trades).toBe(6);
    const last = await get(`?before=${encodeURIComponent(second.body.next ?? "")}`);
    expect(last.body.trades.map((trade) => trade.id)).toEqual(["a"]);
    expect(last.body.next).toBeUndefined();
  });

  it("filters by tag in any spelling, by note and like the statistics; the choices stay", async () => {
    await record(
      deal("1", "2026-12-01T10:00:00.000Z"),
      deal("2", "2026-12-02T10:00:00.000Z", { symbol: "US30" }),
      deal("3", "2026-12-03T10:00:00.000Z"),
    );
    await note("p-1", "Text", ["News"]);
    await note("p-2", "", ["Late"]);
    expect(await ids("?tag=NEWS")).toEqual(["1"]);
    expect(await ids("?tag=news&tag=late")).toEqual(["2", "1"]);
    expect(await ids("?withNote=true")).toEqual(["1"]);
    expect(await ids("?withNote=false")).toEqual(["3", "2"]);
    const { body } = await get("?symbol=GER40&withNote=false");
    expect([body.trades.map((trade) => trade.id), body.total.trades]).toEqual([["3"], 1]);
    expect(body.symbols.map((s) => s.key)).toEqual(["GER40", "US30"]);
  });

  it("keeps an entry on the account it was written on", async () => {
    const { id: other } = await t.db
      .selectFrom("accounts")
      .select("id")
      .where("number", "=", "2222222")
      .executeTakeFirstOrThrow();
    const same = deal("1", "2026-12-01T10:00:00.000Z");
    await record(same);
    await store.record(other, new Date("2026-01-01"), new Date(), [same], new Date());
    await note("p-1", "Only here");
    const { body } = await get();
    expect(body.trades.map((trade) => [trade.account, trade.note])).toEqual([
      ["2222222", undefined],
      ["1111111", "Only here"],
    ]);
  });

  it("lists the trades of one day in the time zone, and those without a tag", async () => {
    await record(deal("1", "2026-12-01T22:30:00.000Z"), deal("2", "2026-12-01T23:30:00.000Z"));
    await note("p-1", "", ["News"]);
    expect(await ids("?day=2026-12-01")).toEqual(["2", "1"]);
    expect(await ids("?day=2026-12-01&timeZone=Europe/Berlin")).toEqual(["1"]);
    expect(await ids(`?tag=${encodeURIComponent(",")}`)).toEqual(["2"]);
    for (const day of ["2026-12-32", "2026-02-31", "2026-02-29"])
      expect((await get(`?day=${day}`)).status, day).toBe(400);
    expect((await get("?day=2028-02-29")).status).toBe(200);
    expect((await get()).body.tags).toEqual([{ key: "News", name: "News" }, { key: "," }]);
  });
});

describe("GET /journal/calendar", () => {
  const calendar = async (query: string) => {
    const res = await t.app.inject({ url: `/api/v1/journal/calendar${query}`, headers: { cookie } });
    return { status: res.statusCode, body: res.json<JournalCalendar>() };
  };

  it("adds up the days of a month in the time zone, with the filters of the list", async () => {
    await record(
      deal("0", "2026-11-30T23:30:00.000Z"),
      deal("1", "2026-12-01T10:00:00.000Z", { commission: -1 }),
      deal("2", "2026-12-01T11:00:00.000Z", { pnl: 0, commission: -2 }),
      deal("3", "2026-12-24T11:00:00.000Z", { symbol: "US30", pnl: -5 }),
      deal("4", "2026-12-31T23:30:00.000Z"),
    );
    await note("p-1", "Text", ["News"]);
    const days = async (query: string) =>
      (await calendar(query)).body.days.map((d) => [d.day, d.trades, d.notes, d.money[0]?.net]);
    expect(await days("?month=2026-12")).toEqual([
      ["2026-12-01", 1, 1, 7],
      ["2026-12-24", 1, 0, -5],
      ["2026-12-31", 1, 0, 10],
    ]);
    expect(await days("?month=2026-12&timeZone=Europe/Berlin")).toEqual([
      ["2026-12-01", 2, 1, 17],
      ["2026-12-24", 1, 0, -5],
    ]);
    expect(await days("?month=2026-12&withNote=true")).toEqual([["2026-12-01", 1, 1, 9]]);
    expect(await days("?month=2026-12&symbol=US30")).toEqual([["2026-12-24", 1, 0, -5]]);
  });

  it("keeps the day on which the clocks go forward at midnight", async () => {
    await record(deal("1", "2026-04-23T10:00:00.000Z"), deal("2", "2026-04-24T10:00:00.000Z"));
    const { days } = (await calendar("?month=2026-04&timeZone=Africa/Cairo")).body;
    expect(days.map((d) => [d.day, d.trades])).toEqual([
      ["2026-04-23", 1],
      ["2026-04-24", 1],
    ]);
    expect(await ids("?day=2026-04-24&timeZone=Africa/Cairo")).toEqual(["2"]);
  });

  it("has days with only costs, and names the accounts that miss trades as the list does", async () => {
    await record(deal("1", "2026-12-23T10:00:00.000Z", { pnl: 0, commission: -2 }));
    const { days, incomplete } = (await calendar("?month=2026-12")).body;
    expect(days).toMatchObject([{ day: "2026-12-23", trades: 0, notes: 0, money: [{ net: -2 }] }]);
    expect(incomplete).toEqual((await get("?month=2026-12")).body.incomplete);
    expect(incomplete.length).toBeGreaterThan(0);
  });

  it("needs a login, a month and known accounts", async () => {
    expect((await t.app.inject("/api/v1/journal/calendar?month=2026-12")).statusCode).toBe(401);
    expect((await calendar("")).status).toBe(400);
    expect((await calendar("?month=2026-13")).status).toBe(400);
    expect((await calendar("?month=2026-12&account=999")).status).toBe(404);
  });
});

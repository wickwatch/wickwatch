import type { AuditPage, Exposure, Markets } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loginAs, startApp, type TestApp } from "./helpers";

let t: TestApp;
let admin: string;

beforeEach(async () => {
  t = await startApp();
  admin = await loginAs(t, "admin");
});
afterEach(async () => {
  await t.app.close();
});

const get = async <T>(url: string) =>
  (await t.app.inject({ url: `/api/v1/${url}`, headers: { cookie: admin } })).json<T>();
const put = (payload: object, cookie = admin) =>
  t.app.inject({ method: "PUT", url: "/api/v1/markets", headers: { cookie }, payload });

describe("markets", () => {
  it("offers the traded symbols, and joins those of a market in the exposure", async () => {
    const { id } = await t.db.selectFrom("accounts").select("id").limit(1).executeTakeFirstOrThrow();
    await t.db
      .insertInto("deals")
      .values({
        account_id: id,
        deal_id: "m1",
        fill: 0,
        position_id: "m1",
        symbol: "TRADED",
        side: "buy",
        volume: 1,
        price: 1,
        pnl: 1,
        time: "2026-10-05T10:00:00.000Z",
      })
      .execute();
    const before = await get<Markets>("markets");
    expect(before.assigned).toEqual([]);
    expect(before.symbols).toContain("TRADED");

    const open = [...new Set((await get<Exposure>("exposure")).positions.map((p) => p.symbol))].sort();
    expect(open.length).toBeGreaterThan(1);
    const saved = await put(open.map((symbol, i) => ({ symbol, market: i ? " all  of it" : "All of it" })));
    expect(saved.statusCode).toBe(200);
    expect(saved.json<Markets>().assigned).toEqual(open.map((symbol) => ({ symbol, market: "All of it" })));
    const { markets } = await get<Exposure>("exposure");
    expect(markets.map((m) => [m.name, m.symbols])).toEqual([["All of it", open]]);

    // The whole list: what is left out has no market any more.
    expect((await put([])).json<Markets>().assigned).toEqual([]);
    expect((await get<Exposure>("exposure")).markets).toHaveLength(open.length);
  });

  it("refuses a symbol in two markets and names without text, and keeps what was saved", async () => {
    await put([{ symbol: "US30", market: "Dow" }]);
    for (const wrong of [
      [
        { symbol: "US30", market: "A" },
        { symbol: "US30", market: "B" },
      ],
      [{ symbol: "US30", market: "  " }],
      [{ symbol: "", market: "A" }],
      [{ symbol: "US30", market: "x".repeat(61) }],
    ])
      expect((await put(wrong)).statusCode).toBe(400);
    expect((await get<Markets>("markets")).assigned).toEqual([{ symbol: "US30", market: "Dow" }]);
  });

  it("is for admins to write and all users to read, and in the audit log", async () => {
    const viewer = await loginAs(t, "viewer");
    expect((await put([], viewer)).statusCode).toBe(403);
    expect((await t.app.inject({ url: "/api/v1/markets", headers: { cookie: viewer } })).statusCode).toBe(200);
    expect((await t.app.inject("/api/v1/markets")).statusCode).toBe(401);
    await put([{ symbol: "US30", market: "Dow" }]);
    expect((await get<AuditPage>("audit?action=market.update")).entries).toMatchObject([
      { user: "admin-user", details: { markets: 1, symbols: 1 } },
    ]);
  });
});

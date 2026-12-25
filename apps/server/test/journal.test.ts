import type { AuditPage, JournalEntry } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loginAs, startApp, type TestApp } from "./helpers";

let t: TestApp;
let admin: string;
let accountId: number;

beforeEach(async () => {
  t = await startApp();
  admin = await loginAs(t, "admin");
  ({ id: accountId } = await t.db
    .selectFrom("accounts")
    .select("id")
    .where("number", "=", "1111111")
    .executeTakeFirstOrThrow());
  const position = { account_id: accountId, volume: 1, entry: 100, sl: null, tp: null, at: "2026-12-01T00:00:00.000Z" };
  await t.db
    .insertInto("position_history")
    .values([
      { ...position, position_id: "open-1" },
      { ...position, position_id: "open-2" },
    ])
    .execute();
});
afterEach(async () => {
  await t.app.close();
});

const url = (position = "open-1", account = "1111111") => `/api/v1/accounts/${account}/positions/${position}/journal`;
const get = async (position?: string) =>
  (await t.app.inject({ url: url(position), headers: { cookie: admin } })).json<JournalEntry>();
const put = (body: object, { position, account, cookie = admin }: Record<string, string> = {}) =>
  t.app.inject({
    method: "PUT",
    url: url(position, account),
    headers: { cookie },
    payload: { note: "", tags: [], revision: 0, ...body },
  });
const tags = async () =>
  (await t.app.inject({ url: "/api/v1/journal/tags", headers: { cookie: admin } })).json<string[]>();

describe("trade journal", () => {
  it("keeps a note and tags per position, and says who changed them when", async () => {
    expect(await get()).toEqual({ note: "", tags: [], revision: 0 });
    const saved = await put({ note: "Entry too late\n", tags: ["News", " late  entry ", "news"] });
    expect(saved.statusCode).toBe(200);
    const entry = await get();
    expect(entry).toEqual(saved.json());
    expect(entry).toMatchObject({
      note: "Entry too late",
      tags: ["late entry", "News"],
      revision: 1,
      updatedBy: "admin-user",
    });
    expect(await get("open-2")).toMatchObject({ revision: 0 });
  });

  it("refuses a change based on an older entry, also when both were the first", async () => {
    expect((await put({ note: "first" })).statusCode).toBe(200);
    const stale = await put({ note: "also first" });
    expect([stale.statusCode, stale.json()]).toEqual([409, { error: "journal_changed" }]);
    expect((await put({ note: "", revision: 1 })).statusCode).toBe(200);
    // Emptied is not gone: a change from before still does not get through.
    expect((await put({ note: "late", revision: 1 })).statusCode).toBe(409);
    expect((await put({ note: "again" })).statusCode).toBe(409);
    expect(await get()).toMatchObject({ note: "", revision: 2 });
  });

  it("knows a tag in every spelling and forgets one no trade has", async () => {
    await put({ tags: ["Eröffnung"] });
    await put({ tags: ["ERÖFFNUNG", "Zone"] }, { position: "open-2" });
    expect((await get("open-2")).tags).toEqual(["Eröffnung", "Zone"]);
    await put({ tags: [], revision: 1 }, { position: "open-2" });
    expect(await tags()).toEqual(["Eröffnung"]);
  });

  it("is for admins to write and all users to read, on known positions only", async () => {
    const viewer = await loginAs(t, "viewer");
    expect((await put({ note: "x" }, { cookie: viewer })).statusCode).toBe(403);
    expect((await t.app.inject({ url: url(), headers: { cookie: viewer } })).statusCode).toBe(200);
    expect((await t.app.inject(url())).statusCode).toBe(401);
    expect((await put({ note: "x" }, { position: "unknown" })).statusCode).toBe(404);
    expect((await put({ note: "x" }, { account: "999" })).statusCode).toBe(404);
    for (const wrong of [
      { note: "x".repeat(5001) },
      { tags: [" , "] },
      { tags: ["x".repeat(41)] },
      { tags: Array.from({ length: 21 }, (_, i) => `t${String(i)}`) },
    ])
      expect((await put(wrong)).statusCode).toBe(400);
  });

  it("is in the audit log without its text", async () => {
    await put({ note: "private thought", tags: ["secret tag"] });
    const res = await t.app.inject({ url: "/api/v1/audit?action=journal.update", headers: { cookie: admin } });
    expect(res.json<AuditPage>().entries).toMatchObject([
      { target: "1111111/open-1", user: "admin-user", details: { note: true, tags: 1 } },
    ]);
    expect(res.body).not.toMatch(/private|secret/);
  });

  it("goes with its account", async () => {
    await put({ note: "x", tags: ["a"] });
    const removed = await t.app.inject({
      method: "DELETE",
      url: `/api/v1/accounts/${String(accountId)}`,
      headers: { cookie: admin },
    });
    expect(removed.statusCode).toBe(204);
    expect(await t.db.selectFrom("journal_entries").selectAll().execute()).toEqual([]);
    expect(await t.db.selectFrom("journal_entry_tags").selectAll().execute()).toEqual([]);
    // Not only out of the suggestions.
    expect(await t.db.selectFrom("journal_tags").selectAll().execute()).toEqual([]);
  });
});

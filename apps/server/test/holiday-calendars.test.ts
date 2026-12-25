import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HolidayCalendar, HolidayDay, RuntimeAdapter } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { endingCalendars, listCalendars, syncHolidayCalendars } from "../src/services/holiday-calendars";
import { NewsCalendar } from "../src/services/news-calendar";
import { Scheduler } from "../src/services/scheduler";
import { loginAs, startApp, type TestApp } from "./helpers";

let t: TestApp;
let admin: string;
let dir: string;
beforeEach(async () => {
  t = await startApp();
  admin = await loginAs(t, "admin");
  dir = await mkdtemp(join(tmpdir(), "ww-holidays-"));
});
afterEach(async () => {
  await t.app.close();
  await rm(dir, { recursive: true });
});

const inject = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, cookie = admin) =>
  t.app.inject({ method, url: `/api/v1${url}`, headers: { cookie }, ...(payload ? { payload } : {}) });
const day = (d: string, name = d): HolidayDay => ({ day: d, name: { en: name, de: name } });
const file = (days: HolidayDay[]) =>
  writeFile(
    join(dir, "test.json"),
    JSON.stringify({ id: "test", name: "Test exchange", source: "https://example.com", asOf: "2026-12-25", days }),
  );
const sync = () => syncHolidayCalendars(t.db, dir, t.app.log);
const rules = (id: number) => ({
  timezone: "Europe/Berlin",
  holidays: [],
  calendars: [{ id, earlyCloses: true }],
});

describe("calendars that come with wickwatch", () => {
  it("are all valid, with weekdays only, and are taken over once", async () => {
    const { holidayCalendarsDir } = loadConfig({}, join(__dirname, "../../.."));
    await syncHolidayCalendars(t.db, holidayCalendarsDir, t.app.log);
    await syncHolidayCalendars(t.db, holidayCalendarsDir, t.app.log);
    const calendars = await listCalendars(t.db);
    expect(calendars.map((c) => c.name)).toEqual([
      "Euronext (Paris, Amsterdam)",
      "Hong Kong (HKEX)",
      "London Stock Exchange",
      "NYSE / Nasdaq",
      "Tokyo (JPX)",
      "US CFDs (gold, indices)",
      "Xetra / Frankfurt",
    ]);
    for (const { name, days, builtIn } of calendars) {
      expect(builtIn).toBe(true);
      const weekend = days.filter((d) => [0, 6].includes(new Date(`${d.day}T00:00:00Z`).getUTCDay()));
      expect(weekend, name).toEqual([]);
      expect(
        days.find((d) => d.day === "2027-01-01" && !d.early),
        name,
      ).toBeDefined();
    }
  });

  it("get new days from their file and keep the user's changes; a broken file changes nothing", async () => {
    await file([day("2026-05-01"), day("2026-12-25")]);
    await sync();
    const [created] = await listCalendars(t.db);
    const id = created?.id ?? 0;
    // 1 May removed, a day of the broker's added.
    const days = [day("2026-12-25"), day("2026-12-28", "Mine")];
    expect((await inject("PUT", `/holiday-calendars/${String(id)}`, { name: "Renamed", days })).statusCode).toBe(200);
    await file([day("2026-05-01"), day("2026-12-25"), day("2027-01-01")]);
    await sync();
    const after = [{ id, name: "Renamed", days: [...days, day("2027-01-01")] }];
    expect(await listCalendars(t.db)).toMatchObject(after);
    await file([day("2026-02-30")]);
    await sync();
    await writeFile(join(dir, "test.json"), "{");
    await sync();
    expect(await listCalendars(t.db)).toMatchObject(after);
  });
});

describe("holiday calendars API", () => {
  it("creates, changes and deletes own calendars, audited; days come back in order", async () => {
    const created = await inject("POST", "/holiday-calendars", {
      name: " Broker ",
      days: [day("2027-01-01"), day("2026-12-25")],
    });
    expect(created.statusCode).toBe(201);
    const calendar = created.json<HolidayCalendar>();
    expect(calendar).toMatchObject({ name: "Broker", builtIn: false, schedules: [] });
    expect(calendar.days.map((d) => d.day)).toEqual(["2026-12-25", "2027-01-01"]);
    const url = `/holiday-calendars/${String(calendar.id)}`;
    await inject("PUT", url, { name: "Broker", days: [day("2026-12-24"), day("2026-12-25", "Christmas")] });
    expect((await inject("DELETE", url)).statusCode).toBe(204);
    const entries = await t.db
      .selectFrom("audit_log")
      .select(["action", "details", "user_id"])
      .where("action", "like", "holiday_calendar.%")
      .execute();
    expect(entries.map((e) => e.action)).toEqual([
      "holiday_calendar.create",
      "holiday_calendar.update",
      "holiday_calendar.delete",
    ]);
    expect(JSON.parse(entries[1]?.details ?? "")).toEqual({
      changed: ["2026-12-24", "2026-12-25"],
      removed: ["2027-01-01"],
    });
    expect(entries.every((e) => e.user_id !== null)).toBe(true);
  });

  it("refuses bad days, taken names, viewers, and deleting an included calendar or one in use", async () => {
    const twice = { name: "A", days: [day("2026-12-25"), day("2026-12-25")] };
    expect((await inject("POST", "/holiday-calendars", twice)).json()).toEqual({ error: "holiday_days_invalid" });
    const { id } = (await inject("POST", "/holiday-calendars", { name: "A", days: [] })).json<{ id: number }>();
    expect((await inject("POST", "/holiday-calendars", { name: "A", days: [] })).statusCode).toBe(409);
    const viewer = await loginAs(t, "viewer");
    expect((await inject("POST", "/holiday-calendars", { name: "B", days: [] }, viewer)).statusCode).toBe(403);
    expect((await inject("GET", "/holiday-calendars", undefined, viewer)).statusCode).toBe(200);

    expect((await inject("POST", "/schedules", { name: "S", rules: rules(id) })).statusCode).toBe(201);
    expect((await inject("DELETE", `/holiday-calendars/${String(id)}`)).json()).toEqual({
      error: "holiday_calendar_in_use",
    });
    await file([]);
    await sync();
    const included = (await listCalendars(t.db)).find((c) => c.builtIn);
    expect((await inject("DELETE", `/holiday-calendars/${String(included?.id)}`)).json()).toEqual({
      error: "holiday_calendar_built_in",
    });
    expect((await inject("POST", "/schedules", { name: "T", rules: rules(999) })).json()).toEqual({
      error: "holiday_calendar_not_found",
    });
  });
});

describe("schedules with a holiday calendar", () => {
  it("stop the bot on its day, and start it again afterwards", async () => {
    const { id } = (
      await inject("POST", "/holiday-calendars", { name: "A", days: [day("2026-12-24", "Christmas Eve")] })
    ).json<{ id: number }>();
    const account = await t.db.selectFrom("accounts").select("id").executeTakeFirstOrThrow();
    await t.db
      .insertInto("instances")
      .values({ name: "bot-a", account_id: account.id, created_by: null, created_at: "2026-09-30T00:00:00.000Z" })
      .execute();
    await inject("POST", "/schedules", { name: "S", rules: rules(id), instances: ["bot-a"] });
    const calls: string[] = [];
    let status = "running";
    const runtime = {
      list: async () => [{ ref: "bot-a", labels: {}, status, restartCount: 0 }],
      start: async () => void (calls.push("start"), (status = "running")),
      stop: async () => void (calls.push("stop"), (status = "stopped")),
    } as unknown as RuntimeAdapter;
    let now = new Date("2026-12-23T22:59:00Z");
    const news = new NewsCalendar({ db: t.db, log: t.app.log, url: undefined });
    const scheduler = new Scheduler({ db: t.db, runtime, news, log: t.app.log, now: () => now });
    await scheduler.check();
    expect(calls).toEqual([]);
    now = new Date("2026-12-23T23:00:30Z");
    await scheduler.check();
    now = new Date("2026-12-24T23:00:30Z");
    await scheduler.check();
    expect(calls).toEqual(["stop", "start"]);
  });
});

describe("endingCalendars", () => {
  it("names calendars in use without days in the coming year, a month ahead", async () => {
    const { id } = (await inject("POST", "/holiday-calendars", { name: "A", days: [day("2027-12-24")] })).json<{
      id: number;
    }>();
    await inject("POST", "/holiday-calendars", { name: "Unused", days: [] });
    await inject("POST", "/schedules", { name: "S", rules: rules(id) });
    expect(await endingCalendars(t.db, new Date("2027-11-15T00:00:00Z"))).toEqual([]);
    expect(await endingCalendars(t.db, new Date("2027-12-05T00:00:00Z"))).toEqual([{ name: "A", year: 2028 }]);
  });
});

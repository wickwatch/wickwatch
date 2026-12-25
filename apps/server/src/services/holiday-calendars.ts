import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { HolidayFile, mergeDays, orderedDays, type HolidayCalendar } from "@wickwatch/core";
import type { FastifyBaseLogger } from "fastify";
import Value from "typebox/value";
import type { Db } from "../db";
import { DAY_MS, daysOf, rulesOf } from "./schedules";

/** How long before a year begins a calendar without days in it raises an alert. */
const ENDING_MS = 31 * DAY_MS;
/**
 * Brings the calendars of templates/holidays/*.json into the database, at every start: a new one is added, new days are
 * taken over, and what the user changed stays (`mergeDays`). Files starting with "_" are skipped, invalid ones logged
 * and skipped.
 */
export async function syncHolidayCalendars(db: Db, dir: string, log: FastifyBaseLogger): Promise<void> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json") && !f.startsWith("_")).sort();
  } catch {
    log.warn({ dir }, "No holiday calendars directory");
    return;
  }
  for (const file of files) {
    try {
      const data: unknown = JSON.parse(await readFile(join(dir, file), "utf8"));
      if (!Value.Check(HolidayFile, data)) {
        const errors = Value.Errors(HolidayFile, data).map((e) => `${e.instancePath} ${e.message}`);
        log.warn({ file, errors }, "Invalid holiday calendar skipped");
        continue;
      }
      const days = orderedDays(data.days);
      if (!days) {
        log.warn({ file }, "Holiday calendar with an impossible or repeated day skipped");
        continue;
      }
      const row = await db
        .selectFrom("holiday_calendars")
        .selectAll()
        .where("file_id", "=", data.id)
        .executeTakeFirst();
      const file_days = JSON.stringify(days);
      if (!row) {
        // A calendar of the user's own may have the name already.
        const taken = await calendarNameTaken(db, data.name);
        const name = taken ? `${data.name} (${data.id})` : data.name;
        await db
          .insertInto("holiday_calendars")
          .values({ file_id: data.id, name, days: file_days, file_days })
          .execute();
      } else if (row.file_days !== file_days) {
        const merged = JSON.stringify(mergeDays(daysOf(row.days), daysOf(row.file_days), days));
        await db.updateTable("holiday_calendars").set({ days: merged, file_days }).where("id", "=", row.id).execute();
        log.info({ calendar: row.name }, "Holiday calendar updated");
      }
    } catch (error) {
      log.warn({ file, err: error }, "Unreadable holiday calendar skipped");
    }
  }
}

/** The calendars (or one) with the schedules that pause for them. */
export async function listCalendars(db: Db, id?: number): Promise<HolidayCalendar[]> {
  let query = db.selectFrom("holiday_calendars").selectAll().orderBy("name");
  if (id !== undefined) query = query.where("id", "=", id);
  const [rows, schedules] = await Promise.all([
    query.execute(),
    db.selectFrom("schedules").select(["name", "rules"]).orderBy("name").execute(),
  ]);
  const used = schedules.map((s) => ({ name: s.name, ids: (rulesOf(s.rules)?.calendars ?? []).map((c) => c.id) }));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    builtIn: row.file_id !== null,
    days: daysOf(row.days),
    schedules: used.filter((s) => s.ids.includes(row.id)).map((s) => s.name),
  }));
}

export async function calendarNameTaken(db: Db, name: string, except?: number): Promise<boolean> {
  let query = db.selectFrom("holiday_calendars").select("id").where("name", "=", name);
  if (except !== undefined) query = query.where("id", "!=", except);
  return (await query.executeTakeFirst()) !== undefined;
}

/** Calendars schedules pause for that have no days in the year that has begun or begins within a month. */
export async function endingCalendars(db: Db, now: Date): Promise<{ name: string; year: number }[]> {
  const year = new Date(now.getTime() + ENDING_MS).getUTCFullYear();
  return (await listCalendars(db))
    .filter((c) => c.schedules.length && !c.days.some((d) => d.day >= `${String(year)}-01-01`))
    .map((c) => ({ name: c.name, year }));
}

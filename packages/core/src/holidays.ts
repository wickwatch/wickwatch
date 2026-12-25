// Exchange holidays: which come next, and reading them from a calendar file. Dependency-free at runtime, so the SPA can
// import it (`@wickwatch/core/holidays`).
import type { HolidayDay } from "./schemas/holidays";
import { isTimeZone, tradingDayKey } from "./trading-day";

/** The next `count` days from `today` (YYYY-MM-DD) on. */
export const nextHolidays = (days: HolidayDay[], today: string, count: number): HolidayDay[] =>
  days.filter((d) => d.day >= today).slice(0, count);

/** Every day is a real one and there once; the days in order, or undefined. */
export function orderedDays(days: HolidayDay[]): HolidayDay[] | undefined {
  const real = (day: string) => {
    const time = Date.parse(`${day}T00:00:00Z`);
    return !Number.isNaN(time) && new Date(time).toISOString().startsWith(day);
  };
  if (new Set(days.map((d) => d.day)).size !== days.length || !days.every((d) => real(d.day))) return undefined;
  return [...days].sort((a, b) => a.day.localeCompare(b.day));
}

const same = (a: HolidayDay | undefined, b: HolidayDay | undefined) =>
  a?.day === b?.day &&
  a?.name.en === b?.name.en &&
  a?.name.de === b?.name.de &&
  (a?.early ?? false) === (b?.early ?? false);

/**
 * Takes over a new list of a calendar that comes with wickwatch: what the user changed, added or removed since the
 * list that was last taken over (`before`) stays, everything else follows the new one.
 */
export function mergeDays(current: HolidayDay[], before: HolidayDay[], next: HolidayDay[]): HolidayDay[] {
  const byDay = (days: HolidayDay[]) => new Map(days.map((d) => [d.day, d]));
  const [now, old, fresh] = [byDay(current), byDay(before), byDay(next)];
  return [...new Set([...now.keys(), ...fresh.keys()])]
    .sort()
    .flatMap((day) => (same(now.get(day), old.get(day)) ? fresh.get(day) : now.get(day)) ?? []);
}

/** Longest event taken as holidays; a longer one is something else. */
const MAX_EVENT_DAYS = 31;
const DAY_MS = 86_400_000;
/** Titles that speak of an early close; "early" alone does not ("Early May bank holiday"). */
const EARLY =
  /\bearly[\s-]+(?!may\b)(?:\w+[\s-]+)?clos(?:e[sd]?|ing|ure)\b|\bclos(?:es?|ed|ing)\s+early\b(?!\s+may)|\bhalf[- ](?:trading[- ])?day|\bshortened|verkürzt|halbtag|halber\s+(?:handels|börsen)?tag|früher\w*\s+(?:handels|börsen)?schluss|schlie(?:ß|ss)\w*\s+früher/i;

/** The calendar day of a date or time in the file, and whether it is the very start of that day. */
function readTime(value: string, timeZone: string): { day: string; startOfDay: boolean } | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value);
  if (!m) return undefined;
  const [, year = "", month = "", date = "", hour = "00", minute = "00", second = "00", utc] = m;
  const day = `${year}-${month}-${date}`;
  if (!utc) return { day, startOfDay: `${hour}${minute}${second}` === "000000" };
  // In UTC: the day it is then where the calendar belongs.
  const time = Date.parse(`${day}T${hour}:${minute}:${second}Z`);
  if (Number.isNaN(time)) return undefined;
  const local = tradingDayKey(new Date(time), "00:00", timeZone);
  return { day: local, startOfDay: tradingDayKey(new Date(time - 1), "00:00", timeZone) !== local };
}

/**
 * The days of the events in an iCalendar file (.ics), one entry per day, in order. A title that speaks of an early
 * close marks the day as one. Repeating events count only on the day the file gives. `timeZone` is for times in UTC,
 * unless the file names its own.
 */
export function parseIcs(text: string, timeZone = "UTC"): HolidayDay[] {
  const days = new Map<string, HolidayDay>();
  // Long lines are folded: the next one goes on after a space or tab.
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const own = lines
    .find((l) => /^X-WR-TIMEZONE:/i.test(l))
    ?.replace(/^[^:]*:/, "")
    .trim();
  const zone = own && isTimeZone(own) ? own : timeZone;
  type Time = ReturnType<typeof readTime>;
  let event: { start?: Time; end?: Time; title?: string } | undefined;
  /** Inside a block within the event, e.g. its reminder (VALARM), whose lines are not the event's. */
  let nested = 0;
  for (const line of lines) {
    // Name, parameters (a quoted one may contain a colon) and value.
    const parts = /^([\w-]+)((?:"[^"]*"|[^":])*):(.*)$/.exec(line);
    if (!parts) continue;
    const name = parts[1]?.toUpperCase();
    const value = parts[3]?.trim() ?? "";
    const isEvent = value.toUpperCase() === "VEVENT";
    if (name === "BEGIN" && isEvent) {
      event = {};
      nested = 0;
    } else if (!event) continue;
    else if (name === "BEGIN") nested++;
    else if (name === "END" && !isEvent) nested--;
    else if (nested > 0) continue;
    else if (name === "DTSTART") event.start = readTime(value, zone);
    else if (name === "DTEND") event.end = readTime(value, zone);
    else if (name === "SUMMARY") event.title = value.replace(/\\n/gi, " ").replace(/\\(.)/g, "$1").trim().slice(0, 100);
    else if (name === "END") {
      const { start, end, title = "" } = event;
      event = undefined;
      const first = Date.parse(`${start?.day ?? ""}T00:00:00Z`);
      if (Number.isNaN(first)) continue;
      // An end at the start of a day (always so for whole days) is after the last day.
      const until = end ? Date.parse(`${end.day}T00:00:00Z`) + (end.startOfDay ? 0 : DAY_MS) : NaN;
      const early = EARLY.test(title);
      // An early close at a time is about the day it starts on, also when the event lasts until the next session.
      const length = early && !start?.startOfDay ? 1 : Math.max(1, Math.round((until - first) / DAY_MS) || 1);
      if (length > MAX_EVENT_DAYS) continue;
      for (let i = 0; i < length; i++) {
        const date = new Date(first + i * DAY_MS).toISOString().slice(0, 10);
        const label = title || date;
        // Of several events on a day the first counts, but an early close goes before a mere name ("Christmas Eve").
        const known = days.get(date);
        if (!known || (early && !known.early))
          days.set(date, { day: date, name: { en: label, de: label }, ...(early ? { early: true } : {}) });
      }
    }
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

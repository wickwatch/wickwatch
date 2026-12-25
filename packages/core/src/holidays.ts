// Exchange holidays: which come next, and reading them from a calendar file. Dependency-free at runtime, so the SPA can
// import it (`@wickwatch/core/holidays`).
import type { HolidayDay } from "./schemas/holidays";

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
const EARLY = /early|half[- ]day|shortened|verkürzt|halbtag|früher/i;

/**
 * The days of the events in an iCalendar file (.ics), one entry per day, in order. A title that speaks of an early
 * close marks the day as one. Repeating events count only on the day the file gives.
 */
export function parseIcs(text: string): HolidayDay[] {
  const days = new Map<string, HolidayDay>();
  // Long lines are folded: the next one goes on after a space or tab.
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  let event: { start?: string; end?: string; title?: string } | undefined;
  for (const line of lines) {
    const colon = line.indexOf(":");
    const name = line.slice(0, colon).split(";")[0]?.toUpperCase();
    const value = line.slice(colon + 1).trim();
    const day = /^(\d{4})(\d{2})(\d{2})/.exec(value)?.slice(1).join("-");
    if (name === "BEGIN" && value.toUpperCase() === "VEVENT") event = {};
    else if (!event) continue;
    else if (name === "DTSTART" && day) event.start = day;
    // The end of an event of whole days is the day after it.
    else if (name === "DTEND" && day && !value.includes("T")) event.end = day;
    else if (name === "SUMMARY") event.title = value.replace(/\\n/gi, " ").replace(/\\(.)/g, "$1").trim().slice(0, 100);
    else if (name === "END" && value.toUpperCase() === "VEVENT") {
      const { start, end, title = "" } = event;
      event = undefined;
      const first = Date.parse(`${start ?? ""}T00:00:00Z`);
      if (Number.isNaN(first)) continue;
      const length = Math.round((Date.parse(`${end ?? ""}T00:00:00Z`) - first) / 86_400_000);
      if (length > MAX_EVENT_DAYS) continue;
      for (let i = 0; i < Math.max(1, length || 1); i++) {
        const date = new Date(first + i * 86_400_000).toISOString().slice(0, 10);
        const label = title || date;
        if (!days.has(date))
          days.set(date, { day: date, name: { en: label, de: label }, ...(EARLY.test(title) ? { early: true } : {}) });
      }
    }
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

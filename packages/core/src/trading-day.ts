// Trading days with a configurable reset time and time zone, e.g. 00:00 Europe/Prague.

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The local date and time of an instant in a time zone. */
export function zonedParts(date: Date, timeZone: string): ZonedParts {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, format);
  }
  const parts = format.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

/** Offset of a time zone from UTC at `at`, in seconds (east positive). */
export function zoneOffsetSeconds(timeZone: string, at: Date): number {
  const p = zonedParts(at, timeZone);
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / 1000);
}

/**
 * The UTC instant of a local wall-clock time in a time zone (DST-aware). A time that the clocks skip when they go
 * forward counts as that much later: 00:00 is 01:00 where they go from 00:00 to 01:00, so still on the same day.
 */
export function zonedToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  let before = guess;
  for (let i = 0; i < 4; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (shown === wanted) return new Date(guess);
    before = guess;
    guess += wanted - shown;
  }
  // Skipped: the guesses go back and forth between the offsets before and after the change.
  return new Date(Math.max(before, guess));
}

/** The local calendar day of `time` in a time zone; `weekday` 0 is Sunday. */
export function zonedDay(time: Date, timeZone: string): { year: number; month: number; day: number; weekday: number } {
  const p = zonedParts(time, timeZone);
  return {
    year: p.year,
    month: p.month,
    day: p.day,
    weekday: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(),
  };
}

export function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The one spelling of a time zone given in any (`europe/berlin`); undefined if it is none. */
export function canonicalTimeZone(timeZone: string): string | undefined {
  return isTimeZone(timeZone) ? new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone : undefined;
}

/** Start of the trading day that contains `time`. */
export function tradingDayStart(time: Date, resetTime = "00:00", timeZone = "UTC"): Date {
  const [hour = 0, minute = 0] = resetTime.split(":").map(Number);
  const p = zonedParts(time, timeZone);
  let start = zonedToUtc(p.year, p.month, p.day, hour, minute, timeZone);
  if (start.getTime() > time.getTime()) {
    const previous = new Date(Date.UTC(p.year, p.month - 1, p.day - 1));
    start = zonedToUtc(
      previous.getUTCFullYear(),
      previous.getUTCMonth() + 1,
      previous.getUTCDate(),
      hour,
      minute,
      timeZone,
    );
  }
  return start;
}

/** YYYY-MM-DD: the local date on which the trading day containing `time` started. */
export function tradingDayKey(time: Date, resetTime = "00:00", timeZone = "UTC"): string {
  const p = zonedParts(tradingDayStart(time, resetTime, timeZone), timeZone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Start (UTC) of the trading day with the key `day` (YYYY-MM-DD, see tradingDayKey). */
export function tradingDayStartOf(day: string, resetTime = "00:00", timeZone = "UTC"): Date {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const [hour = 0, minute = 0] = resetTime.split(":").map(Number);
  return zonedToUtc(year, month, date, hour, minute, timeZone);
}

/** Whole days from `from` to `to` (both YYYY-MM-DD); 0 for the same day. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

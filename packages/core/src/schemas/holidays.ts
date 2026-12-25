import Type from "typebox";

// Holiday calendars of exchanges; schedules pause for them (schedule.ts).

/** A holiday's name per language of the dashboard. */
export const HolidayName = Type.Object({
  en: Type.String({ minLength: 1, maxLength: 100 }),
  de: Type.String({ minLength: 1, maxLength: 100 }),
});
export type HolidayName = Type.Static<typeof HolidayName>;

export const HolidayDay = Type.Object({
  day: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  name: HolidayName,
  /** The exchange opens but closes early; missing: it stays closed. */
  early: Type.Optional(Type.Boolean()),
});
export type HolidayDay = Type.Static<typeof HolidayDay>;

const CalendarName = Type.String({ minLength: 1, maxLength: 100 });
const Days = Type.Array(HolidayDay, { maxItems: 1000 });

/** A JSON file in templates/holidays/; see its README. */
export const HolidayFile = Type.Object({
  id: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$" }),
  name: CalendarName,
  source: Type.String({ minLength: 1 }),
  asOf: Type.String({ minLength: 1 }),
  days: Days,
});
export type HolidayFile = Type.Static<typeof HolidayFile>;

export const HolidayCalendar = Type.Object({
  id: Type.Integer(),
  name: Type.String(),
  /** It comes with wickwatch: updates bring new days, and it cannot be deleted. */
  builtIn: Type.Boolean(),
  /** In order. */
  days: Type.Array(HolidayDay),
  /** Names of the schedules that pause for it. */
  schedules: Type.Array(Type.String()),
});
export type HolidayCalendar = Type.Static<typeof HolidayCalendar>;

export const HolidayCalendarInput = Type.Object({ name: CalendarName, days: Days });
export type HolidayCalendarInput = Type.Static<typeof HolidayCalendarInput>;

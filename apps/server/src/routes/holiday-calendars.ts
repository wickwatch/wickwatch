import { HolidayCalendar, HolidayCalendarInput, orderedDays } from "@wickwatch/core";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";
import type { Db } from "../db";
import { actor, requireAdmin } from "../plugins/auth";
import { ErrorBody } from "../plugins/errors";
import { audit } from "../services/audit";
import { calendarNameTaken, listCalendars } from "../services/holiday-calendars";

const IdParams = Type.Object({ id: Type.Integer() });

/** Holiday calendars of exchanges, for the schedules: those that come with wickwatch, and the user's own. */
export const holidayCalendarRoutes: FastifyPluginAsyncTypebox<{ db: Db }> = async (app, { db }) => {
  /** The trimmed name and the days in order, or the error of the input. */
  async function checked(input: HolidayCalendarInput, except?: number) {
    const name = input.name.trim();
    const days = orderedDays(input.days);
    if (!days) return { ok: false, status: 400, error: "holiday_days_invalid" } as const;
    if (!name || (await calendarNameTaken(db, name, except))) {
      return { ok: false, status: 409, error: "holiday_calendar_exists" } as const;
    }
    return { ok: true, name, days } as const;
  }

  app.get(
    "/holiday-calendars",
    {
      schema: {
        tags: ["schedules"],
        summary: "Holiday calendars of exchanges, with the schedules that pause for them",
        response: { 200: Type.Array(HolidayCalendar) },
      },
    },
    () => listCalendars(db),
  );

  app.post(
    "/holiday-calendars",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["schedules"],
        summary: "Create a holiday calendar",
        body: HolidayCalendarInput,
        response: { 201: HolidayCalendar, 400: ErrorBody, 403: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const input = await checked(request.body);
      if (!input.ok) return reply.code(input.status).send({ error: input.error });
      const { name, days } = input;
      const { id } = await db
        .insertInto("holiday_calendars")
        .values({ file_id: null, name, days: JSON.stringify(days) })
        .returning("id")
        .executeTakeFirstOrThrow();
      await audit(db, {
        action: "holiday_calendar.create",
        target: name,
        details: { days: days.length },
        ...actor(request),
      });
      const [created] = await listCalendars(db, id);
      if (!created) throw new Error(`Holiday calendar ${String(id)} vanished`);
      return reply.code(201).send(created);
    },
  );

  app.put(
    "/holiday-calendars/:id",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["schedules"],
        summary: "Change a holiday calendar; the schedules follow at the next check",
        description:
          "In a calendar that comes with wickwatch, changed and removed days stay so when an update has new ones.",
        params: IdParams,
        body: HolidayCalendarInput,
        response: { 200: HolidayCalendar, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const [before] = await listCalendars(db, id);
      if (!before) return reply.code(404).send({ error: "not_found" });
      const input = await checked(request.body, id);
      if (!input.ok) return reply.code(input.status).send({ error: input.error });
      const { name, days } = input;
      await db
        .updateTable("holiday_calendars")
        .set({ name, days: JSON.stringify(days) })
        .where("id", "=", id)
        .execute();
      // Which days changed: a missing holiday means a bot that trades on it.
      const keys = (list: typeof days) => new Map(list.map((d) => [d.day, JSON.stringify(d)]));
      const [old, now] = [keys(before.days), keys(days)];
      await audit(db, {
        action: "holiday_calendar.update",
        target: name,
        details: {
          changed: [...now].filter(([day, value]) => old.get(day) !== value).map(([day]) => day),
          removed: [...old.keys()].filter((day) => !now.has(day)),
        },
        ...actor(request),
      });
      const [updated] = await listCalendars(db, id);
      return updated;
    },
  );

  app.delete(
    "/holiday-calendars/:id",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["schedules"],
        summary: "Delete a holiday calendar of your own that no schedule uses",
        params: IdParams,
        response: { 204: Type.Null(), 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const [calendar] = await listCalendars(db, request.params.id);
      if (!calendar) return reply.code(404).send({ error: "not_found" });
      if (calendar.builtIn) return reply.code(409).send({ error: "holiday_calendar_built_in" });
      if (calendar.schedules.length) return reply.code(409).send({ error: "holiday_calendar_in_use" });
      await db.deleteFrom("holiday_calendars").where("id", "=", calendar.id).execute();
      await audit(db, { action: "holiday_calendar.delete", target: calendar.name, ...actor(request) });
      return reply.code(204).send(null);
    },
  );
};

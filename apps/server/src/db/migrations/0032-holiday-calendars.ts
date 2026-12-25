import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const holidayCalendars: Migration = {
  // Exchange holidays that schedules pause for (services/holiday-calendars.ts).
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable("holiday_calendars")
      .addColumn("id", "integer", (c) => c.primaryKey().autoIncrement())
      // The id in its file (templates/holidays); null for a calendar of the user's own.
      .addColumn("file_id", "text", (c) => c.unique())
      .addColumn("name", "text", (c) => c.notNull().unique())
      .addColumn("days", "text", (c) => c.notNull())
      // The file's days last taken over, to tell the user's changes from them.
      .addColumn("file_days", "text", (c) => c.notNull().defaultTo("[]"))
      .execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("holiday_calendars").execute();
  },
};

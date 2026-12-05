import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const globalPause: Migration = {
  // Marks the instances the global pause stopped, so resuming starts exactly those again. The pause itself is a row
  // in `settings`.
  async up(db: Kysely<unknown>) {
    await db.schema
      .alterTable("instances")
      .addColumn("held_by_pause", "integer", (c) => c.notNull().defaultTo(0))
      .execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.alterTable("instances").dropColumn("held_by_pause").execute();
  },
};

import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const stopPending: Migration = {
  // Since when an instance is to be stopped, until it was seen down: a stop that failed is tried again
  // (services/instance-keeper.ts).
  async up(db: Kysely<unknown>) {
    await db.schema.alterTable("instances").addColumn("stop_pending", "text").execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.alterTable("instances").dropColumn("stop_pending").execute();
  },
};

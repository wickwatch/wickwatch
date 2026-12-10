import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const accountPause: Migration = {
  // An account the user paused: wickwatch does not ask the broker about it. `paused_stats` keeps its balance and equity
  // from when it was paused (JSON), shown meanwhile.
  async up(db: Kysely<unknown>) {
    await db.schema.alterTable("accounts").addColumn("paused_since", "text").execute();
    await db.schema.alterTable("accounts").addColumn("paused_stats", "text").execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.alterTable("accounts").dropColumn("paused_stats").execute();
    await db.schema.alterTable("accounts").dropColumn("paused_since").execute();
  },
};

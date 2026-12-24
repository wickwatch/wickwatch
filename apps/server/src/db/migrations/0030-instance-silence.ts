import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const instanceSilence: Migration = {
  // What happens when a running instance gives no sign of life any more: 'off', 'alert' or 'restart', and whether the
  // restart also happens with an open position (services/log-rules.ts).
  async up(db: Kysely<unknown>) {
    await db.schema
      .alterTable("instances")
      .addColumn("on_silence", "text", (c) => c.notNull().defaultTo("alert"))
      .execute();
    await db.schema
      .alterTable("instances")
      .addColumn("on_silence_with_position", "integer", (c) => c.notNull().defaultTo(0))
      .execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.alterTable("instances").dropColumn("on_silence_with_position").execute();
    await db.schema.alterTable("instances").dropColumn("on_silence").execute();
  },
};

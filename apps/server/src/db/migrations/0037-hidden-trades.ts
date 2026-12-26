import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const hiddenTrades: Migration = {
  // Deleted instances and bots left out of the statistics (services/hidden-trades.ts), by the key they have there. The
  // trades themselves stay: the account, its challenge and the journal need them.
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable("hidden_trades")
      .addColumn("id", "integer", (c) => c.primaryKey().autoIncrement())
      // "bot" or "instance".
      .addColumn("dimension", "text", (c) => c.notNull())
      // Of the instance, also for a bot of no known algo; null for one of a known algo, see below.
      .addColumn("key", "text")
      .addColumn("name", "text", (c) => c.notNull())
      // Null for a bot of a known algo, which can have run on several.
      .addColumn("account_id", "integer", (c) => c.references("accounts.id").onDelete("cascade"))
      .addColumn("since", "text", (c) => c.notNull())
      .addUniqueConstraint("hidden_trades_key", ["dimension", "key"])
      .execute();
    // What the instances ran of a hidden bot, so it stays the same trades when its algo gets another name.
    await db.schema
      .createTable("hidden_algos")
      .addColumn("instance_algo_id", "integer", (c) =>
        c.primaryKey().references("instance_algos.id").onDelete("cascade"),
      )
      .addColumn("hidden_id", "integer", (c) => c.notNull().references("hidden_trades.id").onDelete("cascade"))
      .execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("hidden_algos").execute();
    await db.schema.dropTable("hidden_trades").execute();
  },
};

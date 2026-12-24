import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const deals: Migration = {
  // The closed deals the broker named (services/deal-store.ts), and per account the time without a gap they cover.
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable("deals")
      .addColumn("account_id", "integer", (c) => c.notNull().references("accounts.id").onDelete("cascade"))
      .addColumn("deal_id", "text", (c) => c.notNull())
      .addColumn("time", "text", (c) => c.notNull())
      .addColumn("fill", "integer", (c) => c.notNull())
      .addColumn("position_id", "text", (c) => c.notNull())
      .addColumn("symbol", "text", (c) => c.notNull())
      .addColumn("side", "text", (c) => c.notNull())
      .addColumn("volume", "real", (c) => c.notNull())
      .addColumn("price", "real", (c) => c.notNull())
      .addColumn("pnl", "real", (c) => c.notNull())
      .addColumn("commission", "real")
      .addColumn("swap", "real")
      .addColumn("label", "text")
      .addColumn("entry_price", "real")
      .addColumn("initial_stop_loss", "real")
      .addColumn("opened_at", "text")
      .addPrimaryKeyConstraint("deals_pk", ["account_id", "time", "deal_id", "fill"])
      .execute();
    await db.schema
      .createTable("deal_coverage")
      .addColumn("account_id", "integer", (c) => c.primaryKey().references("accounts.id").onDelete("cascade"))
      .addColumn("covered_from", "text", (c) => c.notNull())
      .addColumn("covered_to", "text", (c) => c.notNull())
      .addColumn("complete", "integer", (c) => c.notNull().defaultTo(0))
      .execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("deal_coverage").execute();
    await db.schema.dropTable("deals").execute();
  },
};

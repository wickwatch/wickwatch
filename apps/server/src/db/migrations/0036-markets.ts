import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const markets: Migration = {
  // Which symbols are the same market (services/markets.ts). The key makes sure a symbol is in one only; a market
  // without symbols does not exist.
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable("market_symbols")
      .addColumn("symbol", "text", (c) => c.primaryKey().notNull())
      .addColumn("market", "text", (c) => c.notNull())
      .execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("market_symbols").execute();
  },
};

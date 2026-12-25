import type { Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const journal: Migration = {
  // Notes and tags of trades (services/journal.ts), per position. They name no deal: the broker's answers replace those.
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable("journal_entries")
      .addColumn("account_id", "integer", (c) => c.notNull().references("accounts.id").onDelete("cascade"))
      .addColumn("position_id", "text", (c) => c.notNull())
      .addColumn("note", "text", (c) => c.notNull())
      .addColumn("revision", "integer", (c) => c.notNull())
      .addColumn("updated_by", "integer", (c) => c.references("users.id").onDelete("set null"))
      .addColumn("updated_at", "text", (c) => c.notNull())
      .addPrimaryKeyConstraint("journal_entries_pk", ["account_id", "position_id"])
      .execute();
    await db.schema
      .createTable("journal_tags")
      .addColumn("id", "integer", (c) => c.primaryKey().autoIncrement())
      .addColumn("key", "text", (c) => c.notNull().unique())
      .addColumn("name", "text", (c) => c.notNull())
      .execute();
    await db.schema
      .createTable("journal_entry_tags")
      .addColumn("account_id", "integer", (c) => c.notNull())
      .addColumn("position_id", "text", (c) => c.notNull())
      .addColumn("tag_id", "integer", (c) => c.notNull().references("journal_tags.id").onDelete("cascade"))
      .addPrimaryKeyConstraint("journal_entry_tags_pk", ["account_id", "position_id", "tag_id"])
      .addForeignKeyConstraint(
        "journal_entry_tags_entry",
        ["account_id", "position_id"],
        "journal_entries",
        ["account_id", "position_id"],
        (c) => c.onDelete("cascade"),
      )
      .execute();
    await db.schema.createIndex("journal_entry_tags_tag").on("journal_entry_tags").column("tag_id").execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("journal_entry_tags").execute();
    await db.schema.dropTable("journal_tags").execute();
    await db.schema.dropTable("journal_entries").execute();
  },
};

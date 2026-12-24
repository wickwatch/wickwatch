import { sql, type Kysely } from "kysely";
import type { Migration } from "kysely/migration";

export const instanceAlgos: Migration = {
  // Which algo an instance ran from when on, for the statistics. By name and without a reference to `instances`, so the
  // trades of a deleted instance keep their algo, and one created again under its name does not take them over.
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable("instance_algos")
      .addColumn("id", "integer", (c) => c.primaryKey().autoIncrement())
      .addColumn("account_id", "integer", (c) => c.notNull().references("accounts.id").onDelete("cascade"))
      .addColumn("instance", "text", (c) => c.notNull())
      // Follows the algo when it is filed under another name; both are null from when the instance was deleted.
      .addColumn("algo_id", "integer", (c) => c.references("algos.id").onDelete("set null"))
      .addColumn("algo_name", "text")
      .addColumn("since", "text", (c) => c.notNull())
      .execute();
    // So far only the time a configuration was saved is known, not when it was applied. One saved but not applied yet
    // is put right by the instance keeper (syncAlgos) from the last start of the container on.
    await sql`
      INSERT INTO instance_algos (account_id, instance, algo_id, algo_name, since)
      SELECT account_id, name, algo_id, algo_name, created_at FROM (
        SELECT c.id, i.account_id, i.name, c.algo_id, c.algo_name, c.created_at,
          lag(c.algo_name) OVER (PARTITION BY c.instance_id ORDER BY c.id) AS before,
          lag(c.algo_id) OVER (PARTITION BY c.instance_id ORDER BY c.id) AS before_id
        FROM instance_configs c JOIN instances i ON i.id = c.instance_id
      ) WHERE before IS NULL OR before <> algo_name OR before_id IS DISTINCT FROM algo_id ORDER BY id`.execute(db);
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("instance_algos").execute();
  },
};

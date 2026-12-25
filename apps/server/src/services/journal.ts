import type { JournalEntry, JournalInput } from "@wickwatch/core";
import { tagKey, uniqueTags } from "@wickwatch/core/rules";
import type { Db } from "../db";

/** The note and tags of a position; an empty entry with revision 0 before the first change. */
export async function readEntry(db: Db, accountId: number, positionId: string): Promise<JournalEntry> {
  const row = await db
    .selectFrom("journal_entries")
    .leftJoin("users", "users.id", "journal_entries.updated_by")
    .select(["journal_entries.note", "journal_entries.revision", "journal_entries.updated_at", "users.username"])
    .where("account_id", "=", accountId)
    .where("position_id", "=", positionId)
    .executeTakeFirst();
  if (!row) return { note: "", tags: [], revision: 0 };
  const tags = await db
    .selectFrom("journal_entry_tags")
    .innerJoin("journal_tags", "journal_tags.id", "journal_entry_tags.tag_id")
    .select("journal_tags.name")
    .where("account_id", "=", accountId)
    .where("position_id", "=", positionId)
    .orderBy("journal_tags.key")
    .execute();
  return {
    note: row.note,
    tags: tags.map((t) => t.name),
    revision: row.revision,
    updatedAt: row.updated_at,
    ...(row.username !== null ? { updatedBy: row.username } : {}),
  };
}

/** What is noted on the positions of these accounts, by `positionKey`; none for a position without note and tags. */
export async function readEntries(
  db: Db,
  accountIds: number[],
): Promise<Map<string, Pick<JournalEntry, "note" | "tags">>> {
  const entries = new Map<string, Pick<JournalEntry, "note" | "tags">>();
  if (!accountIds.length) return entries;
  const notes = await db
    .selectFrom("journal_entries")
    .select(["account_id", "position_id", "note"])
    .where("account_id", "in", accountIds)
    .where("note", "!=", "")
    .execute();
  const tags = await db
    .selectFrom("journal_entry_tags")
    .innerJoin("journal_tags", "journal_tags.id", "journal_entry_tags.tag_id")
    .select(["account_id", "position_id", "journal_tags.name"])
    .where("account_id", "in", accountIds)
    .orderBy("journal_tags.key")
    .execute();
  for (const { account_id, position_id, note } of notes)
    entries.set(positionKey(account_id, position_id), { note, tags: [] });
  for (const { account_id, position_id, name } of tags) {
    const key = positionKey(account_id, position_id);
    const entry = entries.get(key) ?? { note: "", tags: [] };
    entry.tags.push(name);
    entries.set(key, entry);
  }
  return entries;
}
export const positionKey = (accountId: number, positionId: string): string => JSON.stringify([accountId, positionId]);

/** Whether wickwatch has seen this position on the account, open or closed. */
export async function knowsPosition(db: Db, accountId: number, positionId: string): Promise<boolean> {
  const find = (table: "position_history" | "deals") =>
    db
      .selectFrom(table)
      .select("position_id")
      .where("account_id", "=", accountId)
      .where("position_id", "=", positionId)
      .limit(1)
      .executeTakeFirst();
  return ((await find("position_history")) ?? (await find("deals"))) !== undefined;
}

/** Stores the note and tags; false when the entry was changed since the revision they are based on. */
export async function saveEntry(
  db: Db,
  position: { accountId: number; positionId: string; userId: number | undefined },
  { note, tags, revision }: JournalInput,
): Promise<boolean> {
  const key = { account_id: position.accountId, position_id: position.positionId };
  const values = {
    note: note.trimEnd(),
    revision: revision + 1,
    updated_by: position.userId ?? null,
    updated_at: new Date().toISOString(),
  };
  return db.transaction().execute(async (trx) => {
    // Checked by the write itself, so of two at the same time only one gets through.
    const written =
      revision === 0
        ? await trx
            .insertInto("journal_entries")
            .values({ ...key, ...values })
            .onConflict((oc) => oc.columns(["account_id", "position_id"]).doNothing())
            .returning("revision")
            .executeTakeFirst()
        : await trx
            .updateTable("journal_entries")
            .set(values)
            .where("account_id", "=", key.account_id)
            .where("position_id", "=", key.position_id)
            .where("revision", "=", revision)
            .returning("revision")
            .executeTakeFirst();
    if (!written) return false;

    await trx
      .deleteFrom("journal_entry_tags")
      .where("account_id", "=", key.account_id)
      .where("position_id", "=", key.position_id)
      .execute();
    const names = uniqueTags(tags);
    if (names.length) {
      await trx
        .insertInto("journal_tags")
        .values(names.map((name) => ({ key: tagKey(name), name })))
        .onConflict((oc) => oc.column("key").doNothing())
        .execute();
      const rows = await trx.selectFrom("journal_tags").select("id").where("key", "in", names.map(tagKey)).execute();
      await trx
        .insertInto("journal_entry_tags")
        .values(rows.map(({ id }) => ({ ...key, tag_id: id })))
        .execute();
    }
    await forgetUnusedTags(trx);
    return true;
  });
}

/** One that no trade has any more goes, and may come back in another spelling; also needed after deleting an account. */
export async function forgetUnusedTags(db: Db): Promise<void> {
  await db
    .deleteFrom("journal_tags")
    .where("id", "not in", db.selectFrom("journal_entry_tags").select("tag_id"))
    .execute();
}

/** The tags in use, by name; of `accountIds`, as other adapters' accounts are not shown either. */
export async function listTags(db: Db, accountIds: number[]): Promise<string[]> {
  if (!accountIds.length) return [];
  const rows = await db
    .selectFrom("journal_tags")
    .innerJoin("journal_entry_tags", "journal_entry_tags.tag_id", "journal_tags.id")
    .select("journal_tags.name")
    .distinct()
    .where("journal_entry_tags.account_id", "in", accountIds)
    .orderBy("journal_tags.key")
    .execute();
  return rows.map((r) => r.name);
}

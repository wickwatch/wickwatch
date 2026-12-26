import { botKey, instanceKey, type HiddenTrades, type StatisticsDeal } from "@wickwatch/core";
import type { AccountEntry } from "../accounts";
import type { Db } from "../db";

/** What is hidden from the statistics, by name; of these accounts, as other adapters' accounts are not shown either. */
export async function readHidden(db: Db, accounts: readonly AccountEntry[]) {
  const rows = await db.selectFrom("hidden_trades").selectAll().orderBy("name").orderBy("id").execute();
  const numbers = new Map(accounts.map((a) => [a.id, a.number]));
  const own = rows.filter((r) => r.account_id === null || numbers.has(r.account_id));
  const until = new Map(own.map((r) => [r.key, r.since]));
  return {
    list: own.map(({ id, name, account_id, since }): HiddenTrades => {
      const account = account_id === null ? undefined : numbers.get(account_id);
      return { id, name, ...(account === undefined ? {} : { account }), since };
    }),
    /** A later trade is of a new instance with the same name, or the bot is in use again. */
    has: (item: StatisticsDeal) =>
      [instanceKey(item), botKey(item)].some((key) => (item.deal.openedAt ?? item.deal.time) < (until.get(key) ?? "")),
  };
}

/** Hides the trades up to now; again for one that was hidden before and used since. */
export async function hideTrades(
  db: Db,
  { key, name, accountId }: { key: string; name: string; accountId: number | null },
  now = new Date(),
): Promise<void> {
  const values = { name, account_id: accountId, since: now.toISOString() };
  await db
    .insertInto("hidden_trades")
    .values({ key, ...values })
    .onConflict((oc) => oc.column("key").doUpdateSet(values))
    .execute();
}

/** Its name; undefined when it is not hidden. */
export async function showTrades(db: Db, id: number): Promise<string | undefined> {
  const row = await db.deleteFrom("hidden_trades").where("id", "=", id).returning("name").executeTakeFirst();
  return row?.name;
}

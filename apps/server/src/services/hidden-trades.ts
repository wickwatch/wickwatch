import {
  algoKey,
  botKey,
  instanceKey,
  type HiddenDimension,
  type HiddenTrades,
  type StatisticsDeal,
} from "@wickwatch/core";
import { algoBaseName } from "@wickwatch/core/rules";
import type { AccountEntry } from "../accounts";
import type { Db } from "../db";

/** The key a trade is hidden by. */
export const HIDDEN_KEYS = { bot: botKey, instance: instanceKey } as const;

/** What is hidden from the statistics, by name; of these accounts, as other adapters' accounts are not shown either. */
export async function readHidden(db: Db, accounts: readonly AccountEntry[]) {
  const rows = await db.selectFrom("hidden_trades").selectAll().orderBy("name").orderBy("id").execute();
  const numbers = new Map(accounts.map((a) => [a.id, a.number]));
  const own = rows.filter((r) => r.account_id === null || numbers.has(r.account_id));
  // Per dimension: a bot of no known algo has the key of its instance, which can have run other bots, too.
  const until = (dimension: HiddenDimension) =>
    new Map(own.filter((r) => r.dimension === dimension).map((r) => [r.key, r.since]));
  const [bots, instances] = [until("bot"), until("instance")];
  return {
    /** With the keys of the instances that exist and the bots they run. */
    list: (inUse: ReadonlySet<string>) =>
      own.map(({ id, dimension, key, name, account_id, since }): HiddenTrades => {
        const account = account_id === null ? undefined : numbers.get(account_id);
        return {
          id,
          dimension,
          name,
          ...(account === undefined ? {} : { account }),
          since,
          ...(inUse.has(key) ? { inUse: true } : {}),
        };
      }),
    /** A later trade is of a new instance with the same name, or the bot is in use again. */
    has: (item: StatisticsDeal) => {
      const opened = item.deal.openedAt ?? item.deal.time;
      return opened < (bots.get(botKey(item)) ?? "") || opened < (instances.get(instanceKey(item)) ?? "");
    },
  };
}

/** Hides the trades up to now; again for one that was hidden before and used since. */
export async function hideTrades(
  db: Db,
  {
    dimension,
    key,
    name,
    accountId,
  }: { dimension: HiddenDimension; key: string; name: string; accountId: number | null },
  now = new Date(),
): Promise<void> {
  const values = { name, account_id: accountId, since: now.toISOString() };
  await db
    .insertInto("hidden_trades")
    .values({ dimension, key, ...values })
    .onConflict((oc) => oc.columns(["dimension", "key"]).doUpdateSet(values))
    .execute();
}

/** Its name; undefined when it is not hidden. */
export async function showTrades(db: Db, id: number): Promise<string | undefined> {
  const row = await db.deleteFrom("hidden_trades").where("id", "=", id).returning("name").executeTakeFirst();
  return row?.name;
}

/**
 * Keeps what is hidden right when an algo version is about to be filed under another name, as its trades then count for
 * the bot of that name. A hidden bot stays hidden under a name of its own. Where hidden and shown trades come together,
 * all are shown: rather some too many, which can be hidden again, than a bot in use that misses some unnoticed.
 * To be called before `instance_algos` gets the new name.
 */
export async function refileHidden(db: Db, { algoId, from, to }: { algoId: number; from: string; to: string }) {
  const [oldKey, newKey] = [algoKey(from), algoKey(to)];
  if (oldKey === newKey) return;
  const ran = await db.selectFrom("instance_algos").select(["algo_id", "algo_name"]).execute();
  if (!ran.some((r) => r.algo_id === algoId)) return;
  const others = new Set(ran.flatMap((r) => (r.algo_id !== algoId && r.algo_name ? [algoKey(r.algo_name)] : [])));
  const hidden = await db
    .selectFrom("hidden_trades")
    .select(["id", "key"])
    .where("dimension", "=", "bot")
    .where("key", "in", [oldKey, newKey])
    .execute();
  const [old, target] = [oldKey, newKey].map((key) => hidden.find((h) => h.key === key));
  if (target && !old) await db.deleteFrom("hidden_trades").where("id", "=", target.id).execute();
  // Else other versions are still hidden under the old name.
  if (!old || others.has(oldKey)) return;
  if (target || others.has(newKey)) await db.deleteFrom("hidden_trades").where("id", "=", old.id).execute();
  else
    await db
      .updateTable("hidden_trades")
      .set({ key: newKey, name: algoBaseName(to) })
      .where("id", "=", old.id)
      .execute();
}

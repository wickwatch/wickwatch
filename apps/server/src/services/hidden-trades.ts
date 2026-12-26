import {
  algoKey,
  botKey,
  groupBy,
  instanceKey,
  type HiddenDimension,
  type HiddenTrades,
  type StatisticsDeal,
} from "@wickwatch/core";
import { algoBaseName } from "@wickwatch/core/rules";
import type { AccountEntry } from "../accounts";
import type { Db } from "../db";
import type { loadAlgoTimes } from "./instance-algos";

/** The key a trade has in the groups that can be hidden. */
export const HIDDEN_KEYS = { bot: botKey, instance: instanceKey } as const;

/** What is hidden from the statistics, by name; of these accounts, as other adapters' accounts are not shown either. */
export async function readHidden(
  db: Db,
  accounts: readonly AccountEntry[],
  algoOf: Awaited<ReturnType<typeof loadAlgoTimes>>,
) {
  const [rows, algos] = await Promise.all([
    db.selectFrom("hidden_trades").selectAll().orderBy("id").execute(),
    db
      .selectFrom("hidden_algos as h")
      .innerJoin("instance_algos as a", "a.id", "h.instance_algo_id")
      .select(["h.hidden_id", "a.id", "a.account_id", "a.algo_name"])
      .orderBy("a.id")
      .execute(),
  ]);
  const numbers = new Map(accounts.map((a) => [a.id, a.number]));
  const ids = new Map(accounts.map((a) => [a.number, a.id]));
  const ranBy = groupBy(
    algos.filter((a) => numbers.has(a.account_id)),
    (a) => a.hidden_id,
  );
  const own = rows.flatMap((r) => {
    if (r.key !== null) return r.account_id !== null && numbers.has(r.account_id) ? [{ ...r, keys: [r.key] }] : [];
    // By the names its algo has now: several when only some versions got another one.
    const algos = (ranBy.get(r.id) ?? []).flatMap((a) => a.algo_name ?? []);
    const names = new Map(algos.map((algo) => [algoKey(algo), algoBaseName(algo)]));
    return names.size ? [{ ...r, keys: [...names.keys()], name: [...names.values()].join(", ") }] : [];
  });
  const sinceOf = new Map(own.map((r) => [r.id, r.since]));
  const ran = new Map(algos.map((a) => [a.id, sinceOf.get(a.hidden_id)]));
  const until = (dimension: HiddenDimension) =>
    new Map(own.filter((r) => r.dimension === dimension && r.key !== null).map((r) => [r.key, r.since]));
  const [bots, instances] = [until("bot"), until("instance")];
  return {
    /** With the keys of the instances that exist and the bots they run. */
    list: (inUse: ReadonlySet<string>) =>
      own
        .map(({ id, dimension, keys, name, account_id, since }): HiddenTrades => {
          const account = account_id === null ? undefined : numbers.get(account_id);
          return {
            id,
            dimension,
            name,
            ...(account === undefined ? {} : { account }),
            since,
            ...(keys.some((key) => inUse.has(key)) ? { inUse: true } : {}),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    /** A later trade is of a new instance with the same name, or the bot is in use again. */
    has: (item: StatisticsDeal) => {
      const opened = item.deal.openedAt ?? item.deal.time;
      const accountId = ids.get(item.account.number);
      const algo =
        accountId === undefined || item.instance === undefined ? undefined : algoOf(accountId, item.instance, opened);
      // Its instance can have run bots of known algos, too: they are not this one.
      const bot = algo ? ran.get(algo.id) : bots.get(botKey(item));
      return opened < (bot ?? "") || opened < (instances.get(instanceKey(item)) ?? "");
    },
  };
}

/** Hides the trades of an instance, or a bot of no known algo, up to now; again for one hidden before and used since. */
export async function hideInstance(
  db: Db,
  { dimension, key, name, accountId }: { dimension: HiddenDimension; key: string; name: string; accountId: number },
  now = new Date(),
): Promise<void> {
  const values = { name, account_id: accountId, since: now.toISOString() };
  await db
    .insertInto("hidden_trades")
    .values({ dimension, key, ...values })
    .onConflict((oc) => oc.columns(["dimension", "key"]).doUpdateSet(values))
    .execute();
}

/** Hides the trades up to now of all versions of an algo, on whatever instances they ran. */
export async function hideAlgo(db: Db, algo: string, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const rows = await trx.selectFrom("instance_algos").select(["id", "algo_name"]).execute();
    const own = rows.filter((r) => r.algo_name && algoKey(r.algo_name) === algoKey(algo)).map((r) => r.id);
    const { id } = await trx
      .insertInto("hidden_trades")
      .values({ dimension: "bot", key: null, name: algoBaseName(algo), account_id: null, since: now.toISOString() })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const instance_algo_id of own)
      await trx
        .insertInto("hidden_algos")
        .values({ instance_algo_id, hidden_id: id })
        .onConflict((oc) => oc.column("instance_algo_id").doUpdateSet({ hidden_id: id }))
        .execute();
    // Of an earlier time it was hidden, taken over by this one.
    await trx
      .deleteFrom("hidden_trades")
      .where("key", "is", null)
      .where("id", "not in", trx.selectFrom("hidden_algos").select("hidden_id"))
      .execute();
  });
}

/** Its name; undefined when it is not hidden. */
export async function showTrades(db: Db, id: number): Promise<string | undefined> {
  const algo = await db
    .selectFrom("hidden_algos as h")
    .innerJoin("instance_algos as a", "a.id", "h.instance_algo_id")
    .select("a.algo_name")
    .where("h.hidden_id", "=", id)
    .orderBy("a.id", "desc")
    .executeTakeFirst();
  const row = await db.deleteFrom("hidden_trades").where("id", "=", id).returning("name").executeTakeFirst();
  return row && (algo?.algo_name ? algoBaseName(algo.algo_name) : row.name);
}

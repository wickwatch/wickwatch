import { deployedConfigVersion, groupBy, type RuntimeInstance } from "@wickwatch/core";
import type { Db } from "../db";

export interface RunningAlgo {
  id: number | null;
  name: string;
}

/** Notes the algo an instance runs since `since`, if it ran another one before; null: none, it was deleted. */
export async function noteAlgo(
  db: Db,
  { accountId, instance, algo, since }: { accountId: number; instance: string; algo: RunningAlgo | null; since: Date },
): Promise<void> {
  const last = await db
    .selectFrom("instance_algos")
    .select(["algo_id", "algo_name"])
    .where("account_id", "=", accountId)
    .where("instance", "=", instance)
    .orderBy("id", "desc")
    .executeTakeFirst();
  const next = { algo_id: algo?.id ?? null, algo_name: algo?.name ?? null };
  if ((last?.algo_name ?? null) === next.algo_name && (last?.algo_id ?? null) === next.algo_id) return;
  await db
    .insertInto("instance_algos")
    .values({ account_id: accountId, instance, ...next, since: since.toISOString() })
    .execute();
}

/**
 * Notes the algos of the configurations the instances really run with, by their labels: for a deploy that failed after
 * it had replaced the instance, and a configuration migration 0034 took for applied. They count from the instance's
 * start on.
 */
export async function syncAlgos(
  db: Db,
  instances: readonly RuntimeInstance[],
  labelPrefix: string,
  now: Date,
): Promise<void> {
  const configs = await db
    .selectFrom("instance_configs as c")
    .innerJoin("instances as i", "i.id", "c.instance_id")
    .select(["i.name", "i.account_id", "c.version", "c.algo_id", "c.algo_name"])
    .execute();
  const byVersion = new Map(configs.map((c) => [JSON.stringify([c.name, c.version]), c]));
  for (const { ref, labels, startedAt } of instances) {
    const config = byVersion.get(JSON.stringify([ref, deployedConfigVersion(labelPrefix, labels)]));
    if (!config) continue;
    await noteAlgo(db, {
      accountId: config.account_id,
      instance: ref,
      algo: { id: config.algo_id, name: config.algo_name },
      since: startedAt ? new Date(startedAt) : now,
    });
  }
}

/** Looks up the algo an instance of an account ran at a time, with the `id` of its row; undefined when wickwatch had not set it up then. */
export async function loadAlgoTimes(db: Db) {
  const rows = await db.selectFrom("instance_algos").selectAll().orderBy("id").execute();
  const byInstance = groupBy(rows, (row) => JSON.stringify([row.account_id, row.instance]));
  return (accountId: number, instance: string, time: string): { id: number; name: string } | undefined => {
    const row = byInstance.get(JSON.stringify([accountId, instance]))?.findLast((r) => r.since <= time);
    return row?.algo_name ? { id: row.id, name: row.algo_name } : undefined;
  };
}

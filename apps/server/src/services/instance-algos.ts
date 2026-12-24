import { groupBy } from "@wickwatch/core";
import type { Db } from "../db";

/** Notes the algo an instance runs since `since`, if it ran another one before. */
export async function noteAlgo(
  db: Db,
  { accountId, instance, algo, since }: { accountId: number; instance: string; algo: string; since: Date },
): Promise<void> {
  const last = await db
    .selectFrom("instance_algos")
    .select("algo_name")
    .where("account_id", "=", accountId)
    .where("instance", "=", instance)
    .orderBy("id", "desc")
    .executeTakeFirst();
  if (last?.algo_name === algo) return;
  await db
    .insertInto("instance_algos")
    .values({ account_id: accountId, instance, algo_name: algo, since: since.toISOString() })
    .execute();
}

/** Looks up the algo an instance of an account ran at a time; undefined for a time before wickwatch set it up. */
export async function loadAlgoTimes(db: Db) {
  const rows = await db.selectFrom("instance_algos").selectAll().orderBy("id").execute();
  const byInstance = groupBy(rows, (row) => JSON.stringify([row.account_id, row.instance]));
  return (accountId: number, instance: string, time: string): string | undefined =>
    byInstance.get(JSON.stringify([accountId, instance]))?.findLast((row) => row.since <= time)?.algo_name;
}

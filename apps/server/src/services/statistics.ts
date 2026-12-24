import {
  buildStatistics,
  createAttributor,
  groupBy,
  readLabels,
  toIsoTime,
  type RuntimeAdapter,
  type Statistics,
  type StatisticsDeal,
} from "@wickwatch/core";
import type { AccountDirectory } from "../accounts";
import type { Db } from "../db";
import type { DealStore } from "./deal-store";
import { loadOverrides, loadRemembered } from "./overrides";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface StatisticsDeps {
  db: Db;
  accounts: AccountDirectory;
  deals: DealStore;
  runtime: RuntimeAdapter;
  brokerId: string;
  labelPrefix: string;
}

/**
 * Key figures of the stored deals, of all accounts or one; undefined if wickwatch does not know that account. The
 * broker is not asked, so it works for paused accounts, too.
 */
export async function loadStatistics(
  { db, accounts, deals: store, runtime, brokerId, labelPrefix }: StatisticsDeps,
  { days, account }: { days?: number | undefined; account?: string | undefined },
  now = new Date(),
): Promise<Statistics | undefined> {
  const entries = (await accounts.list()).filter((e) => account === undefined || e.number === account);
  if (account !== undefined && !entries.length) return undefined;
  const from = days === undefined ? undefined : new Date(now.getTime() - days * DAY_MS);
  const [instances, overrides, remembered, algoOf, loaded] = await Promise.all([
    runtime.list(),
    loadOverrides(db, brokerId),
    loadRemembered(db, brokerId),
    loadAlgos(db),
    Promise.all(
      entries.map(async (entry) => ({
        entry,
        deals: await store.read(entry.id, { ...(from ? { from } : {}) }),
        covered: await store.coverage(entry.id),
      })),
    ),
  ]);
  const attributor = createAttributor(instances, labelPrefix, overrides, remembered);
  const items = loaded.flatMap(({ entry, deals }) =>
    deals.map((deal): StatisticsDeal => {
      const instance = attributor.owner(entry.number, deal);
      return {
        deal,
        account: { number: entry.number, displayName: entry.displayName, currency: entry.currency },
        instance,
        algo: instance === undefined ? undefined : algoOf(entry.id, instance, deal.openedAt ?? deal.time),
      };
    }),
  );
  const { total, groups } = buildStatistics(items);
  const refs = new Map(
    instances.map((i) => {
      const labels = readLabels(labelPrefix, i.labels);
      return [JSON.stringify([labels.account, labels.instance ?? i.ref]), i.ref];
    }),
  );
  return {
    range: { ...(from ? { from: toIsoTime(from) } : {}), to: toIsoTime(now) },
    total,
    groups: {
      ...groups,
      instance: groups.instance.map((group) => {
        const ref = refs.get(JSON.stringify([group.account, group.name]));
        return ref === undefined ? group : { ...group, ref };
      }),
    },
    incomplete: loaded
      .filter(({ covered }) => !covered || !(covered.complete || (from && covered.from <= from)))
      .map(({ entry }) => ({ number: entry.number, displayName: entry.displayName })),
  };
}

/** The algo an instance of an account was configured with at a time; its first one for trades from before that. */
async function loadAlgos(db: Db) {
  const rows = await db
    .selectFrom("instance_configs")
    .innerJoin("instances", "instances.id", "instance_configs.instance_id")
    .select(["instances.account_id", "instances.name", "instance_configs.algo_name", "instance_configs.created_at"])
    .orderBy("instance_configs.id")
    .execute();
  const byInstance = groupBy(rows, (row) => JSON.stringify([row.account_id, row.name]));
  return (accountId: number, instance: string, time: string): string | undefined => {
    const configs = byInstance.get(JSON.stringify([accountId, instance]));
    return (configs?.findLast((c) => c.created_at <= time) ?? configs?.[0])?.algo_name;
  };
}

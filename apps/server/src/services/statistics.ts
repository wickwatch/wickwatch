import {
  botKey,
  buildStatistics,
  createAttributor,
  dealsCsv,
  readLabels,
  toIsoTime,
  type RuntimeAdapter,
  type Statistics,
  type StatisticsDeal,
} from "@wickwatch/core";
import type { AccountDirectory } from "../accounts";
import type { Db } from "../db";
import type { DealStore } from "./deal-store";
import type { GlobalPauseService } from "./global-pause";
import { loadAlgoTimes } from "./instance-algos";
import { loadOverrides, loadRemembered } from "./overrides";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Longer than a weekend, when schedules may pause the queries: then an account's newest trades count as missing. */
const BEHIND_MS = 3 * DAY_MS;

export interface StatisticsDeps {
  db: Db;
  accounts: AccountDirectory;
  deals: DealStore;
  runtime: RuntimeAdapter;
  brokerId: string;
  labelPrefix: string;
  pause: Pick<GlobalPauseService, "holds">;
}

export interface StatisticsQuery {
  days?: number | undefined;
  account?: string | undefined;
  /** Only this bot, by its botKey. */
  bot?: string | undefined;
  timeZone?: string | undefined;
}

/** The stored deals of the range with the instance and algo they belong to; undefined for an unknown account. */
async function loadDeals(
  { db, accounts, deals: store, runtime, brokerId, labelPrefix }: StatisticsDeps,
  { days, account }: StatisticsQuery,
  now: Date,
) {
  const entries = (await accounts.list()).filter((e) => account === undefined || e.number === account);
  if (account !== undefined && !entries.length) return undefined;
  const from = days === undefined ? undefined : new Date(now.getTime() - days * DAY_MS);
  const [instances, overrides, remembered, algoOf, loaded] = await Promise.all([
    runtime.list(),
    loadOverrides(db, brokerId),
    loadRemembered(db, brokerId),
    loadAlgoTimes(db),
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
  return { from, instances, loaded, items };
}

/** The accounts that miss trades of the range. */
function missingTrades(
  { from, loaded }: Pick<NonNullable<Awaited<ReturnType<typeof loadDeals>>>, "from" | "loaded">,
  pause: StatisticsDeps["pause"],
  now: Date,
): Statistics["incomplete"] {
  return loaded.flatMap(({ entry, covered }) => {
    const older = !covered || !(covered.walkedAt || (from && covered.from <= from));
    // Nothing could trade on a paused account, so its trades are complete up to the pause.
    const end = entry.paused ? Math.min(now.getTime(), Date.parse(entry.paused.since)) : now.getTime();
    const behind = covered !== undefined && end - covered.to.getTime() > BEHIND_MS;
    if (!older && !behind) return [];
    const { number, displayName } = entry;
    const until = behind ? { until: toIsoTime(covered.to) } : {};
    return [{ number, displayName, older, paused: entry.paused !== undefined || pause.holds(number), ...until }];
  });
}

/** The trades of the statistics as a CSV file, and whether some are missing; undefined if wickwatch does not know the account. */
export async function exportDeals(
  deps: StatisticsDeps,
  query: StatisticsQuery & { decimalComma: boolean },
  now = new Date(),
): Promise<{ csv: string; incomplete: boolean } | undefined> {
  const { bot, timeZone = "UTC", decimalComma } = query;
  const read = await loadDeals(deps, query, now);
  if (!read) return undefined;
  const items = bot === undefined ? read.items : read.items.filter((i) => botKey(i) === bot);
  return {
    csv: dealsCsv(items, { timeZone, decimalComma }),
    incomplete: missingTrades(read, deps.pause, now).length > 0,
  };
}

/**
 * Key figures of the stored deals, of all accounts or one; undefined if wickwatch does not know that account. The
 * broker is not asked, so it works for paused accounts, too; the runtime is, as its instances decide whose trades they are.
 */
export async function loadStatistics(
  deps: StatisticsDeps,
  query: StatisticsQuery,
  now = new Date(),
): Promise<Statistics | undefined> {
  const { labelPrefix, pause } = deps;
  const read = await loadDeals(deps, query, now);
  if (!read) return undefined;
  const { from, instances, items } = read;
  const { total, groups, bots, timeZone } = buildStatistics(items, query);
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
    bots,
    timeZone,
    incomplete: missingTrades(read, pause, now),
  };
}

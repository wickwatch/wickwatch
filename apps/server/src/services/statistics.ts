import {
  buildStatistics,
  createAttributor,
  dealsCsv,
  filterDeals,
  readLabels,
  toIsoTime,
  type RuntimeAdapter,
  type RuntimeInstance,
  type Statistics,
  type StatisticsDeal,
  type StatisticsFilters,
} from "@wickwatch/core";
import type { AccountDirectory } from "../accounts";
import type { Db } from "../db";
import type { DealStore } from "./deal-store";
import type { GlobalPauseService } from "./global-pause";
import { loadAlgoTimes } from "./instance-algos";
import { positionKey, readEntries } from "./journal";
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
  filters?: StatisticsFilters | undefined;
  timeZone?: string | undefined;
}

/**
 * The stored deals of the range with the instance and algo they belong to and what is noted on them; undefined for an unknown account. Of the
 * filters only the accounts apply here.
 */
export async function loadDeals(
  { db, accounts, deals: store, runtime, brokerId, labelPrefix }: StatisticsDeps,
  { days, filters }: StatisticsQuery,
  now: Date,
) {
  const wanted = filters?.account?.length ? filters.account : undefined;
  const known = await accounts.list();
  if (wanted?.some((number) => !known.some((e) => e.number === number))) return undefined;
  const entries = known.filter((e) => !wanted || wanted.includes(e.number));
  const from = days === undefined ? undefined : new Date(now.getTime() - days * DAY_MS);
  const [entriesOf, instances, overrides, remembered, algoOf, loaded] = await Promise.all([
    readEntries(
      db,
      entries.map((e) => e.id),
    ),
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
      const noted = entriesOf.get(positionKey(entry.id, deal.positionId));
      return {
        deal,
        account: { number: entry.number, displayName: entry.displayName, currency: entry.currency },
        instance,
        algo: instance === undefined ? undefined : algoOf(entry.id, instance, deal.openedAt ?? deal.time),
        tags: noted?.tags,
        note: noted?.note || undefined,
      };
    }),
  );
  return { from, instances, loaded, items };
}

/** Finds the instance that still exists by its account and name. */
export function instanceFinder(instances: RuntimeInstance[], labelPrefix: string) {
  const found = new Map(
    instances.map((i) => {
      const { account, instance, period } = readLabels(labelPrefix, i.labels);
      return [JSON.stringify([account, instance ?? i.ref]), { ref: i.ref, period }];
    }),
  );
  return (account: string | undefined, name: string | undefined) => found.get(JSON.stringify([account, name]));
}

/** The accounts that miss trades of the range. */
export function missingTrades(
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

/** The trades of the statistics as a CSV file, and whether some are missing; undefined if wickwatch does not know an account asked for. */
export async function exportDeals(
  deps: StatisticsDeps,
  query: StatisticsQuery & { decimalComma: boolean },
  now = new Date(),
): Promise<{ csv: string; incomplete: boolean } | undefined> {
  const { timeZone = "UTC", decimalComma } = query;
  const read = await loadDeals(deps, query, now);
  if (!read) return undefined;
  return {
    csv: dealsCsv(filterDeals(read.items, query), { timeZone, decimalComma }),
    incomplete: missingTrades(read, deps.pause, now).length > 0,
  };
}

/**
 * Key figures of the stored deals, filtered; undefined if wickwatch does not know an account asked for. The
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
  const { groups, ...rest } = buildStatistics(items, query);
  const find = instanceFinder(instances, labelPrefix);
  return {
    range: { ...(from ? { from: toIsoTime(from) } : {}), to: toIsoTime(now) },
    ...rest,
    groups: {
      ...groups,
      instance: groups.instance.map((group) => {
        const ref = find(group.account, group.name)?.ref;
        return ref === undefined ? group : { ...group, ref };
      }),
    },
    incomplete: missingTrades(read, pause, now),
  };
}

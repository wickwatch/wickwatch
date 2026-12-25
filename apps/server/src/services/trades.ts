import {
  buildStatistics,
  dealR,
  dealResult,
  dealRisk,
  filterDeals,
  round2,
  toIsoTime,
  tradeGroupStats,
  type StatisticsDeal,
  type Trade,
  type Trades,
} from "@wickwatch/core";
import { tagKey } from "@wickwatch/core/rules";
import { positionKey, readEntries } from "./journal";
import { instanceFinder, loadDeals, missingTrades, type StatisticsDeps, type StatisticsQuery } from "./statistics";

export interface TradesQuery extends StatisticsQuery {
  /** Only trades with one of these tags, in any spelling. */
  tags?: string[] | undefined;
  /** Only trades with (or without) a note. */
  withNote?: boolean | undefined;
  /** `next` of the page before. */
  before?: string | undefined;
  limit: number;
}

/** The place of a trade in the list: unlike a page number, trades that close meanwhile do not move it. */
export const TRADE_CURSOR = /^\d{4}-\d\d-\d\dT[\d:.]+Z~[^~]+~.+$/;
const placeOf = ({ deal, account }: StatisticsDeal) => [deal.time, account.number, deal.id] as const;
type Place = readonly [string, string, string];
/** By code unit, as the database sorts the times. */
const compare = (a: Place, b: Place) => {
  for (const i of [0, 1, 2] as const) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
};
function readCursor(cursor: string): Place {
  const [time = "", account = "", ...id] = cursor.split("~");
  return [time, account, id.join("~")];
}

/**
 * The closed trades the statistics count, newest first and in pages, with their notes and tags; undefined for an unknown
 * account. Like the statistics, without asking the broker.
 */
export async function loadTrades(
  deps: StatisticsDeps,
  { tags, withNote, before, limit, ...query }: TradesQuery,
  now = new Date(),
): Promise<Trades | undefined> {
  const read = await loadDeals(deps, query, now);
  if (!read) return undefined;
  const { from, instances, loaded, items } = read;
  const ids = new Map(loaded.map(({ entry }) => [entry.number, entry.id]));
  const entries = await readEntries(deps.db, [...ids.values()]);
  const entryOf = ({ account, deal }: StatisticsDeal) =>
    entries.get(positionKey(ids.get(account.number) ?? 0, deal.positionId));

  const wanted = new Set(tags?.map(tagKey));
  const matching = filterDeals(items, query)
    .filter((item) => {
      const entry = entryOf(item);
      if (withNote !== undefined && withNote !== !!entry?.note) return false;
      return !wanted.size || !!entry?.tags.some((name) => wanted.has(tagKey(name)));
    })
    .sort((a, b) => compare(placeOf(b), placeOf(a)));
  // An opening is no trade, but its commission counts in the net.
  const trades = matching.filter(({ deal }) => deal.pnl !== 0);
  const after = before === undefined ? undefined : readCursor(before);
  const rest = after ? trades.filter((item) => compare(placeOf(item), after) < 0) : trades;
  let end = Math.min(limit, rest.length);
  // Fills of one order may share time and id, and so their place: they stay on one page.
  const same = (a?: StatisticsDeal, b?: StatisticsDeal) => a && b && compare(placeOf(a), placeOf(b)) === 0;
  while (same(rest[end - 1], rest[end])) end++;
  const page = rest.slice(0, end);
  const last = page.at(-1);

  const find = instanceFinder(instances, deps.labelPrefix);
  const { bots, instances: instanceOptions, symbols, months, timeZone } = buildStatistics(items, query);
  return {
    range: { ...(from ? { from: toIsoTime(from) } : {}), to: toIsoTime(now) },
    timeZone,
    total: tradeGroupStats(matching.reverse()),
    trades: page.map((item): Trade => {
      const { deal, account, instance, algo } = item;
      const entry = entryOf(item);
      const existing = find(account.number, instance);
      const [risk, r] = [dealRisk(deal), dealR(deal)];
      return {
        ...deal,
        ...(risk !== undefined ? { risk } : {}),
        ...(r !== undefined ? { r } : {}),
        net: round2(dealResult(deal)),
        currency: account.currency,
        account: account.number,
        accountName: account.displayName,
        ...(instance !== undefined ? { instance } : {}),
        ...(existing ? { ref: existing.ref } : {}),
        ...(existing?.period !== undefined ? { period: existing.period } : {}),
        ...(algo !== undefined ? { algo } : {}),
        tags: entry?.tags ?? [],
        ...(entry?.note ? { note: entry.note } : {}),
      };
    }),
    ...(last && end < rest.length ? { next: placeOf(last).join("~") } : {}),
    bots,
    instances: instanceOptions,
    symbols,
    months,
    incomplete: missingTrades(read, deps.pause, now),
  };
}

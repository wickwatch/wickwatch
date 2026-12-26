import {
  buildStatistics,
  dealR,
  dealResult,
  dealRisk,
  filterDeals,
  round2,
  toIsoTime,
  tradeGroupStats,
  type JournalCalendar,
  type StatisticsDeal,
  type Trade,
  type Trades,
  zonedDay,
  groupBy,
} from "@wickwatch/core";
import { instanceFinder, loadDeals, missingTrades, type StatisticsDeps, type StatisticsQuery } from "./statistics";

export interface TradesQuery extends StatisticsQuery {
  /** Only trades closed on this day, e.g. "2026-12-03", in the time zone of the query. */
  day?: string | undefined;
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

/** Not by the start of the day: where the clocks go forward at midnight, there is no 00:00. */
function dayOf({ deal }: StatisticsDeal, timeZone = "UTC"): string {
  const { year, month, day } = zonedDay(new Date(deal.time), timeZone);
  return [year, month, day].map((part) => String(part).padStart(2, "0")).join("-");
}

/**
 * The closed trades the statistics count and those hidden there, newest first and in pages, with their notes and tags; undefined for an unknown
 * account. Like the statistics, without asking the broker.
 */
export async function loadTrades(
  deps: StatisticsDeps,
  { day, withNote, before, limit, ...query }: TradesQuery,
  now = new Date(),
): Promise<Trades | undefined> {
  const read = await loadDeals(deps, query, now);
  if (!read) return undefined;
  const { from, instances, items } = read;
  const matching = filterDeals(items, query)
    .filter((item) => withNote === undefined || withNote === !!item.note)
    .filter((item) => day === undefined || day === dayOf(item, query.timeZone))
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
  const { bots, instances: instanceOptions, symbols, months, tags, timeZone } = buildStatistics(items, query);
  return {
    range: { ...(from ? { from: toIsoTime(from) } : {}), to: toIsoTime(now) },
    timeZone,
    total: tradeGroupStats(matching.reverse()),
    trades: page.map((item): Trade => {
      const { deal, account, instance, algo, tags = [], note } = item;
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
        tags: [...tags],
        ...(note ? { note } : {}),
      };
    }),
    ...(last && end < rest.length ? { next: placeOf(last).join("~") } : {}),
    bots,
    instances: instanceOptions,
    symbols,
    months,
    tags,
    incomplete: missingTrades(read, deps.pause, now),
  };
}

/** Results, trades and notes per day of a month; undefined for an unknown account. */
export async function loadCalendar(
  deps: StatisticsDeps,
  {
    month,
    withNote,
    filters,
    timeZone = "UTC",
  }: Pick<TradesQuery, "filters" | "timeZone" | "withNote"> & { month: string },
): Promise<JournalCalendar | undefined> {
  const now = new Date();
  const read = await loadDeals(deps, { filters }, now);
  if (!read) return undefined;
  const matching = filterDeals(read.items, { timeZone, filters: { ...filters, month: [month] } })
    .filter((item) => withNote === undefined || withNote === !!item.note)
    .sort((a, b) => compare(placeOf(a), placeOf(b)));
  const days = [...groupBy(matching, (item) => dayOf(item, timeZone))].map(([day, own]) => {
    const { trades, money } = tradeGroupStats(own);
    return {
      day,
      trades,
      notes: own.filter(({ deal, note }) => deal.pnl !== 0 && note).length,
      money: money.map(({ currency, net }) => ({ currency, net })),
    };
  });
  return {
    month,
    timeZone,
    days: days.filter(({ trades, money }) => trades || money.some(({ net }) => net)),
    incomplete: missingTrades(read, deps.pause, now),
  };
}

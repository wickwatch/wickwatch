import { groupBy } from "./group-by";
import { algoBaseName, algoFamilyKey, tagKey, UNTAGGED } from "./rules";
import type { CurrencyStats, Deal, TradeGroup, TradeGroupStats, Statistics, StatisticsDimension } from "./schemas";
import { dealResult, dealStats, round2 } from "./stats";
import { zonedDay, zonedParts } from "./trading-day";

/** A closed deal with what the statistics group it by. */
export interface StatisticsDeal {
  deal: Deal;
  account: { number: string; displayName: string; currency: string };
  /** Name of the instance it belongs to; missing for a trade of no instance. */
  instance?: string | undefined;
  /** Name of the algo that instance ran when the trade opened, if known. */
  algo?: string | undefined;
  /** Noted on its position. */
  tags?: readonly string[] | undefined;
  note?: string | undefined;
}

/** The largest fall of the summed-up results from their high so far (or from 0), for deals in the order they closed. */
export function maxDrawdown(deals: Deal[]): number {
  let sum = 0;
  let high = 0;
  let worst = 0;
  for (const deal of deals) {
    sum += dealResult(deal);
    high = Math.max(high, sum);
    worst = Math.max(worst, high - sum);
  }
  return round2(worst);
}

/** The most wins and losses in a row, for deals in the order they closed; one that ended at 0 is passed over. */
export function longestStreaks(deals: Deal[]): { wins: number; losses: number } {
  const longest = { wins: 0, losses: 0 };
  const current = { wins: 0, losses: 0 };
  for (const deal of deals) {
    const result = dealResult(deal);
    // As in dealStats: a deal with pnl 0 is an opening, no trade.
    if (deal.pnl === 0 || result === 0) continue;
    const [same, other] = result > 0 ? (["wins", "losses"] as const) : (["losses", "wins"] as const);
    current[other] = 0;
    longest[same] = Math.max(longest[same], ++current[same]);
  }
  return longest;
}

/** Key figures of deals in the order they closed; money per currency, as amounts in different ones do not add up. */
export function tradeGroupStats(items: StatisticsDeal[]): TradeGroupStats {
  const all = dealStats(items.map((i) => i.deal));
  const streaks = longestStreaks(items.map((i) => i.deal));
  const money = [...groupBy(items, (i) => i.account.currency)].map(([currency, own]) => {
    const deals = own.map((i) => i.deal);
    const { trades, profitFactor, averageWin, averageLoss, net } = dealStats(deals);
    const stats: CurrencyStats = {
      currency,
      net,
      maxDrawdown: maxDrawdown(deals),
      ...(profitFactor !== undefined ? { profitFactor } : {}),
      ...(averageWin !== undefined ? { averageWin } : {}),
      ...(averageLoss !== undefined ? { averageLoss } : {}),
    };
    return { trades, stats };
  });
  return {
    trades: all.trades,
    wins: all.wins,
    losses: all.losses,
    ...(all.winRate !== undefined ? { winRate: all.winRate } : {}),
    ...(all.averageR !== undefined ? { averageR: all.averageR } : {}),
    ...(all.totalR !== undefined ? { totalR: all.totalR } : {}),
    ...(all.rTrades !== undefined ? { rTrades: all.rTrades } : {}),
    longestWinStreak: streaks.wins,
    longestLossStreak: streaks.losses,
    money: money.sort((a, b) => b.trades - a.trades).map((m) => m.stats),
  };
}

const key = (...parts: string[]) => JSON.stringify(parts);

/** Tells the instances apart, also those of the same name on different accounts. */
export const instanceKey = (i: Pick<StatisticsDeal, "account" | "instance">): string =>
  i.instance === undefined ? key("none") : key("instance", i.account.number, i.instance);

/** The key of the bots of an algo, the same for all its versions. */
// A name that is only a version has no family.
export const algoKey = (algo: string): string => key("algo", algoFamilyKey(algo) || algo);

/** Tells the bots apart. One whose algo is not known (set up outside wickwatch, say) counts by its instance. */
export const botKey = (i: Pick<StatisticsDeal, "account" | "instance" | "algo">): string =>
  i.instance !== undefined && i.algo ? algoKey(i.algo) : instanceKey(i);

/** The keys to keep per dimension; all of a dimension that is missing or empty. */
export type StatisticsFilters = Partial<Record<StatisticsDimension, readonly string[] | undefined>>;

export interface StatisticsOptions {
  /** IANA time zone for months, weekdays and hours. */
  timeZone?: string | undefined;
  filters?: StatisticsFilters | undefined;
}

/** Key of a trade without a known opening time, as weekday and hour. */
const UNKNOWN_OPENING = "unknown";

/** The key a trade has in each dimension but `tag`, where it can have several. */
function keysIn(timeZone: string): Record<Exclude<StatisticsDimension, "tag">, (item: StatisticsDeal) => string> {
  const byOpening =
    (read: (opened: Date) => number) =>
    ({ deal }: StatisticsDeal) =>
      deal.openedAt ? String(read(new Date(deal.openedAt))) : UNKNOWN_OPENING;
  return {
    bot: botKey,
    instance: instanceKey,
    symbol: (i) => i.deal.symbol,
    account: (i) => i.account.number,
    side: (i) => i.deal.side,
    month: ({ deal }) => {
      const { year, month } = zonedParts(new Date(deal.time), timeZone);
      return `${String(year)}-${String(month).padStart(2, "0")}`;
    },
    weekday: byOpening((opened) => zonedDay(opened, timeZone).weekday),
    hour: byOpening((opened) => zonedParts(opened, timeZone).hour),
  };
}

const tagsOf = ({ tags }: StatisticsDeal): readonly string[] => (tags?.length ? tags : [UNTAGGED]);

/** The trades that match the filters: one of the keys in each dimension that has some. */
export function filterDeals(
  items: StatisticsDeal[],
  { timeZone = "UTC", filters = {} }: StatisticsOptions = {},
): StatisticsDeal[] {
  const keys = keysIn(timeZone);
  const checks = (Object.keys(keys) as (keyof typeof keys)[]).flatMap((dimension) => {
    const wanted = new Set(filters[dimension]);
    return wanted.size ? [(item: StatisticsDeal) => wanted.has(keys[dimension](item))] : [];
  });
  if (filters.tag?.length) {
    const inOneSpelling = (tag: string) => (tag === UNTAGGED ? tag : tagKey(tag));
    const wanted = new Set(filters.tag.map(inOneSpelling));
    checks.push((item) => tagsOf(item).some((tag) => wanted.has(inOneSpelling(tag))));
  }
  return checks.length ? items.filter((item) => checks.every((check) => check(item))) : items;
}

/** The figures of the deals that match the filters, together and per group of each dimension. Pure: no I/O. */
export function buildStatistics(
  items: StatisticsDeal[],
  { timeZone = "UTC", filters }: StatisticsOptions = {},
): Pick<
  Statistics,
  "total" | "groups" | "heatmap" | "bots" | "instances" | "symbols" | "months" | "tags" | "timeZone"
> {
  const all = [...items].sort((a, b) => a.deal.time.localeCompare(b.deal.time));
  const sorted = filterDeals(all, { timeZone, filters });
  const keys = keysIn(timeZone);
  const describe: Record<
    Exclude<StatisticsDimension, "tag">,
    (last: StatisticsDeal) => Pick<TradeGroup, "name" | "account">
  > = {
    bot: ({ instance, algo, account }) => {
      if (instance === undefined) return {};
      return algo ? { name: algoBaseName(algo) } : { name: instance, account: account.number };
    },
    instance: ({ instance, account }) => (instance === undefined ? {} : { name: instance, account: account.number }),
    symbol: ({ deal }) => ({ name: deal.symbol }),
    account: ({ account }) => ({ name: account.displayName, account: account.number }),
    side: ({ deal }) => ({ name: deal.side }),
    month: (i) => ({ name: keys.month(i) }),
    weekday: (i) => opening(keys.weekday(i)),
    hour: (i) => opening(keys.hour(i)),
  };
  const opening = (name: string) => (name === UNKNOWN_OPENING ? {} : { name });
  const byKey = (dimension: StatisticsDimension, from: StatisticsDeal[]) => {
    if (dimension !== "tag") return groupBy(from, keys[dimension]);
    const tagged = groupBy(
      from.flatMap((item) => tagsOf(item).map((tag) => ({ tag, item }))),
      ({ tag }) => tag,
    );
    return new Map([...tagged].map(([tag, own]) => [tag, own.map(({ item }) => item)]));
  };
  const groups = (dimension: StatisticsDimension, from = sorted): TradeGroup[] =>
    [...byKey(dimension, from)].flatMap(([key, own]) => {
      const stats = tradeGroupStats(own);
      const last = own.at(-1);
      // Openings alone are no trades yet.
      if (!last || !stats.trades) return [];
      const named = dimension === "tag" ? (key === UNTAGGED ? {} : { name: key }) : describe[dimension](last);
      return [{ key, ...named, stats }];
    });
  const byName = <T extends { name?: string | undefined }>(list: T[]) =>
    list.sort((a, b) =>
      a.name === undefined || b.name === undefined
        ? Number(a.name === undefined) - Number(b.name === undefined)
        : a.name.localeCompare(b.name),
    );
  /** In the order of `rank`; the trades without a known opening time last. */
  const inOrder = (list: TradeGroup[], rank = (value: number) => value) => {
    const order = ({ name }: TradeGroup) => (name === undefined ? Infinity : rank(Number(name)));
    return list.sort((a, b) => order(a) - order(b));
  };
  const heatmap = [...groupBy(sorted, (i) => `${keys.weekday(i)} ${keys.hour(i)}`).values()].flatMap((own) => {
    const [first] = own;
    if (!first?.deal.openedAt) return [];
    const { trades, averageR, rTrades, money } = tradeGroupStats(own);
    const tradesIn = (currency: string) =>
      dealStats(own.filter((i) => i.account.currency === currency).map((i) => i.deal)).trades;
    if (!trades) return [];
    return [
      {
        weekday: keys.weekday(first),
        hour: keys.hour(first),
        trades,
        ...(averageR !== undefined ? { averageR } : {}),
        ...(rTrades !== undefined ? { rTrades } : {}),
        money: money.map(({ currency, net }) => ({ currency, net, trades: tradesIn(currency) })),
      },
    ];
  });
  const options = (dimension: StatisticsDimension) => groups(dimension, all).map(({ stats: _, ...rest }) => rest);
  return {
    total: tradeGroupStats(sorted),
    groups: {
      bot: groups("bot"),
      instance: groups("instance"),
      symbol: groups("symbol"),
      account: groups("account"),
      side: groups("side"),
      // In their order already, as the deals are by closing time.
      month: groups("month"),
      weekday: inOrder(groups("weekday"), (day) => (day + 6) % 7),
      hour: inOrder(groups("hour")),
      tag: byName(groups("tag")),
    },
    heatmap,
    bots: options("bot"),
    instances: options("instance"),
    symbols: options("symbol"),
    months: options("month"),
    tags: byName(options("tag")),
    timeZone,
  };
}

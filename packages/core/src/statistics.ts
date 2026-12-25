import { groupBy } from "./group-by";
import { algoBaseName, algoFamilyKey } from "./rules";
import type { CurrencyStats, Deal, TradeGroup, TradeGroupStats, Statistics } from "./schemas";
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

const instanceKey = (i: StatisticsDeal) =>
  i.instance === undefined ? key("none") : key("instance", i.account.number, i.instance);

/** Tells the bots apart. One whose algo is not known (set up outside wickwatch, say) counts by its instance. */
export const botKey = (i: StatisticsDeal): string =>
  // A name that is only a version has no family.
  i.instance !== undefined && i.algo ? key("algo", algoFamilyKey(i.algo) || i.algo) : instanceKey(i);

export interface StatisticsOptions {
  /** IANA time zone for weekdays and hours. */
  timeZone?: string | undefined;
  /** Only the trades of this bot, by its botKey. */
  bot?: string | undefined;
}

/**
 * The figures of all deals together and per bot, instance, symbol, account, and weekday and hour of the opening. Pure:
 * no I/O.
 */
export function buildStatistics(
  items: StatisticsDeal[],
  { timeZone = "UTC", bot }: StatisticsOptions = {},
): Pick<Statistics, "total" | "groups" | "bots" | "timeZone"> {
  const all = [...items].sort((a, b) => a.deal.time.localeCompare(b.deal.time));
  const sorted = bot === undefined ? all : all.filter((i) => botKey(i) === bot);
  const groups = (
    from: StatisticsDeal[],
    keyOf: (item: StatisticsDeal) => string,
    describe: (last: StatisticsDeal) => Pick<TradeGroup, "name" | "account">,
  ): TradeGroup[] =>
    [...groupBy(from, keyOf)].flatMap(([k, own]) => {
      const stats = tradeGroupStats(own);
      const last = own.at(-1);
      // Openings alone are no trades yet.
      return last && stats.trades > 0 ? [{ key: k, ...describe(last), stats }] : [];
    });
  /** By a number read from the opening time, in the order of `rank`; the trades without one last. */
  const byOpening = (read: (opened: Date) => number, rank = (value: number) => value): TradeGroup[] => {
    const nameOf = ({ deal }: StatisticsDeal) => (deal.openedAt ? String(read(new Date(deal.openedAt))) : undefined);
    const order = ({ name }: TradeGroup) => (name === undefined ? Infinity : rank(Number(name)));
    return groups(
      sorted,
      (i) => nameOf(i) ?? "unknown",
      (i) => {
        const name = nameOf(i);
        return name === undefined ? {} : { name };
      },
    ).sort((a, b) => order(a) - order(b));
  };
  const bots = (from: StatisticsDeal[]) =>
    groups(from, botKey, ({ instance, algo, account }) => {
      if (instance === undefined) return {};
      return algo ? { name: algoBaseName(algo) } : { name: instance, account: account.number };
    });
  const allBots = bots(all);
  return {
    total: tradeGroupStats(sorted),
    groups: {
      bot: bot === undefined ? allBots : bots(sorted),
      instance: groups(sorted, instanceKey, ({ instance, account }) =>
        instance === undefined ? {} : { name: instance, account: account.number },
      ),
      symbol: groups(
        sorted,
        (i) => i.deal.symbol,
        ({ deal }) => ({ name: deal.symbol }),
      ),
      account: groups(
        sorted,
        (i) => i.account.number,
        ({ account }) => ({ name: account.displayName, account: account.number }),
      ),
      weekday: byOpening(
        (opened) => zonedDay(opened, timeZone).weekday,
        (day) => (day + 6) % 7,
      ),
      hour: byOpening((opened) => zonedParts(opened, timeZone).hour),
    },
    bots: allBots.map(({ stats: _, ...rest }) => rest),
    timeZone,
  };
}

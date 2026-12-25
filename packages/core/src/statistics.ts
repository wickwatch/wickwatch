import { groupBy } from "./group-by";
import { algoBaseName, algoFamilyKey } from "./rules";
import type { CurrencyStats, Deal, TradeGroup, TradeGroupStats, Statistics } from "./schemas";
import { dealResult, dealStats, round2 } from "./stats";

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

/** Key figures of deals in the order they closed; money per currency, as amounts in different ones do not add up. */
export function tradeGroupStats(items: StatisticsDeal[]): TradeGroupStats {
  const all = dealStats(items.map((i) => i.deal));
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
    money: money.sort((a, b) => b.trades - a.trades).map((m) => m.stats),
  };
}

const key = (...parts: string[]) => JSON.stringify(parts);

/** The figures of all deals together and per bot, instance, symbol and account. Pure: no I/O. */
export function buildStatistics(items: StatisticsDeal[]): Pick<Statistics, "total" | "groups"> {
  const sorted = [...items].sort((a, b) => a.deal.time.localeCompare(b.deal.time));
  const groups = (
    keyOf: (item: StatisticsDeal) => string,
    describe: (last: StatisticsDeal) => Pick<TradeGroup, "name" | "account">,
  ): TradeGroup[] =>
    [...groupBy(sorted, keyOf)].flatMap(([k, own]) => {
      const stats = tradeGroupStats(own);
      const last = own.at(-1);
      // Openings alone are no trades yet.
      return last && stats.trades > 0 ? [{ key: k, ...describe(last), stats }] : [];
    });
  const instanceKey = (i: StatisticsDeal) =>
    i.instance === undefined ? key("none") : key("instance", i.account.number, i.instance);
  return {
    total: tradeGroupStats(sorted),
    groups: {
      // A bot whose algo is not known (set up outside wickwatch, say) counts by its instance.
      bot: groups(
        // A name that is only a version has no family.
        (i) => (i.instance !== undefined && i.algo ? key("algo", algoFamilyKey(i.algo) || i.algo) : instanceKey(i)),
        ({ instance, algo, account }) => {
          if (instance === undefined) return {};
          return algo ? { name: algoBaseName(algo) } : { name: instance, account: account.number };
        },
      ),
      instance: groups(instanceKey, ({ instance, account }) =>
        instance === undefined ? {} : { name: instance, account: account.number },
      ),
      symbol: groups(
        (i) => i.deal.symbol,
        ({ deal }) => ({ name: deal.symbol }),
      ),
      account: groups(
        (i) => i.account.number,
        ({ account }) => ({ name: account.displayName, account: account.number }),
      ),
    },
  };
}

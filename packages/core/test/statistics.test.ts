import { describe, expect, it } from "vitest";
import { buildStatistics, maxDrawdown, tradeGroupStats, type Deal, type StatisticsDeal } from "../src";
import { algoBaseName } from "../src/rules";

const USD = { number: "1", displayName: "Main", currency: "USD" };
const EUR = { number: "2", displayName: "Second", currency: "EUR" };
let time = 0;
/** Each deal closes a minute after the one before. */
const deal = (pnl: number, extra: Partial<Deal> = {}): Deal => ({
  id: String(++time),
  positionId: String(time),
  symbol: "GER40",
  side: "buy",
  volume: 1,
  price: 100 + pnl,
  pnl,
  time: new Date(Date.UTC(2026, 9, 1, 0, time)).toISOString(),
  ...extra,
});
const item = (pnl: number, values: Partial<StatisticsDeal> = {}, extra: Partial<Deal> = {}): StatisticsDeal => ({
  deal: deal(pnl, extra),
  account: USD,
  instance: "alpha",
  ...values,
});

describe("maxDrawdown", () => {
  it("is the largest fall from a high, also one from the start, with costs", () => {
    expect(maxDrawdown([])).toBe(0);
    expect(maxDrawdown([deal(10), deal(20)])).toBe(0);
    expect(maxDrawdown([deal(-30), deal(100), deal(-20)])).toBe(30);
    expect(maxDrawdown([deal(100), deal(-40), deal(10), deal(-30, { commission: -5 }), deal(200), deal(-50)])).toBe(65);
  });
});

describe("tradeGroupStats", () => {
  it("never adds up amounts of different currencies, but counts and R of all trades", () => {
    const risk = { entryPrice: 100, initialStopLoss: 90 };
    const stats = tradeGroupStats([
      item(20, {}, risk),
      item(-10, {}, risk),
      item(5),
      item(-10, { account: EUR }, risk),
    ]);
    expect(stats).toEqual({
      trades: 4,
      wins: 2,
      losses: 2,
      winRate: 0.5,
      averageR: 0,
      totalR: 0,
      rTrades: 3,
      money: [
        { currency: "USD", net: 15, maxDrawdown: 10, profitFactor: 2.5, averageWin: 12.5, averageLoss: -10 },
        { currency: "EUR", net: -10, maxDrawdown: 10, profitFactor: 0, averageLoss: -10 },
      ],
    });
  });
});

describe("buildStatistics", () => {
  it("groups by bot over versions and instances, by instance per account, symbol and account", () => {
    const { total, groups } = buildStatistics([
      item(1, { algo: "Sample-Bot-v4.1" }),
      item(2, { instance: "beta", algo: "Sample-Bot-v4.2" }),
      item(3, { account: EUR, algo: "Sample-Bot-v4.2" }, { symbol: "US30" }),
      item(4, { instance: "own" }),
      item(5, { instance: undefined }),
    ]);
    const summary = (list: typeof groups.bot) => list.map((g) => [g.name, g.account, g.stats.trades]);
    expect(total.trades).toBe(5);
    expect(summary(groups.bot)).toEqual([
      ["Sample-Bot", undefined, 3],
      ["own", "1", 1],
      [undefined, undefined, 1],
    ]);
    expect(summary(groups.instance)).toEqual([
      ["alpha", "1", 1],
      ["beta", "1", 1],
      ["alpha", "2", 1],
      ["own", "1", 1],
      [undefined, undefined, 1],
    ]);
    expect(summary(groups.symbol)).toEqual([
      ["GER40", undefined, 4],
      ["US30", undefined, 1],
    ]);
    expect(summary(groups.account)).toEqual([
      ["Main", "1", 4],
      ["Second", "2", 1],
    ]);
    for (const list of Object.values(groups)) expect(new Set(list.map((g) => g.key)).size).toBe(list.length);
  });

  it("keeps bots apart whose names are only a version", () => {
    const { groups } = buildStatistics([item(1, { algo: "v1" }), item(2, { algo: "v2" })]);
    expect(groups.bot.map((g) => g.name)).toEqual(["v1", "v2"]);
  });

  it("orders by closing time for the drawdown, and leaves out groups with openings only", () => {
    const [first, second, third] = [item(50), item(-80), item(40)];
    const opening = item(0, { instance: "new" }, { commission: -1 });
    const { groups } = buildStatistics([third, second, opening, first]);
    expect(groups.instance.map((g) => g.name)).toEqual(["alpha"]);
    expect(groups.instance[0]?.stats.money[0]?.maxDrawdown).toBe(80);
  });
});

describe("algoBaseName", () => {
  it("drops the version only", () => {
    expect(["Sample-Bot-v4.2", "Bot_2.0", "NAS_100", "v1"].map(algoBaseName)).toEqual([
      "Sample-Bot",
      "Bot",
      "NAS_100",
      "v1",
    ]);
  });
});

import { describe, expect, it } from "vitest";
import {
  botKey,
  buildStatistics,
  dealsCsv,
  filterDeals,
  longestStreaks,
  maxDrawdown,
  tradeGroupStats,
  type Deal,
  type StatisticsDeal,
  type StatisticsFilters,
} from "../src";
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

describe("longestStreaks", () => {
  it("counts wins and losses in a row after costs, passing over openings and trades that ended at 0", () => {
    expect(longestStreaks([])).toEqual({ wins: 0, losses: 0 });
    const costly = deal(3, { commission: -5 });
    // As floating-point numbers these add up to a little less than 0.
    const even = deal(0.3, { commission: -0.1, swap: -0.2 });
    const opening = deal(0, { commission: -1 });
    expect(longestStreaks([deal(1), deal(1), even, deal(1), deal(-1), costly, opening, deal(1)])).toEqual({
      wins: 3,
      losses: 2,
    });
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
      longestWinStreak: 1,
      longestLossStreak: 1,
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

  it("groups by weekday and hour of the opening in the time zone, over a change to summer time", () => {
    const opened = (openedAt: string) => item(1, {}, { openedAt });
    const items = [
      // Sunday 23:30 UTC is Monday 00:30 in Berlin in winter, and 01:30 in summer.
      opened("2026-03-22T23:30:00.000Z"),
      opened("2026-03-29T23:30:00.000Z"),
      opened("2026-10-04T10:00:00.000Z"),
      item(1),
    ];
    const names = (timeZone?: string) => {
      const { groups } = buildStatistics(items, { timeZone });
      return [groups.weekday, groups.hour].map((list) => list.map((g) => [g.name, g.stats.trades]));
    };
    expect(names("Europe/Berlin")).toEqual([
      [
        ["1", 2],
        ["0", 1],
        [undefined, 1],
      ],
      [
        ["0", 1],
        ["1", 1],
        ["12", 1],
        [undefined, 1],
      ],
    ]);
    expect(names()[0]).toEqual([
      ["0", 3],
      [undefined, 1],
    ]);
  });

  it("groups by the month of the closing in the time zone, oldest first over the turn of the year", () => {
    const closed = (time: string, openedAt: string) => item(1, {}, { time, openedAt });
    const items = [
      closed("2027-01-04T10:00:00.000Z", "2026-12-30T10:00:00.000Z"),
      // Already January in Berlin.
      closed("2026-12-31T23:30:00.000Z", "2026-12-31T10:00:00.000Z"),
      closed("2026-09-30T10:00:00.000Z", "2026-09-30T09:00:00.000Z"),
    ];
    const names = (timeZone?: string) =>
      buildStatistics(items, { timeZone }).groups.month.map((g) => [g.name, g.stats.trades]);
    expect(names("Europe/Berlin")).toEqual([
      ["2026-09", 1],
      ["2027-01", 2],
    ]);
    expect(names()).toEqual([
      ["2026-09", 1],
      ["2026-12", 1],
      ["2027-01", 1],
    ]);
    const { total, months } = buildStatistics(items, { filters: { month: ["2026-12"] } });
    expect(total.trades).toBe(1);
    expect(months.map((m) => m.key)).toEqual(["2026-09", "2026-12", "2027-01"]);
  });

  it("covers one bot only when asked, and still names all there is to filter by", () => {
    const one = item(1, { algo: "Sample-v1" });
    const items = [one, item(2, { algo: "Sample-v2" }), item(3, { instance: "own" })];
    const { total, groups, bots, instances, symbols } = buildStatistics(items, { filters: { bot: [botKey(one)] } });
    expect(total.trades).toBe(2);
    expect(groups.bot.map((g) => g.name)).toEqual(["Sample"]);
    expect(groups.instance.map((g) => g.name)).toEqual(["alpha"]);
    expect(bots.map((b) => b.name)).toEqual(["Sample", "own"]);
    expect(instances.map((i) => i.name)).toEqual(["alpha", "own"]);
    expect(symbols).toEqual([{ key: "GER40", name: "GER40" }]);
  });

  it("combines filters: any value within a dimension, all dimensions together", () => {
    // Monday 23:30 UTC is Tuesday 01:30 in Berlin.
    const tuesday = { openedAt: "2026-10-05T23:30:00.000Z" };
    const items = [
      item(1, {}, { ...tuesday, symbol: "NAS100" }),
      item(2, { account: EUR }, { ...tuesday, symbol: "USTEC", side: "sell" }),
      item(3, {}, { ...tuesday, symbol: "US30" }),
      item(4, {}, { symbol: "NAS100" }),
      item(5, {}, { openedAt: "2026-10-05T10:00:00.000Z", symbol: "NAS100" }),
    ];
    const results = (filters: StatisticsFilters) =>
      filterDeals(items, { timeZone: "Europe/Berlin", filters }).map((i) => i.deal.pnl);
    expect(results({})).toEqual([1, 2, 3, 4, 5]);
    expect(results({ symbol: [], side: undefined })).toEqual([1, 2, 3, 4, 5]);
    expect(results({ symbol: ["NAS100", "USTEC"], weekday: ["2"] })).toEqual([1, 2]);
    expect(results({ weekday: ["2"], hour: ["1"], side: ["buy"] })).toEqual([1, 3]);
    expect(results({ weekday: ["unknown"] })).toEqual([4]);
    expect(results({ account: ["2"], symbol: ["US30"] })).toEqual([]);
    expect(buildStatistics(items).groups.side.map((g) => [g.name, g.stats.trades])).toEqual([
      ["buy", 4],
      ["sell", 1],
    ]);
  });

  it("crosses weekday and hour, without trades of unknown opening and openings alone", () => {
    const at = (openedAt: string) => ({ openedAt });
    const { heatmap } = buildStatistics(
      [
        item(5, {}, { ...at("2026-10-05T23:30:00.000Z"), entryPrice: 100, initialStopLoss: 95 }),
        item(-2, { account: EUR }, at("2026-10-12T23:10:00.000Z")),
        item(3, {}, at("2026-10-05T10:00:00.000Z")),
        item(0, {}, { ...at("2026-10-07T10:00:00.000Z"), commission: -1 }),
        item(9),
      ],
      { timeZone: "Europe/Berlin" },
    );
    expect(heatmap).toEqual([
      {
        weekday: "2",
        hour: "1",
        trades: 2,
        averageR: 1,
        rTrades: 1,
        money: [
          { currency: "USD", net: 5, trades: 1 },
          { currency: "EUR", net: -2, trades: 1 },
        ],
      },
      { weekday: "1", hour: "12", trades: 1, money: [{ currency: "USD", net: 3, trades: 1 }] },
    ]);
  });

  it("finds each group again by its key as a filter", () => {
    const items = [
      item(1, { algo: "Sample-v1" }, { openedAt: "2026-10-05T10:00:00.000Z" }),
      item(-2, { instance: undefined }, { symbol: "US30", side: "sell" }),
      item(3, { account: EUR }),
    ];
    for (const [dimension, list] of Object.entries(buildStatistics(items).groups))
      for (const { key, stats } of list)
        expect(buildStatistics(items, { filters: { [dimension]: [key] } }).total).toEqual(stats);
  });

  it("orders by closing time for the drawdown, and leaves out groups with openings only", () => {
    const [first, second, third] = [item(50), item(-80), item(40)];
    const opening = item(0, { instance: "new" }, { commission: -1 });
    const { groups } = buildStatistics([third, second, opening, first]);
    expect(groups.instance.map((g) => g.name)).toEqual(["alpha"]);
    expect(groups.instance[0]?.stats.money[0]?.maxDrawdown).toBe(80);
  });
});

describe("tags", () => {
  const items = [
    item(10, { tags: ["News", "Late"] }),
    item(-4, { tags: ["Late"] }, { symbol: "US30" }),
    item(1),
    item(2, { tags: [] }),
  ];

  it("count a trade in the group of each, and those without in one of their own", () => {
    const { groups, total, tags } = buildStatistics(items);
    expect(groups.tag.map((g) => [g.key, g.name, g.stats.trades, g.stats.money[0]?.net])).toEqual([
      ["Late", "Late", 2, 6],
      ["News", "News", 1, 10],
      [",", undefined, 2, 3],
    ]);
    expect(total.trades).toBe(4);
    expect(tags).toEqual([{ key: "Late", name: "Late" }, { key: "News", name: "News" }, { key: "," }]);
  });

  it("filter in any spelling, by any of several, and together with other filters", () => {
    const nets = (tag: string[], symbol?: string[]) =>
      filterDeals(items, { filters: { tag, symbol } }).map((i) => i.deal.pnl);
    expect(nets(["NEWS"])).toEqual([10]);
    expect(nets(["news", ","])).toEqual([10, 1, 2]);
    expect(nets(["late"], ["US30"])).toEqual([-4]);
    expect(nets([" "])).toEqual([]);
  });
});

describe("dealsCsv", () => {
  const trade = item(
    10.5,
    { algo: "Sample; Bot" },
    {
      id: "d1",
      positionId: "p1",
      commission: -0.2,
      swap: -0.1,
      entryPrice: 100,
      initialStopLoss: 90,
      openedAt: "2026-10-01T06:00:00.000Z",
      time: "2026-10-01T08:15:30.000Z",
      label: '=HYPERLINK("x")',
    },
  );
  const lines = (csv: string) =>
    csv
      .replace(/^\uFEFF/, "")
      .trimEnd()
      .split("\r\n");

  it("writes times in the zone and numbers for the locale, and never a formula", () => {
    const [head, line, ...more] = lines(dealsCsv([trade, item(0)], { timeZone: "Europe/Berlin", decimalComma: true }));
    expect(head).toMatch(/^closed_at;opened_at;time_zone;/);
    expect(line).toBe(
      '2026-10-01 10:15:30;2026-10-01 08:00:00;Europe/Berlin;1;Main;alpha;"Sample; Bot";GER40;buy;1;100;90;110,5;' +
        `10,5;-0,2;-0,1;10,2;USD;1,02;"'=HYPERLINK(""x"")";p1;d1;;`,
    );
    // An opening without costs changes nothing.
    expect(more).toEqual([]);
    expect(lines(dealsCsv([trade], { timeZone: "UTC" }))[1]).toContain(',"Sample; Bot",GER40,buy,1,100,90,110.5,');
  });

  it("defuses a formula after any separator, for a spreadsheet that splits at another one", () => {
    const label = (value: string) =>
      lines(dealsCsv([item(1, {}, { label: value })], { timeZone: "UTC" }))[1]!.split(",USD,")[1]!;
    expect(label("x;=1+1;y")).toContain(`"x;'=1+1;y"`);
    expect(label('x, "=1+1')).toContain(`"x, ""'=1+1"`);
    expect(label("\n=1+1;y")).toContain(`"\n'=1+1;y"`);
    expect(label("\t=1+1")).toContain("\t'=1+1");
    expect(label("my-bot+1")).toContain(",my-bot+1,");
  });

  it("has the tags and the note, also defused", () => {
    const noted = item(1, { tags: ["Late", "News"], note: '-1R\n=SUM("a")' });
    const [head, ...rest] = lines(dealsCsv([noted], { timeZone: "UTC" }));
    expect(head).toMatch(/,tags,note$/);
    expect(rest.join("\r\n")).toMatch(/,"Late, News","'-1R\n'=SUM\(""a""\)"$/);
  });

  it("adds up to the net of the statistics, costs of openings included", () => {
    const items = [trade, item(-4), item(0, {}, { commission: -1 })];
    const [head = "", ...rest] = lines(dealsCsv(items, { timeZone: "UTC" })).map((l) => l.replace(/"[^"]*"/g, "x"));
    const net = head.split(",").indexOf("net");
    const sum = rest.reduce((total, l) => total + Number(l.split(",")[net]), 0);
    expect(sum).toBeCloseTo(buildStatistics(items).total.money[0]!.net);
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

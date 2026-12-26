import { describe, expect, it } from "vitest";
import {
  buildExposure,
  buildLabels,
  overrideKey,
  type AccountSnapshot,
  type ChallengeEvaluation,
  type OverviewInput,
  type Position,
} from "../src";

const time = new Date("2026-12-28T12:00:00.000Z");
/** One lot makes 10 per point: 5 points in profit are 50 for a lot. */
const position = (id: string, extra: Partial<Position> = {}): Position => ({
  id,
  symbol: "US30",
  side: "buy",
  volume: 1,
  entry: 100,
  price: 105,
  sl: 90,
  pnl: 50,
  label: "alpha",
  openedAt: "2026-12-28T10:00:00.000Z",
  ...extra,
});
const account = (number: string, positions: Position[], extra: Partial<AccountSnapshot> = {}): AccountSnapshot => ({
  number,
  displayName: `Account ${number}`,
  currency: "USD",
  data: { stats: { balance: 10_000, equity: 10_000, time: time.toISOString() }, positions, dealsToday: [] },
  ...extra,
});
const exposure = (accounts: AccountSnapshot[], extra: Partial<OverviewInput> = {}) =>
  buildExposure({ time, labelPrefix: "ww", instances: [], lastLogs: new Map(), accounts, ...extra });
const risks = (positions: Position[]) => exposure([account("1", positions)]).positions.map((p) => p.risk ?? p.unknown);

describe("buildExposure", () => {
  it("measures from the current price to the current stop, not the initial one", () => {
    // 15 points to the stop, 10 each.
    expect(risks([position("a")])).toEqual([150]);
    expect(risks([position("a", { sl: 103, initialStopLoss: 90 })])).toEqual([20]);
    expect(risks([position("a", { side: "sell", price: 95, sl: 110 })])).toEqual([150]);
    // Beyond its stop already.
    expect(risks([position("a", { price: 85, pnl: -150 })])).toEqual([0]);
  });

  it("values the price move without the costs in the P&L", () => {
    expect(risks([position("a", { pnl: 44, commission: -4, swap: -2 })])).toEqual([150]);
    expect(risks([position("a", { pnl: 40, grossPnl: 50, commission: -4 })])).toEqual([150]);
  });

  it("values a position at its entry price by another one in the symbol, else leaves it unknown", () => {
    const fresh = position("b", { volume: 2, entry: 105, pnl: 0 });
    expect(risks([position("a"), fresh])).toEqual([150, 300]);
    expect(risks([position("a", { symbol: "GER40" }), fresh])).toEqual([150, "value"]);
    // A P&L of a few cents would value the move far off.
    expect(risks([position("a", { price: 100.004, pnl: 0.04 })])).toEqual(["value"]);
    expect(risks([position("a", { price: undefined } as object)])).toEqual(["value"]);
  });

  it("counts positions without a stop as unknown, not as no risk", () => {
    const [summary] = exposure([account("1", [position("a"), position("b", { sl: undefined } as object)])]).accounts;
    expect(summary).toMatchObject({ positions: 2, risk: 150, riskPct: 1.5, unknown: 1 });
  });

  it("sums up per market and side across accounts, by currency and never offset", () => {
    const { markets } = exposure([
      account("1", [position("a"), position("b", { side: "sell", price: 95, sl: 110 })]),
      account("2", [position("a"), position("c", { symbol: "GER40", sl: undefined } as object)]),
      account("3", [position("a", { sl: 95 })], { currency: "EUR" }),
    ]);
    expect(markets).toEqual([
      {
        name: "US30",
        joined: false,
        symbols: ["US30"],
        buy: {
          positions: 3,
          accounts: 3,
          unknown: 0,
          risk: [
            { currency: "USD", amount: 300 },
            { currency: "EUR", amount: 100 },
          ],
        },
        sell: { positions: 1, accounts: 1, unknown: 0, risk: [{ currency: "USD", amount: 150 }] },
      },
      { name: "GER40", joined: false, symbols: ["GER40"], buy: { positions: 1, accounts: 1, unknown: 1, risk: [] } },
    ]);
  });

  it("adds up the symbols of a market, valued apart, and not one that only has its name", () => {
    const accounts = [
      account("1", [position("a", { symbol: "US30.cash" })]),
      // Ten times the value per point.
      account("2", [position("a", { symbol: "DJ30", pnl: 500 }), position("b")]),
    ];
    const marketOf = new Map([
      ["US30.cash", "US30"],
      ["DJ30", "US30"],
      ["GER40", "DAX"],
    ]);
    const { markets } = buildExposure(
      { time, labelPrefix: "ww", instances: [], lastLogs: new Map(), accounts },
      marketOf,
    );
    expect(markets.map((m) => [m.name, m.joined, m.symbols, m.buy?.accounts, m.buy?.risk])).toEqual([
      ["US30", true, ["DJ30", "US30.cash"], 2, [{ currency: "USD", amount: 1650 }]],
      ["US30", false, ["US30"], 1, [{ currency: "USD", amount: 150 }]],
    ]);
  });

  it("compares the risk with what is left until each loss limit", () => {
    const rule = { status: "ok", value: 1, limit: 5, usage: 0.2, unit: "percent" } as const;
    const challenge: ChallengeEvaluation = {
      name: "Phase 1",
      day: 1,
      status: "running",
      tradingDayStart: "2026-12-27T23:00:00.000Z",
      rules: [
        { ...rule, id: "profitTarget" },
        { ...rule, id: "dailyLoss", left: 149.99 },
        { ...rule, id: "maxLoss", left: 150, approximate: true },
      ],
    };
    expect(exposure([account("1", [position("a")], { challenge })]).accounts[0]?.limits).toEqual([
      { rule: "dailyLoss", left: 149.99, exceeded: true },
      { rule: "maxLoss", left: 150, exceeded: false, approximate: true },
    ]);
  });

  it("names the instance of a position, and the accounts whose positions are not known", () => {
    const labels = buildLabels("ww", { instance: "alpha", account: "1", symbol: "US30", period: "M5" });
    const { positions, accounts, missing } = exposure(
      [
        account("1", [position("a"), position("b", { symbol: "GER40", label: "other" })]),
        account("2", []),
        account("3", [], { pausedSince: "2026-12-27T12:00:00.000Z" }),
        { number: "4", displayName: "Down", error: "timeout" },
      ],
      {
        instances: [{ ref: "ww-alpha", labels, status: "running", restartCount: 0 }],
        // Taken from the bot by hand.
        overrides: new Map([[overrideKey("1", "b"), null]]),
      },
    );
    expect(positions.map((p) => [p.instance, p.ref])).toEqual([
      ["alpha", "ww-alpha"],
      [undefined, undefined],
    ]);
    expect(accounts.map((a) => a.number)).toEqual(["1"]);
    expect(missing).toEqual([
      { number: "3", displayName: "Account 3", reason: "account_paused" },
      { number: "4", displayName: "Down", reason: "timeout" },
    ]);
  });
});

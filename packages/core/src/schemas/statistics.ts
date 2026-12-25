import Type from "typebox";
import { IsoTime } from "./common";
import { DealStats } from "./instance";

/** What the figures are grouped by. `bot` is an algo in all its versions, on whatever instances it ran. */
export const StatisticsDimension = Type.Union([
  Type.Literal("bot"),
  Type.Literal("instance"),
  Type.Literal("symbol"),
  Type.Literal("account"),
]);
export type StatisticsDimension = Type.Static<typeof StatisticsDimension>;

/** Money figures of the trades in one currency; amounts in different currencies are never added up. */
export const CurrencyStats = Type.Object({
  currency: Type.String(),
  ...Type.Pick(DealStats, ["profitFactor", "averageWin", "averageLoss", "net"]).properties,
  /** The largest fall of the realised result from a high, in the order the trades closed; 0 or more. */
  maxDrawdown: Type.Number({ minimum: 0 }),
});
export type CurrencyStats = Type.Static<typeof CurrencyStats>;

/** Key figures of a group of closed trades. */
export const TradeGroupStats = Type.Object({
  ...Type.Pick(DealStats, ["trades", "wins", "losses", "winRate", "averageR", "totalR", "rTrades"]).properties,
  /** One entry per account currency, the one with the most trades first; empty without trades. */
  money: Type.Array(CurrencyStats),
});
export type TradeGroupStats = Type.Static<typeof TradeGroupStats>;

export const TradeGroup = Type.Object({
  /** Unique within its dimension. */
  key: Type.String(),
  /** Missing for the trades of no instance (manual ones, unclear ones), in the dimensions `bot` and `instance`. */
  name: Type.Optional(Type.String()),
  /** The account number, for `instance` and `account`, and a `bot` that counts by its instance. */
  account: Type.Optional(Type.String()),
  /** Runtime ref of an instance that still exists, for a link to its page. */
  ref: Type.Optional(Type.String()),
  stats: TradeGroupStats,
});
export type TradeGroup = Type.Static<typeof TradeGroup>;

export const Statistics = Type.Object({
  /** `from` is missing when all trades were asked for. */
  range: Type.Object({ from: Type.Optional(IsoTime), to: IsoTime }),
  /** Over all trades of the range. */
  total: TradeGroupStats,
  groups: Type.Object({
    bot: Type.Array(TradeGroup),
    instance: Type.Array(TradeGroup),
    symbol: Type.Array(TradeGroup),
    account: Type.Array(TradeGroup),
  }),
  /** The accounts asked for that miss trades of the range. */
  incomplete: Type.Array(
    Type.Object({
      number: Type.String(),
      displayName: Type.String(),
      /** Older trades are not loaded yet, e.g. of a paused account. */
      older: Type.Boolean(),
      /** The broker is not asked right now, as the account or wickwatch is paused; the gap may be older. */
      paused: Type.Boolean(),
      /** Set when the broker was not asked for days: trades since then are missing. */
      until: Type.Optional(IsoTime),
    }),
  ),
});
export type Statistics = Type.Static<typeof Statistics>;

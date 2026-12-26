import Type from "typebox";
import { IsoTime } from "./common";
import { DealStats } from "./instance";

/**
 * What the figures are grouped and filtered by. `bot` is an algo in all its versions, on whatever instances it ran;
 * `side` is the direction of the position; `month` is the one the trades closed in, as their result counts then;
 * `weekday` and `hour` are those they were opened in; `tag` is what people noted, and a trade with several counts for each.
 */
export const StatisticsDimension = Type.Union([
  Type.Literal("bot"),
  Type.Literal("instance"),
  Type.Literal("symbol"),
  Type.Literal("account"),
  Type.Literal("side"),
  Type.Literal("month"),
  Type.Literal("weekday"),
  Type.Literal("hour"),
  Type.Literal("tag"),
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
  /**
   * The most wins and losses in a row, in the order the trades closed; one that ended at 0, or before
   * costs at 0 (no trade in any of these figures), is passed over.
   */
  longestWinStreak: Type.Integer({ minimum: 0 }),
  longestLossStreak: Type.Integer({ minimum: 0 }),
  /** One entry per account currency, the one with the most trades first; empty without trades. */
  money: Type.Array(CurrencyStats),
});
export type TradeGroupStats = Type.Static<typeof TradeGroupStats>;

export const TradeGroup = Type.Object({
  /** Unique within its dimension; filters take it. */
  key: Type.String(),
  /**
   * A `month` is a year and month, e.g. "2026-12". A `weekday` is a number, "0" for Sunday, and so is an `hour`, "0" to
   * "23". Missing for the trades of no instance (manual ones, unclear ones) in `bot` and `instance`, and for those without
   * a known opening time in `weekday` and `hour`, and those without a tag in `tag` (`key` ",").
   */
  name: Type.Optional(Type.String()),
  /** The account number, for `instance` and `account`, and a `bot` that counts by its instance. */
  account: Type.Optional(Type.String()),
  /** Runtime ref of an instance that still exists, for a link to its page. */
  ref: Type.Optional(Type.String()),
  /** Set for an `instance` that was deleted, and a `bot` no instance runs any more: these can be hidden. */
  gone: Type.Optional(Type.Boolean()),
  stats: TradeGroupStats,
});
export type TradeGroup = Type.Static<typeof TradeGroup>;

export const StatisticsOption = Type.Pick(TradeGroup, ["key", "name", "account"]);
export type StatisticsOption = Type.Static<typeof StatisticsOption>;

/** Whether an instance is hidden, or a bot on whatever instances it ran. */
export const HiddenDimension = Type.Union([Type.Literal("bot"), Type.Literal("instance")]);
export type HiddenDimension = Type.Static<typeof HiddenDimension>;

/** A deleted instance or a bot no instance runs any more that is left out of the statistics. */
export const HiddenTrades = Type.Object({
  id: Type.Integer(),
  dimension: HiddenDimension,
  /** Of the instance or bot; several, with commas, when its versions were filed under different names since. */
  name: Type.String(),
  /** The account number, for an instance and a bot that counts by its instance. */
  account: Type.Optional(Type.String()),
  /** Its trades opened before then are hidden; later ones are of a new one with its name. */
  since: IsoTime,
  /** Set when there is an instance of that name, or one runs the bot, again: it cannot be hidden again once shown. */
  inUse: Type.Optional(Type.Boolean()),
});
export type HiddenTrades = Type.Static<typeof HiddenTrades>;

/** The trades opened on one weekday in one hour. */
export const HeatmapCell = Type.Object({
  /** As the keys of `weekday` and `hour`. */
  weekday: Type.String(),
  hour: Type.String(),
  /** `rTrades`: those `averageR` is from. */
  ...Type.Pick(TradeGroupStats, ["trades", "averageR", "rTrades"]).properties,
  /** As in TradeGroupStats, with the trades each net is from. */
  money: Type.Array(
    Type.Object({
      ...Type.Pick(CurrencyStats, ["currency", "net"]).properties,
      trades: Type.Integer({ minimum: 0 }),
    }),
  ),
});
export type HeatmapCell = Type.Static<typeof HeatmapCell>;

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
    /** Named "buy" and "sell". */
    side: Type.Array(TradeGroup),
    /** Oldest first; the range may begin within the first one. */
    month: Type.Array(TradeGroup),
    /** From Monday on. */
    weekday: Type.Array(TradeGroup),
    hour: Type.Array(TradeGroup),
    /** By name, those without a tag last. A trade is in the group of each of its tags, so they do not add up to the total. */
    tag: Type.Array(TradeGroup),
  }),
  /** Weekday by hour, only those with trades and in no order; trades without a known opening time are not in it. */
  heatmap: Type.Array(HeatmapCell),
  /** What to filter by: the bots, instances, symbols, months (oldest first) and tags with trades in the range and accounts, whatever else is filtered. */
  bots: Type.Array(StatisticsOption),
  instances: Type.Array(StatisticsOption),
  symbols: Type.Array(StatisticsOption),
  months: Type.Array(StatisticsOption),
  tags: Type.Array(StatisticsOption),
  /** The time zone of `month`, `weekday` and `hour`. */
  timeZone: Type.String(),
  /** What is left out of all figures and options, by name. */
  hidden: Type.Array(HiddenTrades),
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

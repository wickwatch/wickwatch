import Type from "typebox";
import { InstancePause } from "./schedule";
import { AdapterErrorCode } from "../errors";
import { Candle, MarketHours, PendingOrder, Position } from "./broker";
import { Capabilities } from "./capabilities";
import { ChallengeEvaluation } from "./challenge";
import { IsoTime } from "./common";
import { InstanceStatus, LogLine } from "./runtime";

// Views for the overview screen, derived from adapter data by buildOverview().

export const AccountState = Type.Union([
  Type.Literal("running"),
  Type.Literal("attention"),
  Type.Literal("stopped"),
  Type.Literal("idle"),
  Type.Literal("error"),
  /** The user paused the account: wickwatch does not ask the broker about it (see `pausedSince`). */
  Type.Literal("paused"),
]);
export type AccountState = Type.Static<typeof AccountState>;

export const AlgoCrashes = Type.Object({
  count: Type.Integer({ minimum: 1 }),
  /** Time and log line of the latest one. */
  lastAt: IsoTime,
  lastText: Type.String(),
});
export type AlgoCrashes = Type.Static<typeof AlgoCrashes>;

/** The latest sign of life a bot logged (`WW-ALIVE`, see docs/BOT-CONTRACT.md). */
export const AliveSign = Type.Object({
  at: IsoTime,
  /** Seconds until the next one at the latest, while the market is open. */
  every: Type.Number({ exclusiveMinimum: 0 }),
  /** When the broker connection was lost since then; no bars arrive meanwhile. Missing: never. */
  offline: Type.Optional(Type.Array(Type.Object({ from: IsoTime, to: IsoTime }))),
});
export type AliveSign = Type.Static<typeof AliveSign>;

/** What an instance's log says beyond its runtime status; collected by the server. */
export interface InstanceLogState {
  connectionLostSince?: IsoTime;
  crashes?: AlgoCrashes;
  alive?: AliveSign;
}

export const InstanceSummary = Type.Object({
  ref: Type.String(),
  name: Type.String(),
  account: Type.Optional(Type.String()),
  symbol: Type.Optional(Type.String()),
  period: Type.Optional(Type.String()),
  status: InstanceStatus,
  startedAt: Type.Optional(IsoTime),
  restartCount: Type.Integer({ minimum: 0 }),
  /** Missing while the broker could not be asked about its account (error, pause). */
  openPositions: Type.Optional(Type.Integer({ minimum: 0 })),
  /** Realised P&L since the start of the day plus open P&L, in the account currency; missing like `openPositions`. */
  dayPnl: Type.Optional(Type.Number()),
  lastLog: Type.Optional(LogLine),
  /** The instance runs but logged that its broker connection is lost, at this time. */
  connectionLostSince: Type.Optional(IsoTime),
  /** Errors the algo threw since the instance started, while it kept running. */
  crashes: Type.Optional(AlgoCrashes),
  /** The bot's latest sign of life since the instance started; missing for bots that log none. */
  alive: Type.Optional(AliveSign),
  /** The instance runs, but its bot gave no sign of life since this last one although it should have. */
  silentSince: Type.Optional(IsoTime),
  /** Stopped on purpose through wickwatch (stop, emergency stop, loss guard); its being stopped is no alert. */
  stoppedByUser: Type.Optional(Type.Boolean()),
  /** It was to be stopped at this time (stop, emergency stop, loss guard, schedule), but still runs. */
  stopFailedSince: Type.Optional(IsoTime),
  /** Stopped by its schedule (weekend, holiday, news) and started again when the pause ends. */
  paused: Type.Optional(InstancePause),
  /** When its symbol can be traded; missing while unknown or when the broker adapter cannot tell. */
  marketHours: Type.Optional(MarketHours),
});
export type InstanceSummary = Type.Static<typeof InstanceSummary>;

export const AccountSummary = Type.Object({
  number: Type.String(),
  displayName: Type.String(),
  broker: Type.Optional(Type.String()),
  currency: Type.Optional(Type.String()),
  credentialLabel: Type.Optional(Type.String()),
  state: AccountState,
  /** Set when the broker could not be queried; the numbers below are then missing. */
  error: Type.Optional(AdapterErrorCode),
  /**
   * The time the numbers below (or the error) are from, when well before the overview's time: the broker did not
   * answer in time and its last answer is shown.
   */
  asOf: Type.Optional(IsoTime),
  /**
   * Set while the user paused the account: wickwatch does not ask the broker about it, and balance and equity are those
   * from when it was paused. Ends by itself once a bot runs on the account.
   */
  pausedSince: Type.Optional(IsoTime),
  balance: Type.Optional(Type.Number()),
  equity: Type.Optional(Type.Number()),
  dayPnl: Type.Optional(Type.Number()),
  openPositions: Type.Optional(Type.Integer({ minimum: 0 })),
  /** Present when the broker supports pending orders and could be queried. */
  pendingOrders: Type.Optional(Type.Integer({ minimum: 0 })),
  instances: Type.Object({ total: Type.Integer({ minimum: 0 }), running: Type.Integer({ minimum: 0 }) }),
  /** Present when the account has a challenge profile and the broker could be queried. */
  challenge: Type.Optional(ChallengeEvaluation),
});
export type AccountSummary = Type.Static<typeof AccountSummary>;

export const AlertCode = Type.Union([
  Type.Literal("instance_error"),
  Type.Literal("instance_stopped"),
  Type.Literal("instance_disconnected"),
  Type.Literal("instance_crashed"),
  /** It still runs although it was stopped; wickwatch goes on trying. */
  Type.Literal("instance_stop_failed"),
  Type.Literal("instance_silent"),
  /** A log rule of the instance's algo restarted or stopped it, failed to, or held back (daily limit, open position). */
  Type.Literal("instance_log_rule_restarted"),
  Type.Literal("instance_log_rule_stopped"),
  Type.Literal("instance_log_rule_failed"),
  Type.Literal("instance_log_rule_limit"),
  Type.Literal("instance_log_rule_open_position"),
  /** A silent instance was restarted, could not be, or was left alone (daily limit, open position). */
  Type.Literal("instance_silence_restarted"),
  Type.Literal("instance_silence_failed"),
  Type.Literal("instance_silence_limit"),
  Type.Literal("instance_silence_open_position"),
  Type.Literal("account_error"),
  Type.Literal("challenge_breached"),
  Type.Literal("challenge_limit"),
  /** No executed trade for a while: the firm closes inactive accounts (rule `inactivity`). */
  Type.Literal("challenge_inactive"),
  /** More is lost if every stop is hit than is left until a loss limit of the challenge. */
  Type.Literal("account_open_risk"),
  Type.Literal("challenge_passed"),
  Type.Literal("challenge_guard"),
  /** The server clock is off (subject "host"); bots, trading days and daily resets depend on it. */
  Type.Literal("host_clock"),
  /** A newer stable version of the platform image (subject "platform") or of wickwatch (subject "wickwatch"). */
  Type.Literal("platform_update"),
  Type.Literal("wickwatch_update"),
  /** A holiday calendar that schedules use has no days for the coming year. */
  Type.Literal("holiday_calendar_ending"),
  Type.Literal("attribution_ambiguous"),
  Type.Literal("attribution_invalid"),
]);
export type AlertCode = Type.Static<typeof AlertCode>;

/** `code` and `params` map to an i18n message; `subject` is the instance name or account number. */
export const Alert = Type.Object({
  level: Type.Union([Type.Literal("error"), Type.Literal("warning"), Type.Literal("info")]),
  code: AlertCode,
  subject: Type.String(),
  params: Type.Record(Type.String(), Type.Union([Type.String(), Type.Number()])),
});
export type Alert = Type.Static<typeof Alert>;

/**
 * wickwatch is paused as a whole: the bots it stopped stay stopped and it asks no broker (trading actions such as the
 * emergency stop still go through). `until` ends it by itself; without it, it lasts until it is resumed.
 */
export const GlobalPause = Type.Object({
  since: IsoTime,
  until: Type.Optional(IsoTime),
  /** Who paused it: a user name or an API token's name. */
  by: Type.Optional(Type.String()),
});
export type GlobalPause = Type.Static<typeof GlobalPause>;

export const Overview = Type.Object({
  time: IsoTime,
  /** Set while wickwatch is paused. */
  pause: Type.Optional(GlobalPause),
  accounts: Type.Array(AccountSummary),
  instances: Type.Array(InstanceSummary),
  alerts: Type.Array(Alert),
});
export type Overview = Type.Static<typeof Overview>;

/**
 * `instance` names the instance a trade belongs to; missing for manual trades and unclear ones. `manual` marks a trade
 * attributed by hand (to an instance or to none) instead of by the rules.
 */
export const Attributed = Type.Object({
  instance: Type.Optional(Type.String()),
  manual: Type.Optional(Type.Boolean()),
});
export type Attributed = Type.Static<typeof Attributed>;
/** An open position with its current result in multiples of the risk at its initial stop, like TradeDeal. */
export const TradePosition = Type.Object({ ...Position.properties, r: Type.Optional(Type.Number()) });
export type TradePosition = Type.Static<typeof TradePosition>;
export const AccountPosition = Type.Object({ ...TradePosition.properties, ...Attributed.properties });
export type AccountPosition = Type.Static<typeof AccountPosition>;
/** Orders carry no position id, so no override applies to them and they have no `manual`. */
export const AccountOrder = Type.Object({ ...PendingOrder.properties, instance: Type.Optional(Type.String()) });
export type AccountOrder = Type.Static<typeof AccountOrder>;

/**
 * Something that changed on an open position, whoever did it (the bot, a trailing stop, by hand): its stop loss or
 * take profit, its volume in lots (a partial close, or more added) or with that its entry price. `from` or `to`
 * missing: no stop loss or take profit was set. `at` is when wickwatch noticed, up to a poll after the change itself.
 */
export const PositionChange = Type.Object({
  at: IsoTime,
  field: Type.Union([Type.Literal("volume"), Type.Literal("entry"), Type.Literal("sl"), Type.Literal("tp")]),
  from: Type.Optional(Type.Number()),
  to: Type.Optional(Type.Number()),
});
export type PositionChange = Type.Static<typeof PositionChange>;

/** Stop loss and take profit of a position from `at` on, as wickwatch saw them; unset while none was set. */
export const PositionLevels = Type.Object({
  at: IsoTime,
  sl: Type.Optional(Type.Number()),
  tp: Type.Optional(Type.Number()),
});
export type PositionLevels = Type.Static<typeof PositionLevels>;

/** The candles around one trade and the stops it had over its life, for the chart in its details. */
export const TradeChart = Type.Object({
  /** The period of the candles: the one asked for, or a longer one when the trade is too long for it. */
  period: Type.String(),
  /** Oldest first. */
  candles: Type.Array(Candle),
  /** Oldest first; empty when wickwatch never saw the position open. */
  levels: Type.Array(PositionLevels),
});
export type TradeChart = Type.Static<typeof TradeChart>;

/** One account with its instances and all its open positions and pending orders, built by buildAccountDetail(). */
export const AccountDetail = Type.Object({
  time: IsoTime,
  account: AccountSummary,
  instances: Type.Array(InstanceSummary),
  positions: Type.Array(AccountPosition),
  pendingOrders: Type.Array(AccountOrder),
  alerts: Type.Array(Alert),
});
export type AccountDetail = Type.Static<typeof AccountDetail>;

export const EmergencyStopReport = Type.Object({
  stoppedInstances: Type.Array(Type.String()),
  /** Instances that could not be stopped; positions are closed anyway. */
  failedInstances: Type.Array(Type.String()),
  closed: Type.Integer({ minimum: 0 }),
  cancelled: Type.Integer({ minimum: 0 }),
});
export type EmergencyStopReport = Type.Static<typeof EmergencyStopReport>;

export const SystemInfo = Type.Object({
  version: Type.String(),
  defaultLocale: Type.String(),
  labelPrefix: Type.String(),
  adapters: Type.Object({ runtime: Type.String(), broker: Type.String(), config: Type.String() }),
  /** The UI hides features the broker adapter does not support. */
  capabilities: Capabilities,
  /** Timeframes offered by the broker adapter, if it knows them. */
  periods: Type.Optional(Type.Array(Type.String())),
  /** The period a new instance is set up with, if the broker adapter has one. */
  defaultPeriod: Type.Optional(Type.String()),
  /** File extensions of algo files for upload, e.g. `algo`. */
  algoFormats: Type.Array(Type.String()),
  /** File extensions of parameter files for upload and download, e.g. `cbotset`. */
  parameterFormats: Type.Array(Type.String()),
  /** Source code of this version, linked in the footer. */
  sourceUrl: Type.String(),
  /** Where to support the project; missing when the operator switched it off. */
  supportUrl: Type.Optional(Type.String()),
  /** Whether the read-only MCP endpoint at <base>/mcp is on (`MCP`). */
  mcp: Type.Boolean(),
  /** Only users with 2FA may create API tokens (`API_TOKENS_REQUIRE_2FA`). */
  apiTokensRequire2fa: Type.Boolean(),
  /** Whether schedules can pause around news: a calendar is set (`NEWS_CALENDAR_URL`). */
  newsCalendar: Type.Boolean(),
  /** Whether the broker adapter has candles: trade details then show a chart. */
  charts: Type.Boolean(),
});
export type SystemInfo = Type.Static<typeof SystemInfo>;

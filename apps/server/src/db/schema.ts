import type { LogRuleEvent, Side, SilenceSettings } from "@wickwatch/core";
import type { Generated } from "kysely";

// Table types for Kysely. Timestamps are ISO 8601 strings in UTC.

export type Role = "admin" | "viewer";

export interface UsersTable {
  id: Generated<number>;
  username: string;
  password_hash: string;
  /** Encrypted with the master key; null until 2FA is set up. */
  totp_secret: string | null;
  totp_last_counter: number | null;
  role: Role;
  created_at: string;
  updated_at: string;
}

export interface CredentialsTable {
  id: Generated<number>;
  label: string;
  login: string;
  /** Encrypted with the master key; never logged. */
  secret: string;
  created_at: string;
  updated_at: string;
}

export interface AccountsTable {
  id: Generated<number>;
  /** Id of the broker adapter that serves this account. */
  adapter: string;
  number: string;
  broker: string;
  currency: string;
  display_name: string;
  credential_id: number | null;
  /** IANA time zone for daily resets and display, e.g. Europe/Berlin. */
  timezone: string | null;
  /** Set while the user paused the account: wickwatch does not ask the broker about it. */
  paused_since: string | null;
  /** JSON `{ stats, deals }`: its stats when paused and the deals of the days still running then, shown meanwhile. */
  paused_stats: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionsTable {
  /** SHA-256 (hex) of the token in the cookie. */
  id: string;
  user_id: number;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  /** 1 for "stay logged in": longer lifetime, no idle timeout. */
  remember: Generated<number>;
  /** Of the login request, cut to 200 characters; names the device in the list of sessions. */
  user_agent: string | null;
}

export interface ApiTokensTable {
  id: Generated<number>;
  name: string;
  /** SHA-256 (hex) of the token; the token itself is shown only once, when it is created. */
  hash: string;
  /** The first characters of the token, to recognise it. */
  prefix: string;
  role: Role;
  /** Requests with the token act as this user, with at most the token's role. */
  user_id: number;
  created_at: string;
  /** Null: does not expire. */
  expires_at: string | null;
  last_used_at: string | null;
}

export interface AuditLogTable {
  id: Generated<number>;
  time: string;
  user_id: number | null;
  action: string;
  target: string | null;
  /** JSON object with action-specific details; never secrets. */
  details: string | null;
  /** The API token the action came through (id and name at that time); null for the web app and wickwatch itself. */
  api_token_id: number | null;
  api_token: string | null;
}

export interface ChallengeProfilesTable {
  account_id: number;
  template_id: string | null;
  /** ChallengeProfile as JSON. */
  profile: string;
  /** YYYY-MM-DD: trading days are marked completely from this day on (services/poller.ts); null before the first run. */
  trading_days_from: string | null;
  created_at: string;
  updated_at: string;
}

export interface DailyStatsTable {
  account_id: number;
  /** YYYY-MM-DD, local date of the trading-day reset. */
  day: string;
  start_balance: number | null;
  start_equity: number | null;
  min_equity: number | null;
  max_equity: number | null;
  first_sample_at: string | null;
  last_sample_at: string | null;
  /** 1 when at least one trade closed that day. */
  traded: Generated<number>;
}

/** The instance the rules gave a position when wickwatch first saw it open. */
export interface AttributionRememberedTable {
  account_id: number;
  position_id: string;
  instance: string;
  created_at: string;
}

export interface AttributionOverridesTable {
  account_id: number;
  position_id: string;
  /** Instance name, or null: the position belongs to no instance (e.g. a manual trade). */
  instance: string | null;
  user_id: number | null;
  created_at: string;
}

export interface AlgosTable {
  id: Generated<number>;
  name: string;
  version: string;
  sha256: string;
  /** Relative to ALGOS_DIR. */
  file_path: string;
  size: number;
  build_time: string | null;
  full_access: number;
  /** AlgoMetadata as JSON. */
  metadata: string;
  /** Reader that produced `metadata`, "<adapter>:<version>"; null for algos stored before it was recorded. */
  metadata_reader: string | null;
  uploaded_by: number | null;
  uploaded_at: string;
}

export interface InstancesTable {
  id: Generated<number>;
  name: string;
  account_id: number;
  created_by: number | null;
  created_at: string;
  /** 1 while the instance is meant to run (started through wickwatch, or seen running). */
  should_run: Generated<number>;
  /** 1 while it is stopped on purpose through wickwatch, so its stop raises no alert. */
  stopped_by_user: Generated<number>;
  /** Start of the pause the scheduler last handled (ISO), so it stops the instance once per pause. */
  schedule_window: string | null;
  /** End of the pause while the scheduler holds the instance stopped; only those are started again. */
  paused_until: string | null;
  /** Why it is paused, comma-separated PauseReasons. */
  pause_reasons: string | null;
  /** 1 when the log rules of its algo do not apply to it. */
  log_rules_off: Generated<number>;
  /** What happens when it gives no sign of life any more. */
  on_silence: Generated<SilenceSettings["reaction"]>;
  /** 1 when a silent instance is restarted also with an open position. */
  on_silence_with_position: Generated<number>;
  /** Image it was last deployed on; null before (it then keeps the one it runs on, else the platform's). */
  image: string | null;
  /** 1 while the global pause holds it stopped; resuming starts exactly these again. */
  held_by_pause: Generated<number>;
  /** Since when it is to be stopped, until it was seen down; null when no stop is under way. */
  stop_pending: string | null;
}

/** Settings changed in the dashboard, by key, e.g. `platform_image`. */
export interface SettingsTable {
  key: string;
  value: string;
  updated_at: string;
}

/** What a log rule did to an instance, for its cooldown, daily limit and alert. */
export interface LogRuleActionsTable {
  id: Generated<number>;
  instance_id: number;
  /** The rule across saves: its action and pattern (services/log-rules.ts ruleKey), or SILENCE_RULE. */
  rule: string;
  /** Shown in the alert; empty for SILENCE_RULE. */
  pattern: string;
  variant: LogRuleEvent["variant"];
  at: string;
}

/** Which schedules pause an instance; it is paused while any of them pauses. */
export interface InstanceSchedulesTable {
  instance_id: number;
  schedule_id: number;
}

/** Exchange holidays (services/holiday-calendars.ts). */
export interface HolidayCalendarsTable {
  id: Generated<number>;
  /** The id in its file (templates/holidays); null for one of the user's own. */
  file_id: string | null;
  name: string;
  /** HolidayDay[] as JSON, in order. */
  days: string;
  /** The file's days last taken over, as JSON. */
  file_days: Generated<string>;
}

export interface SchedulesTable {
  id: Generated<number>;
  name: string;
  /** ScheduleRules as JSON. */
  rules: string;
  created_by: number | null;
  created_at: string;
  updated_by: number | null;
  updated_at: string;
}

/** The economic calendar (NEWS_CALENDAR_URL), as last fetched. */
export interface NewsEventsTable {
  id: Generated<number>;
  time: string;
  currency: string;
  impact: string;
  title: string;
}

export interface InstanceConfigsTable {
  id: Generated<number>;
  instance_id: number;
  version: number;
  algo_id: number | null;
  algo_name: string;
  algo_version: string;
  symbol: string;
  period: string;
  /** ParameterValues as JSON. */
  parameters: string;
  attribution: string;
  order_label: string | null;
  comment: string | null;
  created_by: number | null;
  created_at: string;
}

export interface ParameterTemplatesTable {
  id: Generated<number>;
  algo_name: string;
  name: string;
  /** ParameterValues as JSON, encrypted with the master key. */
  parameters: string;
  /** ParameterTemplateSource as JSON. */
  source: string | null;
  created_by: number | null;
  created_at: string;
  updated_by: number | null;
  updated_at: string;
}

/** Settings of an algo by its name, for all its versions. */
export interface AlgoSettingsTable {
  algo_name: string;
  /** The parameter holding the account size the algo calculates with; checked against the account's. */
  account_size_parameter: string | null;
  /** The parameter holding the risk per trade in percent of the algo's capital, for the risk preview. */
  risk_parameter: string | null;
  /** LogRule[] as JSON; null without rules. */
  log_rules: string | null;
  updated_by: number | null;
  updated_at: string;
}

/** An alert sent to ALERT_WEBHOOK_URL that has not been resolved yet. */
export interface DailySummariesTable {
  /** YYYY-MM-DD in DAILY_SUMMARY_TIMEZONE. */
  day: string;
  sent_at: string;
}

/** The last trading hours the broker named for a symbol on an account. */
export interface MarketHoursTable {
  account_id: number;
  symbol: string;
  /** JSON of `MarketHours`. */
  hours: string;
  fetched_at: string;
}

export interface NotifiedAlertsTable {
  /** `<code>:<subject>` */
  key: string;
  level: string;
  code: string;
  subject: string;
  /** JSON of the alert params. */
  params: string;
  raised_at: string;
}

/** The loss guard's action for an account and trading day. */
export interface GuardTripsTable {
  account_id: number;
  /** Trading day of the challenge profile, YYYY-MM-DD. */
  day: string;
  /** `dailyLoss` or `maxLoss`. */
  rule: string;
  /** Share of the limit used when it acted, 0..1+. */
  usage: number;
  /** 1 when the emergency stop went through; 0 is retried on the next check. */
  ok: number;
  at: string;
}

/** Note of a trade; its row stays when the note and tags are taken away, so `revision` never starts again. */
export interface JournalEntriesTable {
  account_id: number;
  position_id: string;
  note: string;
  revision: number;
  updated_by: number | null;
  updated_at: string;
}

export interface JournalTagsTable {
  id: Generated<number>;
  /** `tagKey()` of the name: how spellings of the same tag are found. */
  key: string;
  name: string;
}

export interface JournalEntryTagsTable {
  account_id: number;
  position_id: string;
  tag_id: number;
}

/** What can change on an open position, as seen over time; a row per first sight and per change. */
export interface PositionHistoryTable {
  id: Generated<number>;
  account_id: number;
  /** The broker's position id; unique per account only. */
  position_id: string;
  /** In lots. */
  volume: number;
  entry: number;
  sl: number | null;
  tp: number | null;
  /** When wickwatch saw these values first, not when the broker set them. */
  at: string;
}

/** A closed deal as the broker named it (services/deal-store.ts); kept forever, also when the broker forgets it. */
export interface DealsTable {
  account_id: number;
  /** The broker's id; several fills of one order may share it. */
  deal_id: string;
  time: string;
  /** Counts the deals of the same id and time, from 0. */
  fill: number;
  position_id: string;
  symbol: string;
  side: Side;
  /** In lots. */
  volume: number;
  price: number;
  /** Before commission and swap, in the account currency. */
  pnl: number;
  commission: number | null;
  swap: number | null;
  label: string | null;
  entry_price: number | null;
  initial_stop_loss: number | null;
  opened_at: string | null;
}

/** The time for which all deals of an account are stored, without a gap. */
export interface DealCoverageTable {
  account_id: number;
  covered_from: string;
  covered_to: string;
  /** When the older history was last read to its start; null before. Read again now and then, see deal-history.ts. */
  walked_at: string | null;
}

/** From when on an instance ran an algo version; a row per change, kept when the instance is deleted. */
export interface InstanceAlgosTable {
  id: Generated<number>;
  account_id: number;
  /** Instance name. */
  instance: string;
  algo_id: number | null;
  /** Null from when the instance was deleted. */
  algo_name: string | null;
  since: string;
}

/** The market a symbol belongs to; symbols without one have no row. */
export interface MarketSymbolsTable {
  symbol: string;
  market: string;
}

/** A deleted instance or bot left out of the statistics: its trades opened before `since`. */
export interface HiddenTradesTable {
  id: Generated<number>;
  dimension: "bot" | "instance";
  /** `instanceKey()`; null for a bot of a known algo, which has `hidden_algos`. */
  key: string | null;
  name: string;
  /** Null for a bot of a known algo. */
  account_id: number | null;
  since: string;
}

/** What instances ran of a hidden bot. */
export interface HiddenAlgosTable {
  instance_algo_id: number;
  hidden_id: number;
}

export interface Database {
  users: UsersTable;
  credentials: CredentialsTable;
  accounts: AccountsTable;
  audit_log: AuditLogTable;
  sessions: SessionsTable;
  api_tokens: ApiTokensTable;
  challenge_profiles: ChallengeProfilesTable;
  daily_stats: DailyStatsTable;
  attribution_overrides: AttributionOverridesTable;
  attribution_remembered: AttributionRememberedTable;
  algos: AlgosTable;
  instances: InstancesTable;
  instance_configs: InstanceConfigsTable;
  parameter_templates: ParameterTemplatesTable;
  algo_settings: AlgoSettingsTable;
  notified_alerts: NotifiedAlertsTable;
  market_hours: MarketHoursTable;
  daily_summaries: DailySummariesTable;
  guard_trips: GuardTripsTable;
  position_history: PositionHistoryTable;
  journal_entries: JournalEntriesTable;
  journal_tags: JournalTagsTable;
  journal_entry_tags: JournalEntryTagsTable;
  deals: DealsTable;
  instance_algos: InstanceAlgosTable;
  deal_coverage: DealCoverageTable;
  schedules: SchedulesTable;
  holiday_calendars: HolidayCalendarsTable;
  instance_schedules: InstanceSchedulesTable;
  news_events: NewsEventsTable;
  log_rule_actions: LogRuleActionsTable;
  settings: SettingsTable;
  market_symbols: MarketSymbolsTable;
  hidden_algos: HiddenAlgosTable;
  hidden_trades: HiddenTradesTable;
}

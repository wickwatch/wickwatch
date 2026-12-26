import type { AdapterErrorCode } from "./errors";
import { createAttributor, type AttributionOverrides, type Attributor, type TradeItem } from "./attribution";
import { readLabels } from "./labels";
import { mayTrade } from "./operations";
import { openRisk, withPositionR, withRisk } from "./risk";
import type {
  AccountDeal,
  AccountDetail,
  Attributed,
  AccountStats,
  AccountSummary,
  Alert,
  ChallengeEvaluation,
  Deal,
  InstanceSummary,
  InstanceLogState,
  InstancePause,
  LogLine,
  Overview,
  PendingOrder,
  Position,
  RuntimeInstance,
} from "./schemas";
import { accountFailed, isAlertOnlyRule, shownPause } from "./rules";
import { toIsoTime } from "./schemas";
import { dealResult, round2 } from "./stats";

export interface AccountSnapshot {
  number: string;
  displayName: string;
  credentialLabel?: string;
  broker?: string;
  currency?: string;
  /** Broker data; missing when the query failed. `pendingOrders` only when the broker supports them. */
  data?: { stats: AccountStats; positions: Position[]; dealsToday: Deal[]; pendingOrders?: PendingOrder[] };
  error?: AdapterErrorCode;
  challenge?: ChallengeEvaluation;
  /** The loss guard stopped the account in the current trading day. */
  guardTripped?: { at: string; rule: string };
  /** When `data` or `error` was asked, if well before the overview's time: the broker had not answered in time. */
  asOf?: string;
  /** Set while the user paused the account; `data` then holds the stats from when it was paused. */
  pausedSince?: string;
}

export interface OverviewInput {
  time: Date;
  labelPrefix: string;
  instances: RuntimeInstance[];
  lastLogs: ReadonlyMap<string, LogLine>;
  /** What each instance's log says (lost connection, crashes), by runtime ref. */
  logStates?: ReadonlyMap<string, InstanceLogState>;
  accounts: AccountSnapshot[];
  /** Manual attribution per position, see attribution.ts. */
  overrides?: AttributionOverrides;
  /** Owners remembered when positions were first seen open, see attribution.ts. */
  remembered?: ReadonlyMap<string, string>;
  /** Measured offset of the server clock (ms), when the server checks it. */
  clockOffsetMs?: number;
  /** Newer stable versions than those in use, when the server checks for them. */
  updates?: Updates;
  /** Holiday calendars in use without days in `year`, the current or coming one. */
  endingCalendars?: { name: string; year: number }[];
  /** Runtime refs of instances stopped on purpose through wickwatch. */
  stoppedByUser?: ReadonlySet<string>;
  /** Since when instances are to be stopped that were not seen down yet, by runtime ref. */
  stopPending?: ReadonlyMap<string, string>;
  /** Instances their schedule holds stopped, by runtime ref. */
  paused?: ReadonlyMap<string, InstancePause>;
  /** What a log rule last did to an instance, within the last CRASH_ALERT_MS, by runtime ref. */
  logRuleEvents?: ReadonlyMap<string, LogRuleEvent>;
}

/** A version in use (`current`) and the newest stable one there is (`latest`), as version tags, e.g. `5.10.6`. */
export interface Update {
  current: string;
  latest: string;
}

export interface Updates {
  /** The platform image new instances run on (`BrokerAdapter.image()`). */
  platform?: Update;
  wickwatch?: Update;
}

/**
 * A log rule's action on an instance: `restarted` or `stopped`; `failed` when that did not work; `limit` when its
 * daily limit held it back; `open_position` when the instance had an open position and the rule leaves those alone.
 * With `silence` it was not a rule but the restart of an instance without a sign of life (SilenceSettings).
 */
export interface LogRuleEvent {
  variant: "restarted" | "stopped" | "failed" | "limit" | "open_position";
  pattern: string;
  at: string;
  /** Restarts and stops by this rule on this instance today (UTC). */
  count: number;
  silence?: true;
}

const sum = (values: number[]) => round2(values.reduce((a, b) => a + b, 0));

/** Positions are overridden by their id; deals carry `positionId` themselves. */
export const positionItem = (p: Position): TradeItem => ({ label: p.label, symbol: p.symbol, positionId: p.id });
/** Pending orders have no position yet, so no manual override applies to them. */
export const orderItem = (o: PendingOrder): TradeItem => ({ label: o.label, symbol: o.symbol });
/** Oldest first. */
export const byTime = (a: Deal, b: Deal) => a.time.localeCompare(b.time);

/** One instance with its positions and today's P&L; shared by the overview and the detail view. */
export function summarizeInstance(
  instance: RuntimeInstance,
  labelPrefix: string,
  broker: { positions: Position[]; dealsToday: Deal[] } | undefined,
  lastLog: LogLine | undefined,
  attributor: Attributor,
  logState: InstanceLogState = {},
): InstanceSummary {
  const labels = readLabels(labelPrefix, instance.labels);
  const name = labels.instance ?? instance.ref;
  const owns = (item: TradeItem) => labels.account !== undefined && attributor.owner(labels.account, item) === name;
  const positions = broker?.positions.filter((p) => owns(positionItem(p))) ?? [];
  const deals = broker?.dealsToday.filter(owns) ?? [];
  return {
    ref: instance.ref,
    name,
    status: instance.status,
    restartCount: instance.restartCount,
    // Unknown without the broker's answer, not none.
    ...(broker
      ? { openPositions: positions.length, dayPnl: sum([...deals.map(dealResult), ...positions.map((p) => p.pnl)]) }
      : {}),
    ...(labels.account ? { account: labels.account } : {}),
    ...(labels.symbol ? { symbol: labels.symbol } : {}),
    ...(labels.period ? { period: labels.period } : {}),
    ...(instance.startedAt ? { startedAt: instance.startedAt } : {}),
    ...(lastLog ? { lastLog } : {}),
    // A stopped instance has no connection to lose.
    ...(logState.connectionLostSince && instance.status === "running"
      ? { connectionLostSince: logState.connectionLostSince }
      : {}),
    ...(logState.crashes ? { crashes: logState.crashes } : {}),
    ...(logState.alive && instance.status === "running" ? { alive: logState.alive } : {}),
  };
}

/** Combines runtime and broker data into the overview. Pure: no I/O. */
export function buildOverview(input: OverviewInput): Overview {
  return overviewWith(input, createAttributor(input.instances, input.labelPrefix, input.overrides, input.remembered));
}

function overviewWith(input: OverviewInput, attributor: Attributor): Overview {
  const byNumber = new Map(input.accounts.map((a) => [a.number, a]));

  const instances = input.instances.map((instance) => {
    const account = readLabels(input.labelPrefix, instance.labels).account;
    const data = account ? byNumber.get(account)?.data : undefined;
    const summary = summarizeInstance(
      instance,
      input.labelPrefix,
      data,
      input.lastLogs.get(instance.ref),
      attributor,
      input.logStates?.get(instance.ref),
    );
    const byUser = input.stoppedByUser?.has(instance.ref) ?? false;
    // A stop on purpose is no crash, whatever exit code the bot ends with (the cTrader CLI ends with 1).
    const stopFailed = stopFailedSince(instance, input.stopPending?.get(instance.ref), input.time);
    const status = byUser && summary.status === "error" && !stopFailed ? "stopped" : summary.status;
    const paused = stopFailed ? undefined : shownPause(status, input.paused?.get(instance.ref));
    return {
      ...summary,
      status,
      ...(byUser ? { stoppedByUser: true } : {}),
      ...(stopFailed ? { stopFailedSince: stopFailed } : {}),
      ...(paused ? { paused } : {}),
    };
  });

  const accounts = input.accounts.map((account): AccountSummary => {
    const own = instances.filter((i) => i.account === account.number);
    const running = own.filter((i) => i.status === "running").length;
    const { data } = account;
    return {
      number: account.number,
      displayName: account.displayName,
      state: accountState(account, own.length, running),
      ...(data ? { openPositions: data.positions.length } : {}),
      ...(data?.pendingOrders ? { pendingOrders: data.pendingOrders.length } : {}),
      instances: { total: own.length, running },
      ...(account.credentialLabel ? { credentialLabel: account.credentialLabel } : {}),
      ...(account.broker ? { broker: account.broker } : {}),
      ...(account.currency ? { currency: account.currency } : {}),
      ...(account.error ? { error: account.error } : {}),
      ...(account.asOf ? { asOf: account.asOf } : {}),
      ...(account.pausedSince ? { pausedSince: account.pausedSince } : {}),
      ...(account.challenge ? { challenge: account.challenge } : {}),
      ...(data
        ? {
            balance: data.stats.balance,
            equity: data.stats.equity,
            dayPnl: sum([...data.dealsToday.map(dealResult), ...data.positions.map((p) => p.pnl)]),
          }
        : {}),
    };
  });

  return {
    time: toIsoTime(input.time),
    accounts,
    instances,
    alerts: alerts(instances, input, attributor),
  };
}

/**
 * One account for its own page: its summary and instances as in the overview, plus every open position and pending
 * order with the instance it belongs to (same attribution as everywhere). Undefined if the account is not in `input`.
 */
export function buildAccountDetail(input: OverviewInput, number: string): AccountDetail | undefined {
  const attributor = createAttributor(input.instances, input.labelPrefix, input.overrides, input.remembered);
  const overview = overviewWith(input, attributor);
  const account = overview.accounts.find((a) => a.number === number);
  if (!account) return undefined;
  const data = input.accounts.find((a) => a.number === number)?.data;
  const instances = overview.instances.filter((i) => i.account === number);
  const names = new Set([number, ...instances.map((i) => i.name)]);
  return {
    time: overview.time,
    account,
    instances,
    positions: (data?.positions ?? []).map((p) => attributed(attributor, number, withPositionR(p), positionItem(p))),
    pendingOrders: (data?.pendingOrders ?? []).map((o) => attributed(attributor, number, o, orderItem(o))),
    alerts: overview.alerts.filter((a) => names.has(a.subject)),
  };
}

/**
 * The deals of one account, oldest first, each with the instance it belongs to (same attribution as everywhere):
 * for the account page, where also the trades of no instance show and can be attributed by hand.
 */
export function attributeDeals(
  input: Pick<OverviewInput, "instances" | "labelPrefix" | "overrides" | "remembered">,
  number: string,
  deals: Deal[],
): AccountDeal[] {
  const attributor = createAttributor(input.instances, input.labelPrefix, input.overrides, input.remembered);
  // Without a balance: risk and R, as on the instance page, but no risk in %.
  return withRisk(deals, deals, undefined)
    .map((d) => attributed(attributor, number, d, d))
    .sort(byTime);
}

function attributed<T extends object>(
  attributor: Attributor,
  account: string,
  item: T,
  trade: TradeItem,
): T & Attributed {
  const instance = attributor.owner(account, trade);
  return {
    ...item,
    ...(instance ? { instance } : {}),
    ...(attributor.isManual(account, trade) ? { manual: true } : {}),
  };
}

function accountState(account: AccountSnapshot, total: number, running: number): AccountSummary["state"] {
  if (accountFailed(account)) return "error";
  if (account.pausedSince) return "paused";
  if (total === 0) return "idle";
  if (running === total) return "running";
  return running === 0 ? "stopped" : "attention";
}

/** An instance still up this long after it was to be stopped counts as not stopped: some bots shut down slowly. */
const STOP_FAILED_MS = 60_000;

/** Since when an instance was to be stopped (`pending`), if it should be down by now but may still trade. */
export const stopFailedSince = (
  instance: RuntimeInstance,
  pending: string | null | undefined,
  now: Date,
): string | undefined =>
  pending && mayTrade(instance) && now.getTime() - Date.parse(pending) >= STOP_FAILED_MS ? pending : undefined;

/** A crash stays an alert for this long after the latest one, so a bot that keeps failing stays visible. */
export const CRASH_ALERT_MS = 60 * 60 * 1000;
/** A clock further off than this raises an alert and counts as not synced. */
export const CLOCK_TOLERANCE_MS = 2000;

function alerts(
  instances: InstanceSummary[],
  { accounts, time, clockOffsetMs, logRuleEvents, updates, endingCalendars }: OverviewInput,
  attributor: Attributor,
): Alert[] {
  const result: Alert[] = [];
  if (updates?.platform)
    result.push({ level: "info", code: "platform_update", subject: "platform", params: { ...updates.platform } });
  if (updates?.wickwatch) {
    result.push({ level: "info", code: "wickwatch_update", subject: "wickwatch", params: { ...updates.wickwatch } });
  }
  for (const { name, year } of endingCalendars ?? []) {
    // As text: numbers are formatted with a thousands separator.
    result.push({ level: "warning", code: "holiday_calendar_ending", subject: name, params: { year: String(year) } });
  }
  if (clockOffsetMs !== undefined && Math.abs(clockOffsetMs) > CLOCK_TOLERANCE_MS) {
    const offset = Math.round(clockOffsetMs / 100) / 10;
    result.push({ level: "warning", code: "host_clock", subject: "host", params: { offset } });
  }
  for (const problem of attributor.problems) {
    const params = { instances: problem.instances.join(", "), ...(problem.symbol ? { symbol: problem.symbol } : {}) };
    const code = problem.kind === "ambiguous" ? "attribution_ambiguous" : "attribution_invalid";
    result.push({ level: "warning", code, subject: problem.account, params });
  }
  for (const account of accounts) {
    if (accountFailed(account)) {
      result.push({
        level: "error",
        code: "account_error",
        subject: account.number,
        params: { reason: account.error },
      });
    }
    if (account.guardTripped) {
      const params = { rule: account.guardTripped.rule, since: account.guardTripped.at };
      result.push({ level: "error", code: "challenge_guard", subject: account.number, params });
    }
    const challenge = account.challenge;
    if (!challenge) continue;
    const breached = challenge.rules.find((r) => r.status === "breached");
    const nearing = challenge.rules.filter((r) => r.status === "danger" || r.status === "warning");
    // Inactivity has an alert of its own: it says days, and a loss limit must not hide it (or be hidden by it).
    const near = nearing.filter((r) => !isAlertOnlyRule(r.id)).sort((a, b) => b.usage - a.usage)[0];
    const inactive = nearing.find((r) => r.id === "inactivity");
    if (inactive && !breached) {
      const params = { days: inactive.value, limit: inactive.limit };
      result.push({ level: "warning", code: "challenge_inactive", subject: account.number, params });
    }
    // A breached rule has an alert of its own: the challenge is lost already.
    if (account.data && !breached) {
      const { positions, risk, limits } = openRisk(account.data.positions, challenge);
      const unknown = positions.filter((p) => p.risk === undefined).length;
      const [nearest] = limits.filter((l) => l.exceeded).sort((a, b) => a.left - b.left);
      if (nearest) {
        const params = {
          rule: nearest.rule,
          risk,
          left: nearest.left,
          ...(unknown ? { unknown } : {}),
          ...(account.currency ? { currency: account.currency } : {}),
          ...(nearest.approximate ? { approximate: "true" } : {}),
        };
        result.push({ level: "warning", code: "account_open_risk", subject: account.number, params });
      }
    }
    if (breached) {
      result.push({
        level: "error",
        code: "challenge_breached",
        subject: account.number,
        params: { rule: breached.id },
      });
    } else if (near) {
      const params = { rule: near.id, used: Math.round(near.usage * 100) };
      result.push({ level: "warning", code: "challenge_limit", subject: account.number, params });
    } else if (challenge.status === "passed") {
      result.push({ level: "info", code: "challenge_passed", subject: account.number, params: {} });
    }
  }
  for (const i of instances) {
    if (i.stopFailedSince) {
      const params = { since: i.stopFailedSince };
      result.push({ level: "error", code: "instance_stop_failed", subject: i.name, params });
    }
    if (i.status === "error") {
      const params = { restarts: i.restartCount, detail: i.lastLog?.text ?? "" };
      result.push({ level: "error", code: "instance_error", subject: i.name, params });
    } else if (i.status === "stopped") {
      // Stopped through wickwatch on purpose: the user knows (and the loss guard has an alert of its own).
      if (!i.stoppedByUser) result.push({ level: "warning", code: "instance_stopped", subject: i.name, params: {} });
    } else if (i.connectionLostSince) {
      const params = { since: i.connectionLostSince };
      result.push({ level: "warning", code: "instance_disconnected", subject: i.name, params });
    }
    const ruled = logRuleEvents?.get(i.ref);
    if (ruled && time.getTime() - Date.parse(ruled.at) < CRASH_ALERT_MS) {
      const level = ruled.variant === "failed" || ruled.variant === "limit" ? "error" : "warning";
      const params = { last: ruled.at, count: ruled.count };
      result.push(
        ruled.silence && ruled.variant !== "stopped"
          ? { level, code: `instance_silence_${ruled.variant}`, subject: i.name, params }
          : {
              level,
              code: `instance_log_rule_${ruled.variant}`,
              subject: i.name,
              params: { pattern: ruled.pattern, ...params },
            },
      );
    }
    if (i.status === "running" && i.crashes && time.getTime() - Date.parse(i.crashes.lastAt) < CRASH_ALERT_MS) {
      const params = { count: i.crashes.count, last: i.crashes.lastAt, detail: i.crashes.lastText };
      result.push({ level: "error", code: "instance_crashed", subject: i.name, params });
    }
  }
  return result;
}

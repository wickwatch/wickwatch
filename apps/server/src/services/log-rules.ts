import {
  settle,
  tradingDayStart,
  type LogLine,
  type LogRule,
  type LogRuleEvent,
  type RuntimeAdapter,
} from "@wickwatch/core";
import { logRuleMatchers } from "@wickwatch/core/rules";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db";
import { auditOutcome } from "./audit";
import { latestConfigIds } from "./instance-configs";
import { setShouldRun } from "./instance-keeper";
import { LogFollower } from "./log-tracker";
import { logRulesOf } from "./parameter-checks";

const INTERVAL_MS = 15_000;
/** How often an instance a rule holds back for its open position is asked again: it costs an overview load. */
const POSITION_RECHECK_MS = 60_000;
/** How long a check waits for them; a slow broker must not hold up the other instances, the next check looks again. */
const POSITION_WAIT_MS = 2000;
/** An answer not looked at in this time is asked for again. */
const POSITION_FRESH_MS = 30_000;
/** A query without an answer after this time is given up; the overview's own limit for the broker is shorter. */
const POSITION_LOST_MS = 120_000;
/** How long a rule whose line was seen waits for the open positions before it is given up. */
const POSITION_GIVE_UP_MS = 10 * 60_000;
/** How often it is asked which instances are silent: the time limit is minutes, and it costs an overview load. */
const SILENCE_CHECK_MS = 60_000;
/** Stands for the restart of a silent instance in log_rule_actions; no ruleKey looks like it. */
export const SILENCE_RULE = "silence";
const SILENCE_COOLDOWN_MINUTES = 60;
const SILENCE_MAX_PER_DAY = 2;
/** Count towards the daily limit. */
const ACTED: LogRuleEvent["variant"][] = ["restarted", "stopped"];
/** Count towards the cooldown: a failed action is not tried again on every check either. */
const TRIED: LogRuleEvent["variant"][] = [...ACTED, "failed"];

export interface LogRulesOptions {
  db: Db;
  /** The app's runtime: its actions refresh the overview. */
  runtime: RuntimeAdapter;
  /** Open positions of an instance, undefined when the broker gives no current answer. */
  openPositions: (name: string) => Promise<number | undefined>;
  /** Runtime refs of the instances that give no sign of life now (InstanceSummary.silentSince). */
  silent: () => Promise<ReadonlySet<string>>;
  log: FastifyBaseLogger;
  intervalMs?: number;
  now?: () => Date;
}

/** An instance the rules of its algo apply to. */
interface Target {
  id: number;
  name: string;
  rules: LogRule[];
}

/** What to do with an instance and what holds it back: a log rule, or the restart of a silent instance. */
interface Action extends Pick<LogRule, "action" | "withOpenPosition" | "cooldownMinutes" | "maxPerDay"> {
  /** Its cooldown and daily limit are counted by this. */
  key: string;
  pattern: string;
}

/** A line seen that matches a rule. */
interface Match {
  /** When the rule acts (ms), unless its recovery line comes first. */
  at: number;
  /** Since when it waits for the open positions (ms). */
  since?: number;
}

/** A query of an instance's open positions; an open or unknown one holds the instance back until the next query. */
interface PositionQuery {
  /** When (ms). */
  asked: number;
  answer?: { open: number | undefined; at: number };
  /** The check that used the answer: another rule may use it in the same check, but not later. */
  used?: number;
}

const positionsKey = (name: string, silence: boolean) => `${silence ? SILENCE_RULE : "rules"}\u0000${name}`;

/** The same rule across saves while its action and pattern stay: its cooldown and daily limit carry on. */
export const ruleKey = (rule: LogRule) => `${rule.action}:${rule.regex ? "regex" : "text"}:${rule.pattern}`;

/**
 * Restarts or stops a running managed instance when a line in its log matches a log rule of its algo
 * (AlgoSettings.logRules), unless the instance opted out. Reads the new lines of each such instance every 15 s, on its
 * own clock rather than on overview loads; lines written before wickwatch started are left alone. A rule with a
 * recovery pattern waits for it for `waitSeconds`. What a rule did is kept in log_rule_actions (cooldown, daily limit,
 * alert) and in the audit log.
 *
 * Also restarts a running managed instance that gives no sign of life, where its settings say so (SilenceSettings),
 * under the same limits. Both are done here, one after the other, so they never restart an instance twice in a row.
 */
export class LogRules {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private readonly follower: LogFollower;
  /** Per instance, the rules whose line was seen and that did not act yet, by ruleKey. */
  private readonly waiting = new Map<string, Map<string, Match>>();
  /** Per instance, the last query of its open positions, by log rules and for silence on their own. */
  private readonly positions = new Map<string, PositionQuery>();
  /** By name, instances still to be stopped again after a restart, as stopping them failed. */
  private readonly toStop = new Map<string, Pick<Target, "id" | "name">>();
  /** Counts the checks. */
  private round = 0;
  private silenceChecked: number | undefined;
  private readonly now: () => Date;
  private readonly since: string;

  constructor(private readonly options: LogRulesOptions) {
    this.follower = new LogFollower(options.runtime);
    this.now = options.now ?? (() => new Date());
    this.since = this.now().toISOString();
  }

  start(): void {
    this.timer = setInterval(() => void this.check(), this.options.intervalMs ?? INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async check(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.round++;
    try {
      for (const target of [...this.toStop.values()]) await this.stopIfHeld(target);
      await this.checkLogs();
      await this.checkSilence();
    } catch (error) {
      this.options.log.error({ err: error }, "Log rules check failed");
    } finally {
      this.running = false;
    }
  }

  private async checkLogs(): Promise<void> {
    const targets = await this.targets();
    const names = new Set(targets.map((t) => t.name));
    for (const name of this.waiting.keys()) if (!names.has(name)) this.waiting.delete(name);
    if (!targets.length) return;
    const instances = new Map((await this.options.runtime.list()).map((i) => [i.ref, i]));
    // One after the other: few instances, and a restart should not overlap another's.
    for (const target of targets) {
      const instance = instances.get(target.name);
      if (!instance) continue;
      const read = await this.follower.read(instance);
      if (read === "unreadable") continue;
      if (read.fresh) this.waiting.delete(target.name);
      if (instance.status === "running") await this.apply(target, read.lines);
    }
  }

  private async checkSilence(): Promise<void> {
    const now = this.now();
    if (this.silenceChecked !== undefined && now.getTime() - this.silenceChecked < SILENCE_CHECK_MS) return;
    this.silenceChecked = now.getTime();
    const rows = await this.options.db
      .selectFrom("instances")
      .select(["id", "name", "on_silence_with_position"])
      .where("on_silence", "=", "restart")
      .execute();
    if (!rows.length) return;
    const silent = await this.options.silent();
    let again = false;
    for (const row of rows) {
      if (!silent.has(row.name) || this.stopUndecided(row.name)) continue;
      const action: Action = {
        key: SILENCE_RULE,
        pattern: "",
        action: "restart",
        withOpenPosition: row.on_silence_with_position === 1,
        cooldownMinutes: SILENCE_COOLDOWN_MINUTES,
        maxPerDay: SILENCE_MAX_PER_DAY,
      };
      if ((await this.act(row, action, now)) === true) this.waiting.delete(row.name);
      // Not in a minute, when the answer would be old.
      const query = this.positions.get(positionsKey(row.name, true));
      if (query && !query.answer) again = true;
    }
    if (again) this.silenceChecked = undefined;
  }

  /** The managed instances with log rules: those of their algo's newest settings, unless they opted out. */
  private async targets(): Promise<Target[]> {
    const rows = await this.options.db
      .selectFrom("instances")
      .innerJoin("instance_configs", "instance_configs.instance_id", "instances.id")
      .innerJoin("algo_settings", "algo_settings.algo_name", "instance_configs.algo_name")
      .select(["instances.id", "instances.name", "algo_settings.log_rules"])
      .where("instance_configs.id", "in", latestConfigIds(this.options.db))
      .where("instances.log_rules_off", "=", 0)
      .where("algo_settings.log_rules", "is not", null)
      .execute();
    return rows.map((r) => ({ id: r.id, name: r.name, rules: logRulesOf(r.log_rules) })).filter((t) => t.rules.length);
  }

  private async apply(target: Target, lines: LogLine[]): Promise<void> {
    const waiting = this.waiting.get(target.name) ?? new Map<string, Match>();
    this.waiting.set(target.name, waiting);
    const rules = target.rules.map((rule) => ({ rule, key: ruleKey(rule), ...logRuleMatchers(rule) }));
    // A rule removed meanwhile does not act.
    for (const key of waiting.keys()) if (!rules.some((r) => r.key === key)) waiting.delete(key);
    const now = this.now();
    const due: (Match & { rule: LogRule })[] = [];
    for (const line of lines) {
      if (line.time < this.since) continue;
      for (const { rule, key, matches, recovers } of rules) {
        if (waiting.has(key) && recovers(line.text)) waiting.delete(key);
        else if (matches(line.text) && !waiting.has(key)) {
          if (rule.recoveryPattern === undefined) due.push({ rule, at: now.getTime() });
          else waiting.set(key, { at: Date.parse(line.time) + rule.waitSeconds * 1000 });
        }
      }
    }
    for (const { rule, key } of rules) {
      const match = waiting.get(key);
      if (!match || match.at > now.getTime()) continue;
      waiting.delete(key);
      due.push({ rule, ...match });
    }
    // Stopping comes first: a restart would start a bot again that is to stay down.
    due.sort((a, b) => Number(b.rule.action === "stop") - Number(a.rule.action === "stop"));
    for (const { rule, ...match } of due) {
      const key = ruleKey(rule);
      if (rule.action === "restart" && this.stopUndecided(target.name)) {
        waiting.set(key, match);
        continue;
      }
      const acted = await this.act(target, { ...rule, key }, now);
      if (acted === "later") {
        const since = match.since ?? now.getTime();
        if (now.getTime() - since < POSITION_GIVE_UP_MS) waiting.set(key, { ...match, since });
        else {
          this.options.log.warn(
            { instance: target.name, pattern: rule.pattern },
            "Log rule not applied: open positions unknown",
          );
        }
      }
      // One action per check: after a restart or stop the rules start over with the new log.
      if (acted === true) {
        this.waiting.delete(target.name);
        return;
      }
    }
  }

  /** Whether a rule that stops the instance waits for its open positions; it is not restarted meanwhile. */
  private stopUndecided(name: string): boolean {
    return [...(this.waiting.get(name) ?? [])].some(([key, m]) => key.startsWith("stop:") && m.since !== undefined);
  }

  /**
   * Restarts or stops the instance unless the cooldown, the daily limit or an open position holds it back; whether it
   * was tried, or "later" while the open positions are not known. A silent instance's restart and those by log rules
   * count towards each other's cooldown.
   */
  private async act(target: Pick<Target, "id" | "name">, rule: Action, now: Date): Promise<boolean | "later"> {
    const { db, runtime, log } = this.options;
    const { key } = rule;
    const silence = key === SILENCE_RULE;
    const day = tradingDayStart(now).toISOString();
    const cooldown = new Date(now.getTime() - rule.cooldownMinutes * 60_000).toISOString();
    const all = await db
      .selectFrom("log_rule_actions")
      .select(["rule", "variant", "at"])
      .where("instance_id", "=", target.id)
      .where("at", ">=", day < cooldown ? day : cooldown)
      .execute();
    const rows = all.filter((r) => r.rule === key);
    // Not for a rule that stops: the instance is meant to stay down then, whatever restarted it before.
    const others = all.filter(
      (r) => r.rule !== key && (silence || (rule.action === "restart" && r.rule === SILENCE_RULE)),
    );
    const seen = (variants: LogRuleEvent["variant"][], from: string) =>
      rows.filter((r) => variants.includes(r.variant) && r.at >= from).length;
    const record = (variant: LogRuleEvent["variant"]) =>
      db
        .insertInto("log_rule_actions")
        .values({ instance_id: target.id, rule: key, pattern: rule.pattern, variant, at: now.toISOString() })
        .execute();
    if (seen(TRIED, cooldown)) return false;
    if (others.some((r) => TRIED.includes(r.variant) && r.at >= cooldown)) {
      // The rule's line is not looked at again; a silent instance is asked about again every minute.
      if (!silence) log.warn({ instance: target.name, pattern: rule.pattern }, "Log rule held back after a restart");
      return false;
    }
    // Said once a day, and once per cooldown for an open position: the alert stays up meanwhile.
    if (seen(ACTED, day) >= rule.maxPerDay) {
      if (!seen(["limit"], day)) await record("limit");
      return false;
    }
    if (!rule.withOpenPosition) {
      const open = await this.positionsOf(target.name, silence);
      if (open === "held") return false;
      if (open === "later") return "later";
      if (open > 0) {
        if (!seen(["open_position"], cooldown)) await record("open_position");
        return false;
      }
    }
    // The checks above took time: a restart would start a bot again that was stopped meanwhile.
    const details = silence ? { action: rule.action } : { pattern: rule.pattern, action: rule.action };
    try {
      if (rule.action === "restart" && !(await this.mayRestart(target, rule))) return false;
    } catch (error) {
      log.error({ err: error, instance: target.name, ...details }, "Check before a restart failed");
      // A silent instance is asked about again in a minute; a rule's line is not, so its alert has to say it.
      if (!silence) await record("failed");
      return !silence;
    }
    const variant = await auditOutcome(
      db,
      { action: silence ? "instance.silence_restart" : "instance.log_rule", target: target.name },
      async () => {
        if (rule.action === "stop") {
          // Not meant to run any more, so the keeper does not start it again. Not stopped "by the user": the
          // instance_stopped alert stays while it is down, after the log rule's own alert is gone.
          // Flagged already (its stop may have failed): the flags say why it is down, and stay.
          if (!(await this.isHeld(target))) await setShouldRun(db, target.name, false);
          await runtime.stop(target.name);
          return "stopped" as const;
        }
        try {
          await runtime.restart(target.name);
        } finally {
          // Stopped while it restarted: the restart may have come last, also one that reported an error.
          await this.stopIfHeld(target);
        }
        return "restarted" as const;
      },
      () => details,
    ).catch((error: unknown) => {
      log.error(
        { err: error, instance: target.name, ...details },
        silence ? "Restart of a silent instance failed" : "Log rule action failed",
      );
      return "failed" as const;
    });
    log.warn({ instance: target.name, ...details, variant }, silence ? "Acted on a silent instance" : "Log rule acted");
    await record(variant);
    // Said about the bot before it was restarted.
    for (const forSilence of [true, false]) this.positions.delete(positionsKey(target.name, forSilence));
    return true;
  }

  /**
   * Open positions of an instance; "later" while the broker has not said, "held" when there was one shortly before.
   * The query goes on across checks: its answer is used by the check after it.
   */
  private async positionsOf(name: string, silence: boolean): Promise<number | "held" | "later"> {
    const key = positionsKey(name, silence);
    // Not the check's time: restarts of other instances before this one take their time too.
    const now = this.now().getTime();
    const age = (time: number) => now - time;
    let query = this.positions.get(key);
    // An open or unknown answer already used holds back until POSITION_RECHECK_MS.
    const holds = query?.used !== undefined && query.answer?.open !== 0;
    // A position may have been opened since an earlier check.
    const spent = query?.used !== undefined && !holds && query.used !== this.round;
    const stale =
      query &&
      !holds &&
      (query.answer ? age(query.answer.at) > POSITION_FRESH_MS : age(query.asked) > POSITION_LOST_MS);
    if (!query || spent || stale || (holds && age(query.asked) >= POSITION_RECHECK_MS)) {
      const started: PositionQuery = { asked: now };
      const done = this.options
        .openPositions(name)
        .catch((error: unknown) => {
          this.options.log.warn({ err: error, instance: name }, "Open positions could not be asked for");
          return undefined;
        })
        .then((open) => {
          started.answer = { open, at: this.now().getTime() };
        });
      this.positions.set(key, started);
      await settle(done, POSITION_WAIT_MS);
      query = started;
    }
    if (!query.answer) return "later";
    const { open } = query.answer;
    if (query.used !== undefined && open !== 0) return open === undefined ? "later" : "held";
    query.used = this.round;
    if (open === undefined) this.options.log.warn({ instance: name }, "Open positions unknown, asked again later");
    return open ?? "later";
  }

  /** Whether the instance still runs and is meant to, and for a silent one, its settings still ask for this restart. */
  private async mayRestart(target: Pick<Target, "id" | "name">, rule: Action): Promise<boolean> {
    const instance = (await this.options.runtime.list()).find((i) => i.ref === target.name);
    return instance?.status === "running" && !(await this.isHeld(target, rule));
  }

  /** Stops an instance that is not meant to run after a restart; when that fails, the next check tries again. */
  private async stopIfHeld(target: Pick<Target, "id" | "name">): Promise<void> {
    const { runtime, log } = this.options;
    this.toStop.delete(target.name);
    try {
      if (!(await this.isHeld(target))) return;
      // Gone when it was deleted meanwhile.
      if ((await runtime.list()).some((i) => i.ref === target.name)) await runtime.stop(target.name);
    } catch (error) {
      this.toStop.set(target.name, target);
      log.error({ err: error, instance: target.name }, "Instance stopped during its restart may still run");
    }
  }

  /**
   * Stopped by the user, the emergency stop, the loss guard or a pause, or gone; the flags are set before the stop. For
   * the restart of a silent instance also when its settings no longer allow it.
   */
  private async isHeld(target: Pick<Target, "id">, rule?: Action): Promise<boolean> {
    const row = await this.options.db
      .selectFrom("instances")
      .select(["stopped_by_user", "paused_until", "held_by_pause", "on_silence", "on_silence_with_position"])
      .where("id", "=", target.id)
      .executeTakeFirst();
    if (!row) return true;
    if (rule?.key === SILENCE_RULE) {
      if (row.on_silence !== "restart") return true;
      // The positions were not asked for, as the setting allowed the restart with one until now.
      if (rule.withOpenPosition && row.on_silence_with_position !== 1) return true;
    }
    return row.stopped_by_user === 1 || row.held_by_pause === 1 || row.paused_until !== null;
  }
}

/**
 * What the log rules last did to each instance today or within `withinMs`, by instance name, with today's restarts and
 * stops of that rule (UTC day), for the overview's alerts (which show only those within its alert window).
 */
export async function logRuleEvents(db: Db, now: Date, withinMs: number): Promise<Map<string, LogRuleEvent>> {
  const day = tradingDayStart(now).toISOString();
  const window = new Date(now.getTime() - withinMs).toISOString();
  const rows = await db
    .selectFrom("log_rule_actions")
    .innerJoin("instances", "instances.id", "log_rule_actions.instance_id")
    .select(["instances.name", "log_rule_actions.rule", "log_rule_actions.pattern", "log_rule_actions.variant"])
    .select("log_rule_actions.at")
    .where("log_rule_actions.at", ">=", day < window ? day : window)
    .orderBy("log_rule_actions.id")
    .execute();
  const counts = new Map<string, number>();
  const last = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = `${row.name}\u0000${row.rule}`;
    if (ACTED.includes(row.variant) && row.at >= day) counts.set(key, (counts.get(key) ?? 0) + 1);
    last.set(row.name, row);
  }
  return new Map(
    [...last].map(([name, row]) => [
      name,
      {
        variant: row.variant,
        pattern: row.pattern,
        at: row.at,
        count: counts.get(`${name}\u0000${row.rule}`) ?? 0,
        ...(row.rule === SILENCE_RULE ? { silence: true as const } : {}),
      },
    ]),
  );
}

import { AdapterError, type BrokerAdapter, type GlobalPause, type RuntimeAdapter } from "@wickwatch/core";
import { isUp } from "@wickwatch/core/rules";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db";
import { audit, type AuditEntry } from "./audit";

const KEY = "global_pause";
const INTERVAL_MS = 30_000;

/** Broker queries that only read; held back while paused. Trading actions (close, cancel, emergency stop) go through. */
const READS = [
  "accounts",
  "symbols",
  "stats",
  "positions",
  "pendingOrders",
  "deals",
  "marketHours",
  "candles",
] as const;

type Actor = Pick<AuditEntry, "userId" | "token">;

export interface GlobalPauseOptions {
  db: Db;
  runtime: RuntimeAdapter;
  /** The broker adapter's id: account numbers are unique only per adapter. */
  brokerId: string;
  log: FastifyBaseLogger;
  intervalMs?: number;
  now?: () => Date;
}

/**
 * Pauses wickwatch as a whole, or the accounts whose bots are all paused, so it stops asking the broker. Every query
 * of the cTrader CLI is a login once its session closed, and brokers send a mail per login: a weekend or the broker's
 * maintenance otherwise brought a stream of them.
 *
 * - The global pause stops every instance that runs or is meant to run (marked `held_by_pause`), and holds back the
 *   broker's read queries for all accounts. The scheduler and the instance keeper rest meanwhile. Resuming, by hand or
 *   at `until`, hands the held instances to the scheduler as a pause that just ended: it starts them, unless their
 *   schedule pauses them right now, then it starts them when that ends.
 * - An account is quiet while it has instances and all of them are held stopped by a schedule's pause or the global
 *   pause: its read queries are held back as well. Its numbers then show as paused; positions left open are not
 *   watched (also not by the loss guard) until a bot runs again.
 *
 * Trading actions are never held back, so the emergency stop and closing a position work during a pause.
 */
export class GlobalPauseService {
  private state: GlobalPause | undefined;
  private quiet = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => Date;
  private readonly resumed: (() => Promise<void> | void)[] = [];
  private readonly changed: (() => void)[] = [];

  constructor(private readonly options: GlobalPauseOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** Reads the stored pause and the quiet accounts; at start, before anything asks the broker. */
  async load(): Promise<void> {
    const row = await this.options.db.selectFrom("settings").select("value").where("key", "=", KEY).executeTakeFirst();
    this.state = row ? (JSON.parse(row.value) as GlobalPause) : undefined;
    await this.refreshQuiet();
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.options.intervalMs ?? INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Runs after a resume, e.g. the scheduler's check that starts the held instances. */
  onResume(fn: () => Promise<void> | void): void {
    this.resumed.push(fn);
  }

  /** Runs after the pause or the quiet accounts changed, e.g. to drop the overview's cached answers. */
  onChange(fn: () => void): void {
    this.changed.push(fn);
  }

  current(): GlobalPause | undefined {
    return this.state;
  }

  active(): boolean {
    return this.state !== undefined;
  }

  /** Whether the broker may not be asked about `account` (or, without one, at all). */
  holds(account?: string): boolean {
    return this.active() || (account !== undefined && this.quiet.has(account));
  }

  /** Ends a pause whose time is up and follows the schedules' pauses. */
  async tick(): Promise<void> {
    try {
      const until = this.state?.until;
      if (until && Date.parse(until) <= this.now().getTime()) await this.resume({});
      else await this.refreshQuiet();
    } catch (error) {
      this.options.log.warn({ err: error }, "Global pause check failed");
    }
  }

  async pause(input: { until?: string | undefined; by?: string | undefined }, actor: Actor): Promise<GlobalPause> {
    const { db, runtime, log } = this.options;
    if (this.state) return this.state;
    const running = new Set((await runtime.list()).filter((i) => isUp(i.status)).map((i) => i.ref));
    const rows = await db.selectFrom("instances").select(["name", "should_run", "paused_until"]).execute();
    // A schedule's pause keeps its own: the scheduler starts it when that ends, after this one.
    const held = rows
      .filter((r) => (running.has(r.name) || r.should_run === 1) && r.paused_until === null)
      .map((r) => r.name);
    const state: GlobalPause = {
      since: this.now().toISOString(),
      ...(input.until ? { until: input.until } : {}),
      ...(input.by ? { by: input.by } : {}),
      instances: held,
    };
    // First the flags and the stored pause, so neither the keeper nor an alert reacts to the stops.
    this.state = state;
    await this.store(state);
    if (held.length) {
      await db
        .updateTable("instances")
        .set({ should_run: 0, stopped_by_user: 1, held_by_pause: 1 })
        .where("name", "in", held)
        .execute();
    }
    const stops = await Promise.allSettled(held.filter((name) => running.has(name)).map((name) => runtime.stop(name)));
    const failed = held.filter((name) => running.has(name)).filter((_, n) => stops[n]?.status === "rejected");
    for (const name of failed) log.warn({ instance: name }, "Global pause: stopping the instance failed");
    await audit(db, {
      action: "system.pause",
      ...actor,
      details: { ok: failed.length === 0, until: state.until, stopped: held, ...(failed.length ? { failed } : {}) },
    });
    this.notifyChange();
    return state;
  }

  /** Ends the pause; the held instances are started by the scheduler (see the class comment). */
  async resume(actor: Actor): Promise<void> {
    const { db } = this.options;
    const state = this.state;
    if (!state) return;
    const now = this.now().toISOString();
    await db
      .updateTable("instances")
      .set({ held_by_pause: 0, paused_until: now, pause_reasons: null })
      .where("held_by_pause", "=", 1)
      .execute();
    await db.deleteFrom("settings").where("key", "=", KEY).execute();
    this.state = undefined;
    await audit(db, {
      action: "system.resume",
      ...actor,
      details: {
        ok: true,
        since: state.since,
        ...(actor.userId === undefined && !actor.token ? { automatic: true } : {}),
      },
    });
    await this.refreshQuiet();
    this.notifyChange();
    for (const fn of this.resumed) await fn();
  }

  private async store(state: GlobalPause): Promise<void> {
    const value = JSON.stringify(state);
    const updated_at = this.now().toISOString();
    await this.options.db
      .insertInto("settings")
      .values({ key: KEY, value, updated_at })
      .onConflict((oc) => oc.column("key").doUpdateSet({ value, updated_at }))
      .execute();
  }

  /** Accounts with instances that all are held stopped by a pause. */
  private async refreshQuiet(): Promise<void> {
    const rows = await this.options.db
      .selectFrom("instances")
      .innerJoin("accounts", "accounts.id", "instances.account_id")
      .select(["accounts.number", "instances.paused_until", "instances.held_by_pause"])
      .where("accounts.adapter", "=", this.options.brokerId)
      .execute();
    const busy = new Set<string>();
    const all = new Set<string>();
    for (const row of rows) {
      all.add(row.number);
      if (row.paused_until === null && row.held_by_pause !== 1) busy.add(row.number);
    }
    const quiet = new Set([...all].filter((n) => !busy.has(n)));
    const same = quiet.size === this.quiet.size && [...quiet].every((n) => this.quiet.has(n));
    this.quiet = quiet;
    if (!same) this.notifyChange();
  }

  private notifyChange(): void {
    for (const fn of this.changed) fn();
  }
}

/** The broker as the app uses it: its read queries fail with `paused` while the pause holds the account. */
export function withPause(broker: BrokerAdapter, pause: Pick<GlobalPauseService, "holds">): BrokerAdapter {
  const held = (account?: string) => {
    if (pause.holds(account)) throw new AdapterError("paused", "wickwatch is paused; the broker is not asked");
  };
  const reads = new Set<string>(READS);
  return new Proxy(broker, {
    get(object, key) {
      const value: unknown = Reflect.get(object, key);
      if (typeof value !== "function") return value;
      const fn = (value as (...args: unknown[]) => unknown).bind(object);
      if (typeof key !== "string" || !reads.has(key)) return fn;
      // accounts(c) names no account; every other read takes it second.
      return async (...args: unknown[]) => {
        held(key === "accounts" ? undefined : (args[1] as string));
        return fn(...args);
      };
    },
  });
}

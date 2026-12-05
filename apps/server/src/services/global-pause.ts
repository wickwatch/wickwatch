import { AdapterError, type BrokerAdapter, type GlobalPause, type RuntimeAdapter } from "@wickwatch/core";
import { isUp } from "@wickwatch/core/rules";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db";
import { auditOutcome, type AuditEntry } from "./audit";
import { deleteSetting, readSetting, writeSetting } from "./settings";

const KEY = "global_pause";
const INTERVAL_MS = 30_000;

/** Broker queries that only read; held back while paused. Trading actions (close, cancel, emergency stop) go through. */
const READS = new Set([
  "accounts",
  "symbols",
  "stats",
  "positions",
  "pendingOrders",
  "deals",
  "marketHours",
  "candles",
]);

type Actor = Pick<AuditEntry, "userId" | "token">;

export interface GlobalPauseOptions {
  db: Db;
  runtime: RuntimeAdapter;
  /** The broker adapter's id: account numbers are unique only per adapter. */
  brokerId: string;
  log: FastifyBaseLogger;
  /** After the global pause began or ended, e.g. to drop the overview's cached answers. */
  onChange?: () => void;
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
 * - An account is quiet while it has instances and all of them are held stopped by a schedule's pause: its read
 *   queries are held back as well. Its numbers then show as paused; positions left open are not watched (also not by
 *   the loss guard) until a bot runs again.
 *
 * Trading actions are never held back, so the emergency stop and closing a position work during a pause.
 */
export class GlobalPauseService {
  private state: GlobalPause | undefined;
  private quiet = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => Date;
  /** Runs after a resume: the scheduler's check that starts the held instances. */
  onResume: (() => Promise<void>) | undefined;

  constructor(private readonly options: GlobalPauseOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** Reads the stored pause and the quiet accounts; at start, before anything asks the broker. */
  async load(): Promise<void> {
    const stored = await readSetting(this.options.db, KEY);
    this.state = stored === undefined ? undefined : (JSON.parse(stored) as GlobalPause);
    await this.refreshQuiet();
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.options.intervalMs ?? INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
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

  /** Pauses and returns the instances it stopped; undefined when already paused. */
  async pause(
    input: { until?: string | undefined; by?: string | undefined },
    actor: Actor,
  ): Promise<{ pause: GlobalPause; stopped: string[] } | undefined> {
    const { db, runtime, log } = this.options;
    if (this.state) return undefined;
    const state: GlobalPause = {
      since: this.now().toISOString(),
      ...(input.until ? { until: input.until } : {}),
      ...(input.by ? { by: input.by } : {}),
    };
    return auditOutcome(
      db,
      { action: "system.pause", ...actor },
      async () => {
        const [instances, rows] = await Promise.all([
          runtime.list(),
          db.selectFrom("instances").select(["name", "should_run", "paused_until"]).execute(),
        ]);
        const running = new Set(instances.filter((i) => isUp(i.status)).map((i) => i.ref));
        // A schedule's pause keeps its own: the scheduler starts it when that ends, after this one.
        const held = rows
          .filter((r) => (running.has(r.name) || r.should_run === 1) && r.paused_until === null)
          .map((r) => r.name);
        // First the flags and the stored pause, so neither the keeper nor an alert reacts to the stops.
        await db.transaction().execute(async (trx) => {
          await writeSetting(trx, KEY, JSON.stringify(state), this.now());
          if (held.length) {
            await trx
              .updateTable("instances")
              .set({ should_run: 0, stopped_by_user: 1, held_by_pause: 1 })
              .where("name", "in", held)
              .execute();
          }
        });
        this.state = state;
        this.options.onChange?.();
        const toStop = held.filter((name) => running.has(name));
        const stops = await Promise.allSettled(toStop.map((name) => runtime.stop(name)));
        const failed = toStop.filter((_, n) => stops[n]?.status === "rejected");
        for (const name of failed) log.warn({ instance: name }, "Global pause: stopping the instance failed");
        return { pause: state, stopped: held, failed };
      },
      ({ stopped, failed }) => ({
        ok: failed.length === 0,
        until: state.until,
        stopped,
        ...(failed.length ? { failed } : {}),
      }),
    );
  }

  /** Ends the pause; the held instances are started by the scheduler (see the class comment). */
  async resume(actor: Actor): Promise<void> {
    const { db } = this.options;
    const state = this.state;
    if (!state) return;
    const automatic = actor.userId === undefined && !actor.token;
    await auditOutcome(
      db,
      { action: "system.resume", ...actor },
      () =>
        db.transaction().execute(async (trx) => {
          await trx
            .updateTable("instances")
            .set({ held_by_pause: 0, paused_until: this.now().toISOString(), pause_reasons: null })
            .where("held_by_pause", "=", 1)
            .execute();
          await deleteSetting(trx, KEY);
        }),
      () => ({ since: state.since, ...(automatic ? { automatic } : {}) }),
    );
    this.state = undefined;
    this.options.onChange?.();
    await this.onResume?.();
    await this.refreshQuiet();
  }

  /**
   * Accounts with instances that all are held stopped by a schedule's pause. A change needs no cache drop: the
   * overview asks again within seconds, and starting a bot drops the idle accounts' answers.
   */
  private async refreshQuiet(): Promise<void> {
    const rows = await this.options.db
      .selectFrom("instances")
      .innerJoin("accounts", "accounts.id", "instances.account_id")
      .select(["accounts.number", "instances.paused_until"])
      .where("accounts.adapter", "=", this.options.brokerId)
      .execute();
    const quiet = new Set(rows.map((r) => r.number));
    for (const row of rows) if (row.paused_until === null) quiet.delete(row.number);
    this.quiet = quiet;
  }
}

/** The broker as the app uses it: its read queries fail with `paused` while the pause holds the account. */
export function withPause(broker: BrokerAdapter, pause: Pick<GlobalPauseService, "holds">): BrokerAdapter {
  const wrapped = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  // Optional reads (marketHours, candles) stay missing where the broker has none.
  for (const key of READS) {
    if (typeof Reflect.get(broker, key) !== "function") continue;
    // accounts(c) names no account; every other read takes it second.
    wrapped.set(key, async (...args: unknown[]) => {
      if (pause.holds(key === "accounts" ? undefined : (args[1] as string))) {
        throw new AdapterError("paused", "wickwatch is paused; the broker is not asked");
      }
      // Looked up per call: a method replaced later (tests, spies) is the one called.
      return (Reflect.get(broker, key) as (...a: unknown[]) => Promise<unknown>).apply(broker, args);
    });
  }
  return new Proxy(broker, {
    get(object, key) {
      if (typeof key === "string" && wrapped.has(key)) return wrapped.get(key);
      const value: unknown = Reflect.get(object, key);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(object) : value;
    },
  });
}

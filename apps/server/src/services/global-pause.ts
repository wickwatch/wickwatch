import {
  AdapterError,
  readLabels,
  type BrokerAdapter,
  type GlobalPause,
  type RuntimeAdapter,
  type RuntimeInstance,
} from "@wickwatch/core";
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

/**
 * A container that may be trading: up, in an unknown state, or running but unhealthy (`error` without an exit code).
 * One that crashed and exited (`error` with an exit code, dead) does not count: it neither trades nor logs in.
 */
const mayTrade = (i: RuntimeInstance): boolean =>
  isUp(i.status) || i.status === "unknown" || (i.status === "error" && i.exitCode === undefined);

/**
 * Whether the shape read back from `settings` is a stored pause; an entry of `unmanaged` may be a bare ref. What it
 * cannot read is left out and named in `dropped`.
 */
function readStored(value: unknown): { stored: Stored; dropped: string[] } | undefined {
  const v = value as {
    pause?: { since?: unknown; until?: unknown; by?: unknown };
    unmanaged?: unknown;
    alsoStopped?: unknown;
  } | null;
  if (typeof v?.pause?.since !== "string") return undefined;
  const { since, until, by } = v.pause;
  const dropped: string[] = [];
  // A damaged `until` is left out: the pause then lasts until resumed by hand, the safe side.
  const time = typeof until === "string" && !Number.isNaN(Date.parse(until));
  if (until !== undefined && !time) dropped.push("until");
  if (by !== undefined && typeof by !== "string") dropped.push("by");
  const pause: GlobalPause = {
    since,
    ...(time ? { until } : {}),
    ...(typeof by === "string" ? { by } : {}),
  };
  const unmanaged = (Array.isArray(v.unmanaged) ? (v.unmanaged as unknown[]) : []).flatMap((u, n): Unmanaged[] => {
    if (typeof u === "string") return [{ ref: u }];
    const entry = u as Partial<Unmanaged> | null;
    if (typeof entry?.ref !== "string") {
      dropped.push(`unmanaged[${String(n)}]`);
      return [];
    }
    return [
      {
        ref: entry.ref,
        ...(typeof entry.account === "string" ? { account: entry.account } : {}),
        ...(entry.resume === false ? { resume: false as const } : {}),
      },
    ];
  });
  const alsoStopped = (Array.isArray(v.alsoStopped) ? (v.alsoStopped as unknown[]) : []).flatMap((ref, n) => {
    if (typeof ref === "string") return [ref];
    dropped.push(`alsoStopped[${String(n)}]`);
    return [];
  });
  return { stored: { pause, unmanaged, alsoStopped }, dropped };
}

/** A running bot without a managed row that the pause stopped, with its account (from its labels). */
interface Unmanaged {
  ref: string;
  account?: string;
  /** False for one that was not up (running unhealthy, unknown): stopped, but not started again on resume. */
  resume?: false;
}

/** What is kept in `settings` while paused. */
interface Stored {
  pause: GlobalPause;
  unmanaged: Unmanaged[];
  /** Managed instances it stopped without holding them (running unhealthy, unknown): stopped, not started on resume. */
  alsoStopped?: string[];
}

export interface GlobalPauseOptions {
  db: Db;
  runtime: RuntimeAdapter;
  /** The broker adapter's id: account numbers are unique only per adapter. */
  brokerId: string;
  /** To read the account of a runtime instance from its labels. */
  labelPrefix: string;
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
 * - The global pause stops every instance that may trade (see `mayTrade`) and holds those that are up (marked
 *   `held_by_pause`, unless its schedule's pause already holds it), and running bots wickwatch does not manage (kept in the stored pause, started
 *   again directly unless the user started or stopped them or emergency-stopped their account meanwhile), and holds
 *   back the broker's read queries for all accounts. One meant to run but down is left to the instance keeper. The scheduler and the instance keeper rest meanwhile. Resuming, by hand or
 *   at `until`, hands the held instances to the scheduler as a pause that just ended: it starts them, unless their
 *   schedule pauses them right now, then it starts them when that ends.
 * - An account is quiet while it has instances, all of them are held stopped by a schedule's pause and the runtime
 *   runs no bot on it: its read queries are held back as well. Its numbers then show as paused; positions left open are not watched (also not by
 *   the loss guard) until a bot runs again.
 *
 * Trading actions are never held back, so the emergency stop works during a pause. Positions are not listed meanwhile
 * (that is a read), so a single one cannot be picked to close.
 */
export class GlobalPauseService {
  private state: GlobalPause | undefined;
  /** Running bots without a managed row that the pause stopped; started again on resume unless released meanwhile. */
  private unmanaged: Unmanaged[] = [];
  /** Managed instances this pause stopped without holding them; their being stopped is no alert either. */
  private alsoStopped: string[] = [];
  /** Pauses begun so far (one being set up included), and the number of the one that holds. */
  private begun = 0;
  private pauseNo = 0;
  /** The number of the last pause that read the runtime's list: what it stopped is what ran at that moment. */
  private listed = 0;
  /** Per resume asked for and not done: the accounts emergency-stopped meanwhile, whose bots it must not leave running. */
  private halting = new Set<Set<string>>();
  /** A release whose save failed: saved again at the next check, so a restart does not bring the released bots back. */
  private unsaved = false;
  private quiet = new Set<string>();
  /** Accounts the runtime ran a bot on at the last full refresh; undefined until the runtime answered once. */
  private running: Set<string> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  /** Refreshes run one at a time, so a slower one cannot overwrite a newer result. */
  private refreshes: Promise<unknown> = Promise.resolve();
  /** A refresh with the runtime that waits for its turn: later asks join it instead of each listing the runtime. */
  private waiting: Promise<void> | undefined;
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
    let parsed: Stored | undefined;
    if (stored !== undefined) {
      try {
        const read = readStored(JSON.parse(stored));
        parsed = read?.stored;
        if (read?.dropped.length) {
          // Left out, not guessed: a bot dropped here is not started on resume.
          this.options.log.error({ dropped: read.dropped }, "Global pause: parts of the stored pause cannot be read");
        }
      } catch {
        parsed = undefined;
      }
      if (!parsed) {
        // Damaged by hand or by a partial restore: paused it stays (the safe side), without bots to start on resume,
        // and saved so, so the time it shows stays the same over restarts.
        this.options.log.error("Global pause: the stored pause cannot be read; paused until resumed");
        parsed = { pause: { since: this.now().toISOString() }, unmanaged: [] };
        await writeSetting(this.options.db, KEY, JSON.stringify(parsed), this.now());
      }
    }
    this.state = parsed?.pause;
    this.unmanaged = parsed?.unmanaged ?? [];
    this.alsoStopped = parsed?.alsoStopped ?? [];
    try {
      await this.refresh();
    } catch (error) {
      // Docker may answer later than wickwatch starts: the running bots are read at the next check.
      this.options.log.warn({ err: error }, "Global pause check failed");
      await this.refresh({ runtime: false });
    }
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

  /** Runtime refs of what this pause stopped without holding a managed row; their being stopped is no alert. */
  stoppedByPause(): readonly string[] {
    return [...this.unmanaged.map((u) => u.ref), ...this.alsoStopped];
  }

  /**
   * Takes bots off the list resume starts and the alerts leave out: one the user started or stopped by hand (`ref`,
   * called once the action went through), or all bots without a managed row of an account that was emergency-stopped
   * (`account`, called before the stop). What the user did meanwhile wins over the pause, unless the pause read the
   * runtime after the action was done: then it saw the action's result, and what it stopped it starts again. An action
   * still under way when the pause read the runtime wins: the pause may have seen it half done, and leaving a bot
   * stopped is the safe side.
   */
  release(match: { ref: string } | { account: string }): void {
    const seen = this.listed;
    // A resume asked for may start the account's bots after the emergency stop looked at them: it leaves them stopped.
    if ("account" in match) for (const halted of this.halting) halted.add(match.account);
    // After what runs (a pause being set up, too), before a resume asked for later; without holding up the emergency
    // stop or the user's action, which must not fail on this bookkeeping either.
    void this.serially(async () => {
      if (!this.state || ("ref" in match && this.pauseNo > seen)) return;
      const kept = this.unmanaged.filter((u) => ("ref" in match ? u.ref !== match.ref : u.account !== match.account));
      const also = "ref" in match ? this.alsoStopped.filter((ref) => ref !== match.ref) : this.alsoStopped;
      if (kept.length === this.unmanaged.length && also.length === this.alsoStopped.length) return;
      this.unmanaged = kept;
      this.alsoStopped = also;
      await this.save();
    });
  }

  /** Saves the bots to start on resume; a failure is kept and tried again at the next check. */
  private async save(): Promise<void> {
    if (!this.state) {
      this.unsaved = false;
      return;
    }
    const stored: Stored = { pause: this.state, unmanaged: this.unmanaged, alsoStopped: this.alsoStopped };
    try {
      await writeSetting(this.options.db, KEY, JSON.stringify(stored), this.now());
      this.unsaved = false;
    } catch (error) {
      this.unsaved = true;
      this.options.log.error({ err: error }, "Global pause: saving the bots to start on resume failed; tried again");
    }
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
      if (this.unsaved) await this.serially(() => this.save());
      const until = this.state?.until;
      if (until && Date.parse(until) <= this.now().getTime()) await this.resume({});
      else await this.refresh();
    } catch (error) {
      this.options.log.warn({ err: error }, "Global pause check failed");
    }
  }

  /**
   * Pauses and returns the instances it stopped and those it could not stop (they keep running); undefined when
   * already paused. Pause and resume run one at a time, so a second request sees the first one's result.
   */
  pause(
    input: { until?: string | undefined; by?: string | undefined },
    actor: Actor,
  ): Promise<{ pause: GlobalPause; stopped: string[]; failed: string[] } | undefined> {
    return this.serially(() => (this.state ? Promise.resolve(undefined) : this.pauseNow(input, actor)));
  }

  /**
   * Ends the pause; the held instances are started by the scheduler (see the class comment). Returns the bots without a
   * managed row it could not start, and those it stopped running unhealthy or unknown (both stay stopped); undefined
   * when it was not paused.
   */
  resume(actor: Actor): Promise<{ failed: string[]; leftStopped: string[] } | undefined> {
    // From the request on, not only once it runs: an emergency stop while it waits in the queue counts too.
    const halted = new Set<string>();
    this.halting.add(halted);
    return this.serially(() =>
      this.state ? this.resumeNow(this.state, actor, halted) : Promise.resolve(undefined),
    ).finally(() => this.halting.delete(halted));
  }

  /**
   * Reads the quiet accounts again: accounts with instances that all are held stopped by a schedule's pause, and no
   * running bot of the runtime (also one wickwatch does not manage). Called after the scheduler changed pauses, and
   * after an action without asking the runtime (`runtime: false`, the running bots of the last check stand); a
   * change needs no cache drop: the overview asks again within seconds.
   */
  refresh({ runtime = true } = {}): Promise<void> {
    // One that has not begun yet lists the runtime after this ask: a burst of changes (a schedule stopping all bots)
    // lists it once, not once per bot.
    if (runtime && this.waiting) return this.waiting;
    const run = this.refreshes.then(() => {
      if (runtime) this.waiting = undefined;
      return this.refreshNow(runtime);
    });
    if (runtime) this.waiting = run;
    this.refreshes = run.catch(() => undefined);
    return run;
  }

  private async refreshNow(runtime: boolean): Promise<void> {
    const { db, brokerId, labelPrefix } = this.options;
    const [rows, instances] = await Promise.all([
      db
        .selectFrom("instances")
        .innerJoin("accounts", "accounts.id", "instances.account_id")
        .select(["accounts.number", "instances.paused_until"])
        .where("accounts.adapter", "=", brokerId)
        .execute(),
      runtime ? this.options.runtime.list() : undefined,
    ]);
    if (instances) {
      this.running = new Set(
        instances.flatMap((i) => {
          const account = readLabels(labelPrefix, i.labels).account;
          return account !== undefined && mayTrade(i) ? [account] : [];
        }),
      );
    }
    // Without an answer of the runtime yet, a bot may run anywhere: no account is quiet, so the loss guard watches.
    if (!this.running) {
      this.quiet = new Set();
      return;
    }
    const quiet = new Set(rows.map((r) => r.number));
    for (const row of rows) if (row.paused_until === null) quiet.delete(row.number);
    for (const account of this.running) quiet.delete(account);
    this.quiet = quiet;
  }

  private serially<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private pauseNow(
    input: { until?: string | undefined; by?: string | undefined },
    actor: Actor,
  ): Promise<{ pause: GlobalPause; stopped: string[]; failed: string[] }> {
    const { db, runtime, log, labelPrefix } = this.options;
    this.begun += 1;
    const no = this.begun;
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
          db.selectFrom("instances").select(["name", "paused_until"]).execute(),
        ]);
        this.listed = no;
        // Stopped: whatever may trade. Held for resume: only what is up. One meant to run but down (crashed, stopped
        // itself) is the instance keeper's after the pause, by its rules; so is one running unhealthy, stopped here.
        const trading = new Set(instances.filter(mayTrade).map((i) => i.ref));
        const up = new Set(instances.filter((i) => isUp(i.status)).map((i) => i.ref));
        const managed = new Set(rows.map((r) => r.name));
        // A schedule's pause keeps its own: the scheduler starts it when that ends, after this one.
        const held = rows.filter((r) => up.has(r.name) && r.paused_until === null).map((r) => r.name);
        // Managed and trading although not held: running unhealthy, or its schedule's stop failed (that mark stays).
        const alsoStopped = [...trading].filter((ref) => !held.includes(ref) && managed.has(ref));
        // Bots the runtime runs without a managed row (found by their labels): stopped too, started again on resume.
        // Those not up are kept too, so their being stopped is no alert, but not started again.
        const unmanaged = instances
          .filter((i) => trading.has(i.ref) && !managed.has(i.ref))
          .map((i): Unmanaged => {
            const account = readLabels(labelPrefix, i.labels).account;
            return {
              ref: i.ref,
              ...(account !== undefined ? { account } : {}),
              ...(up.has(i.ref) ? {} : { resume: false as const }),
            };
          });
        // First the flags and the stored pause, so neither the keeper nor an alert reacts to the stops.
        await db.transaction().execute(async (trx) => {
          const stored: Stored = { pause: state, unmanaged, alsoStopped };
          await writeSetting(trx, KEY, JSON.stringify(stored), this.now());
          if (held.length) {
            await trx
              .updateTable("instances")
              .set({ should_run: 0, stopped_by_user: 1, held_by_pause: 1 })
              .where("name", "in", held)
              .execute();
          }
        });
        this.state = state;
        this.unmanaged = unmanaged;
        this.alsoStopped = alsoStopped;
        this.pauseNo = no;
        this.unsaved = false;
        this.options.onChange?.();
        const toStop = [...held, ...alsoStopped, ...unmanaged.map((u) => u.ref)];
        const stops = await Promise.allSettled(toStop.map((name) => runtime.stop(name)));
        const failed = toStop.filter((_, n) => stops[n]?.status === "rejected");
        for (const name of failed) log.warn({ instance: name }, "Global pause: stopping the instance failed");
        // One that still runs is no stop on purpose: its state (a crash, too) shows and alerts, and resume does not
        // start it.
        if (failed.some((ref) => this.alsoStopped.includes(ref) || this.unmanaged.some((u) => u.ref === ref))) {
          this.alsoStopped = this.alsoStopped.filter((ref) => !failed.includes(ref));
          this.unmanaged = this.unmanaged.filter((u) => !failed.includes(u.ref));
          await this.save();
        }
        const stopped = toStop.filter((name) => !failed.includes(name));
        return { pause: state, stopped, failed };
      },
      ({ stopped, failed }) => ({
        ok: failed.length === 0,
        until: state.until,
        stopped,
        ...(failed.length ? { failed } : {}),
      }),
    );
  }

  private async resumeNow(
    state: GlobalPause,
    actor: Actor,
    halted: Set<string>,
  ): Promise<{ failed: string[]; leftStopped: string[] }> {
    const { db, runtime, log } = this.options;
    const automatic = actor.userId === undefined && !actor.token;
    // Not those of an account emergency-stopped since the resume was asked for (its release is queued behind this).
    const toStart = this.unmanaged.filter(
      (u) => u.resume !== false && (u.account === undefined || !halted.has(u.account)),
    );
    const unmanaged = toStart.map((u) => u.ref);
    // Stopped running unhealthy or in an unknown state: not started again, but named, as nothing else watches them.
    const leftStopped = this.unmanaged.filter((u) => u.resume === false).map((u) => u.ref);
    const failed = await auditOutcome(
      db,
      { action: "system.resume", ...actor },
      async () => {
        await db.transaction().execute(async (trx) => {
          await trx
            .updateTable("instances")
            .set({ held_by_pause: 0, paused_until: this.now().toISOString(), pause_reasons: null })
            .where("held_by_pause", "=", 1)
            .execute();
          await deleteSetting(trx, KEY);
        });
        this.state = undefined;
        this.unmanaged = [];
        this.alsoStopped = [];
        this.unsaved = false;
        this.options.onChange?.();
        const starts = await Promise.allSettled(unmanaged.map((ref) => runtime.start(ref)));
        const failed = unmanaged.filter((_, n) => starts[n]?.status === "rejected");
        for (const name of failed) log.warn({ instance: name }, "Resume: starting the instance failed");
        // An account emergency-stopped while these started: its stop may have looked before a start was done.
        const undo = toStart.filter(
          (u, n) => u.account !== undefined && halted.has(u.account) && starts[n]?.status === "fulfilled",
        );
        await Promise.all(
          undo.map((u) =>
            runtime.stop(u.ref).catch((error: unknown) => {
              log.error(
                { err: error, instance: u.ref },
                "Resume: stopping a bot of an emergency-stopped account failed",
              );
            }),
          ),
        );
        return failed;
      },
      (failed) => ({
        ok: failed.length === 0,
        since: state.since,
        ...(automatic ? { automatic } : {}),
        ...(unmanaged.length ? { unmanaged } : {}),
        ...(leftStopped.length ? { leftStopped } : {}),
        ...(failed.length ? { failed } : {}),
      }),
    );
    // The pause has ended: what fails from here is logged, not reported as a failed resume.
    try {
      await this.onResume?.();
      await this.refresh();
    } catch (error) {
      log.warn({ err: error }, "Global pause check failed");
    }
    return { failed, leftStopped };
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

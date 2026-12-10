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
import { audit, auditOutcome, type AuditEntry } from "./audit";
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
export const mayTrade = (i: RuntimeInstance): boolean =>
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
 * - An account is quiet while it has instances, all of them are held stopped by a schedule's pause (also one already
 *   stopped when the pause began) and the runtime
 *   runs no bot on it: its read queries are held back as well. Its numbers then show as paused; positions left open are not watched (also not by
 *   the loss guard) until a bot runs again.
 *
 * - An account the user paused (services/account-pause.ts) is held too, until a bot runs on it: that ends its pause.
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
  /**
   * Per pause or resume asked for and not done: the accounts emergency-stopped meanwhile, whose bots it must neither
   * hold nor leave running.
   */
  private halting = new Set<Set<string>>();
  /** Accounts whose emergency stop runs now (see `halt`), with how many run. */
  private inflight = new Map<string, number>();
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
   * (`account`, called before the stop). What the user did meanwhile wins over the pause, unless the action was done
   * before the pause asked the runtime: then it saw the action's result, and what it stopped it starts again. An action
   * still under way when the pause asked the runtime wins: the pause may have seen it half done, and leaving a bot
   * stopped is the safe side.
   */
  release(match: { ref: string; run: boolean } | { account: string }): void {
    const seen = this.listed;
    // A pause or resume asked for may see the account's bots before the emergency stop stopped them: it leaves them
    // to the stop.
    if ("account" in match) for (const halted of this.halting) halted.add(match.account);
    // After what runs (a pause being set up, too), before a resume asked for later; without holding up the emergency
    // stop or the user's action, which must not fail on this bookkeeping either.
    void this.serially(async () => {
      if (!this.state || ("ref" in match && this.pauseNo > seen)) return;
      // Managed instances the pause holds: what the user did wins for them too, so resume does not start them. Started
      // by hand (`run`), it is meant to run again, so its being stopped shows and the keeper starts it after the pause:
      // the pause's own flags may have overwritten what the user's action set.
      try {
        const { db, brokerId } = this.options;
        const run = "ref" in match && match.run;
        await db
          .updateTable("instances")
          .set({ held_by_pause: 0, ...(run ? { should_run: 1, stopped_by_user: 0 } : {}) })
          .where("held_by_pause", "=", 1)
          .where((eb) =>
            "ref" in match
              ? eb("name", "=", match.ref)
              : eb(
                  "account_id",
                  "in",
                  eb
                    .selectFrom("accounts")
                    .select("id")
                    .where("number", "=", match.account)
                    .where("adapter", "=", brokerId),
                ),
          )
          .execute();
      } catch (error) {
        this.options.log.error({ err: error }, "Global pause: releasing the held instances failed");
      }
      const kept = this.unmanaged.filter((u) => ("ref" in match ? u.ref !== match.ref : u.account !== match.account));
      const also = "ref" in match ? this.alsoStopped.filter((ref) => ref !== match.ref) : this.alsoStopped;
      if (kept.length === this.unmanaged.length && also.length === this.alsoStopped.length) return;
      this.unmanaged = kept;
      this.alsoStopped = also;
      await this.save();
    });
  }

  /**
   * Runs an account's emergency stop (by hand or by the loss guard): released first, and while it runs a pause that
   * begins leaves the account's bots to it instead of holding them for resume.
   */
  async halt<T>(account: string, stop: () => Promise<T>): Promise<T> {
    this.release({ account });
    this.inflight.set(account, (this.inflight.get(account) ?? 0) + 1);
    try {
      return await stop();
    } finally {
      const left = (this.inflight.get(account) ?? 1) - 1;
      if (left > 0) this.inflight.set(account, left);
      else this.inflight.delete(account);
    }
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
   * managed row it could not start, those it stopped running unhealthy or unknown (both stay stopped), and those of
   * an account emergency-stopped meanwhile that it started but could not stop again (they run); undefined when it was
   * not paused.
   */
  resume(actor: Actor): Promise<{ failed: string[]; leftStopped: string[]; notStopped: string[] } | undefined> {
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
    const [rows, paused, instances] = await Promise.all([
      db
        .selectFrom("instances")
        .innerJoin("accounts", "accounts.id", "instances.account_id")
        .select(["accounts.number", "instances.paused_until", "instances.schedule_window"])
        .where("accounts.adapter", "=", brokerId)
        .execute(),
      db
        .selectFrom("accounts")
        .select(["number", "paused_since"])
        .where("adapter", "=", brokerId)
        .where("paused_since", "is not", null)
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
    // Held by a schedule's pause: stopped by it (`paused_until`), or already stopped when it began (only
    // `schedule_window` marks that one, e.g. an instance never started); the running bots are taken out below.
    for (const row of rows) if (row.paused_until === null && row.schedule_window === null) quiet.delete(row.number);
    // Accounts the user paused (services/account-pause.ts), unless a bot runs on them: that ends their pause.
    for (const row of paused) quiet.add(row.number);
    for (const account of this.running) quiet.delete(account);
    this.quiet = quiet;
    const ended = paused.map((row) => row.number).filter((number) => this.running?.has(number));
    if (ended.length) await this.endAccountPauses(ended);
  }

  /** Ends the pause of accounts a bot runs on again (started by hand, by the keeper or a schedule). */
  private async endAccountPauses(numbers: string[]): Promise<void> {
    const { db, brokerId, log } = this.options;
    const ended = await db
      .updateTable("accounts")
      .set({ paused_since: null, paused_stats: null, updated_at: this.now().toISOString() })
      .where("adapter", "=", brokerId)
      .where("number", "in", numbers)
      .where("paused_since", "is not", null)
      .returning("number")
      .execute();
    for (const { number } of ended) {
      log.info({ account: number }, "Account pause ended: a bot runs on the account");
      await audit(db, { action: "account.resume", target: number, details: { ok: true, automatic: true } });
    }
    if (ended.length) this.options.onChange?.();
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
    const { db, runtime, log, labelPrefix, brokerId } = this.options;
    this.begun += 1;
    const no = this.begun;
    // Accounts whose emergency stop runs now or begins before the pause holds: the stop takes care of their bots.
    const halted = new Set(this.inflight.keys());
    this.halting.add(halted);
    const state: GlobalPause = {
      since: this.now().toISOString(),
      ...(input.until ? { until: input.until } : {}),
      ...(input.by ? { by: input.by } : {}),
    };
    return auditOutcome(
      db,
      { action: "system.pause", ...actor },
      async () => {
        // As it asks the runtime: the runtime may answer with what ran a moment later, so an action done from here on
        // is one the pause may not have seen, and the user's action wins (the safe side).
        this.listed = no;
        const [instances, rows] = await Promise.all([
          runtime.list(),
          db
            .selectFrom("instances")
            .leftJoin("accounts", "accounts.id", "instances.account_id")
            .select([
              "instances.name as name",
              "instances.paused_until as paused_until",
              "accounts.number",
              "accounts.adapter",
            ])
            .execute(),
        ]);
        const isHalted = (account: string | null | undefined) =>
          account !== null && account !== undefined && halted.has(account);
        const haltedRows = new Set(rows.filter((r) => r.adapter === brokerId && isHalted(r.number)).map((r) => r.name));
        // Stopped: whatever may trade. Held for resume: only what is up. One meant to run but down (crashed, stopped
        // itself) is the instance keeper's after the pause, by its rules; so is one running unhealthy, stopped here.
        const trading = new Set(instances.filter(mayTrade).map((i) => i.ref));
        const up = new Set(instances.filter((i) => isUp(i.status)).map((i) => i.ref));
        const managed = new Set(rows.map((r) => r.name));
        // A schedule's pause keeps its own: the scheduler starts it when that ends, after this one.
        const held = rows
          .filter((r) => up.has(r.name) && r.paused_until === null && !haltedRows.has(r.name))
          .map((r) => r.name);
        // Managed and trading although not held: running unhealthy, or its schedule's stop failed (that mark stays).
        const alsoStopped = [...trading].filter(
          (ref) => !held.includes(ref) && managed.has(ref) && !haltedRows.has(ref),
        );
        // Bots the runtime runs without a managed row (found by their labels): stopped too, started again on resume.
        // Those not up are kept too, so their being stopped is no alert, but not started again.
        const unmanaged = instances
          .filter((i) => trading.has(i.ref) && !managed.has(i.ref))
          .flatMap((i): Unmanaged[] => {
            const account = readLabels(labelPrefix, i.labels).account;
            if (isHalted(account)) return [];
            return [
              {
                ref: i.ref,
                ...(account !== undefined ? { account } : {}),
                ...(up.has(i.ref) ? {} : { resume: false as const }),
              },
            ];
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
        // Bots of a halted account that may still trade: stopped as well, in case the emergency stop fails, but neither
        // held nor kept for resume.
        const haltedTrading = instances
          .filter((i) => trading.has(i.ref))
          .filter((i) =>
            managed.has(i.ref) ? haltedRows.has(i.ref) : isHalted(readLabels(labelPrefix, i.labels).account),
          )
          .map((i) => i.ref);
        const toStop = [...held, ...alsoStopped, ...unmanaged.map((u) => u.ref), ...haltedTrading];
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
    ).finally(() => this.halting.delete(halted));
  }

  private async resumeNow(
    state: GlobalPause,
    actor: Actor,
    halted: Set<string>,
  ): Promise<{ failed: string[]; leftStopped: string[]; notStopped: string[] }> {
    const { db, runtime, log, brokerId } = this.options;
    const automatic = actor.userId === undefined && !actor.token;
    // Not those of an account emergency-stopped since the resume was asked for (its release is queued behind this).
    const toStart = this.unmanaged.filter(
      (u) => u.resume !== false && (u.account === undefined || !halted.has(u.account)),
    );
    const unmanaged = toStart.map((u) => u.ref);
    // Stopped running unhealthy or in an unknown state: not started again, but named, as nothing else watches them.
    const leftStopped = this.unmanaged.filter((u) => u.resume === false).map((u) => u.ref);
    const { failed, notStopped } = await auditOutcome(
      db,
      { action: "system.resume", ...actor },
      async () => {
        await db.transaction().execute(async (trx) => {
          // Held instances of an account emergency-stopped since the resume was asked for: not handed to the scheduler.
          if (halted.size) {
            await trx
              .updateTable("instances")
              .set({ held_by_pause: 0 })
              .where("held_by_pause", "=", 1)
              .where("account_id", "in", (eb) =>
                eb
                  .selectFrom("accounts")
                  .select("id")
                  .where("number", "in", [...halted])
                  .where("adapter", "=", brokerId),
              )
              .execute();
          }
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
        const stops = await Promise.allSettled(undo.map((u) => runtime.stop(u.ref)));
        const stoppedAgain = undo.filter((_, n) => stops[n]?.status === "fulfilled").map((u) => u.ref);
        const notStopped = undo.filter((_, n) => stops[n]?.status === "rejected").map((u) => u.ref);
        for (const name of notStopped) {
          log.error({ instance: name }, "Resume: stopping a bot of an emergency-stopped account failed; it still runs");
        }
        return { failed, stoppedAgain, notStopped };
      },
      ({ failed, stoppedAgain, notStopped }) => {
        // Tried to start: without those of an emergency-stopped account, named apart (stopped again, or not).
        const undone = [...stoppedAgain, ...notStopped];
        const started = unmanaged.filter((ref) => !undone.includes(ref));
        return {
          ok: failed.length === 0 && notStopped.length === 0,
          since: state.since,
          ...(automatic ? { automatic } : {}),
          ...(started.length ? { unmanaged: started } : {}),
          ...(leftStopped.length ? { leftStopped } : {}),
          ...(failed.length ? { failed } : {}),
          ...(stoppedAgain.length ? { stoppedAgain } : {}),
          ...(notStopped.length ? { notStopped } : {}),
        };
      },
    );
    // The pause has ended: what fails from here is logged, not reported as a failed resume.
    try {
      await this.onResume?.();
      await this.refresh();
    } catch (error) {
      log.warn({ err: error }, "Global pause check failed");
    }
    return { failed, leftStopped, notStopped };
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

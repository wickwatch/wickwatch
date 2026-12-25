import {
  emergencyStopAccount,
  isAdapterError,
  mayTrade,
  type EmergencyStopOptions,
  type EmergencyStopReport,
  type RuntimeAdapter,
  type RuntimeInstance,
} from "@wickwatch/core";
import { isUp } from "@wickwatch/core/rules";
import type { FastifyBaseLogger } from "fastify";
import type { ExpressionBuilder } from "kysely";
import type { AccountEntry } from "../accounts";
import type { Db } from "../db";
import type { Database } from "../db/schema";
import { audit } from "./audit";
import { syncAlgos } from "./instance-algos";

const INTERVAL_MS = 15_000;
/** A stop still under way is not repeated before this: a bot may take a while to shut down. */
const STOP_RETRY_AFTER_MS = 30_000;
/** A runtime that has not answered a repeated stop or its query by then counts as failed, so the next check tries again. */
const ANSWER_LIMIT_MS = 120_000;
/** A bot that ends again this soon after being started automatically is not started a third time. */
const GIVE_UP_WITHIN_MS = 10 * 60_000;
/** How far back the log is read to tell a self-stop from a stop from outside. */
const LOG_TAIL = 15;

/**
 * Marks a managed instance as meant to run or not; no-op for instances wickwatch does not manage. `byUser`: the user
 * stopped it (or chose not to start it), so its being stopped raises no alert. Any other stop, e.g. a bot that stopped
 * itself, and every start clear that again. A stop by the user is noted (`stop_pending`) until the instance was seen
 * down. While one is noted, nothing marks the instance as meant to run: a start on purpose drops the note first
 * (`startOnPurpose`), so one found afterwards is from a later stop.
 */
export async function setShouldRun(
  db: Db,
  names: string | string[],
  shouldRun: boolean,
  byUser = false,
): Promise<void> {
  const list = Array.isArray(names) ? names : [names];
  if (!list.length) return;
  await db
    .updateTable("instances")
    .set({ should_run: shouldRun ? 1 : 0, stopped_by_user: !shouldRun && byUser ? 1 : 0 })
    .$if(!shouldRun && byUser, (q) => q.set(notePendingStop()))
    .where("name", "in", list)
    .$if(shouldRun, (q) => q.where("stop_pending", "is", null))
    .execute();
}

/** For `set`: notes a stop on purpose, keeping the time of one still pending, so repeating it does not delay the alert. */
export const notePendingStop =
  (now = new Date()) =>
  (eb: ExpressionBuilder<Database, "instances">) => ({
    stop_pending: eb.fn.coalesce("stop_pending", eb.val(now.toISOString())),
  });

/**
 * Starts an instance on purpose: a stop that failed earlier is not tried again. If the start fails, that stop is
 * pending again, as the instance may still run from before.
 */
export async function startOnPurpose<T>(db: Db, name: string, start: () => Promise<T>): Promise<T> {
  const row = await db.selectFrom("instances").select("stop_pending").where("name", "=", name).executeTakeFirst();
  const pending = row?.stop_pending;
  if (!pending) return start();
  await db
    .updateTable("instances")
    .set({ stop_pending: null })
    .where("name", "=", name)
    .where("stop_pending", "=", pending)
    .execute();
  try {
    return await start();
  } catch (error) {
    await db
      .updateTable("instances")
      .set({ stop_pending: pending })
      .where("name", "=", name)
      .where("stop_pending", "is", null)
      .execute();
    throw error;
  }
}

/**
 * Ends a schedule's or the global pause's hold on instances: what the user does (start, stop, deploy) and the emergency stop win over a
 * pause, so the scheduler does not start them when it ends.
 */
export async function endPause(db: Db, name: string): Promise<void> {
  await db
    .updateTable("instances")
    .set({ paused_until: null, pause_reasons: null, held_by_pause: 0 })
    .where("name", "=", name)
    .execute();
}

/**
 * Emergency stop of an account, by hand or by the loss guard. Its instances are first marked as no longer meant to run,
 * so they are not started again after a restart or a schedule's pause; the credentials are read only after that. They
 * count as stopped on purpose: the user knows, and the loss guard raises an alert of its own.
 */
export async function stopAccount(
  db: Db,
  entry: AccountEntry,
  options: Omit<EmergencyStopOptions, "credentials" | "account">,
): Promise<EmergencyStopReport> {
  await db
    .updateTable("instances")
    .set({
      should_run: 0,
      stopped_by_user: 1,
      paused_until: null,
      pause_reasons: null,
      held_by_pause: 0,
    })
    .set(notePendingStop())
    .where("account_id", "=", entry.id)
    .execute();
  return emergencyStopAccount({ ...options, account: entry.number, credentials: await entry.credentials() });
}

/**
 * Keeps managed instances running that are meant to run, like a supervisor. Docker's `on-failure` restarts a bot that
 * crashed, but not one that ended cleanly: after a host or Docker restart the bots received SIGTERM, exited with 0 and
 * stay down. Docker does not tell such a restart from a `docker stop` outside wickwatch, so both count as an
 * interruption: stopping goes through wickwatch (stop, emergency stop, loss guard), which clears "should run" first.
 *
 * Per check, for each managed instance:
 * - running: at the first check after the server started, it is taken over as meant to run (instances that ran
 *   before this was recorded, or were started while wickwatch was down). Later checks leave "should run" alone for
 *   running instances: a stop clears it before the container is down, and taking it over then would start the
 *   instance right up again (seen with the loss guard);
 * - ended cleanly and its log says it stopped itself (broker adapter event `algo_stopped`): no longer meant to run;
 * - ended cleanly otherwise, while meant to run: started again, audited; if it ends again within ten minutes of an
 *   automatic start, wickwatch gives up and records that instead of looping.
 *
 * Also stops instances again whose stop failed (`stop_pending`), during the global pause too: a bot that runs on after
 * an emergency stop may trade. The overview raises an alert meanwhile.
 *
 * An instance in the runtime's "error" state (a real crash, e.g. an exit code other than a stop signal's) is left to
 * the restart policy.
 */
export class InstanceKeeper {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private readonly autostartedAt = new Map<string, number>();
  /** Running instances are taken over only once, see the class comment. */
  private tookOver = false;
  /** By name, the pending stop whose instance was down at the latest check. */
  private readonly seenDown = new Map<string, string>();
  /** The runtime is being asked for the pending stops: a second answer to the same moment is no second check. */
  private listing = false;
  /** Instances being stopped again right now. */
  private readonly stopping = new Set<string>();

  constructor(
    private readonly opts: {
      db: Db;
      runtime: RuntimeAdapter;
      log: FastifyBaseLogger;
      intervalMs?: number;
      answerLimitMs?: number;
      now?: () => number;
      /** While the global pause holds, nothing is started. */
      paused?: () => boolean;
      /** Prefix of the labels that tell which configuration an instance runs. */
      labelPrefix: string;
    },
  ) {}

  start(): void {
    void this.check();
    this.timer = setInterval(() => void this.check(), this.opts.intervalMs ?? INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async check(): Promise<void> {
    // Side by side: a stop that hangs holds up neither the automatic starts nor the stops of other instances.
    await Promise.all([this.retryStops(), this.keepRunning()]);
  }

  private async keepRunning(): Promise<void> {
    if (this.running || this.opts.paused?.()) return;
    this.running = true;
    try {
      await this.checkOnce();
    } catch (error) {
      this.opts.log.warn({ err: error }, "Instance keeper check failed");
    } finally {
      this.running = false;
    }
  }

  private async retryStops(): Promise<void> {
    const { db, runtime, log } = this.opts;
    if (this.listing) return;
    this.listing = true;
    try {
      const rows = await db
        .selectFrom("instances")
        .select(["name", "stop_pending"])
        .where("stop_pending", "is not", null)
        .execute();
      if (!rows.length) return;
      const byRef = new Map((await this.answered(runtime.list())).map((i) => [i.ref, i]));
      this.listing = false;
      await Promise.all(
        rows.map(async ({ name, stop_pending: since }) => {
          if (since) await this.retryStop(name, since, byRef.get(name));
        }),
      );
    } catch (error) {
      log.warn({ err: error }, "Checking the instances still to be stopped failed; trying again next check");
    } finally {
      this.listing = false;
    }
  }

  private async retryStop(name: string, since: string, instance: RuntimeInstance | undefined): Promise<void> {
    const { db, runtime, log } = this.opts;
    if (instance && !mayTrade(instance)) return this.down(name, since);
    if (instance) this.seenDown.delete(name);
    const now = (this.opts.now ?? Date.now)();
    if (now - Date.parse(since) < STOP_RETRY_AFTER_MS || this.stopping.has(name)) return;
    // Started on purpose meanwhile.
    const row = await db.selectFrom("instances").select("stop_pending").where("name", "=", name).executeTakeFirst();
    if (row?.stop_pending !== since) return;
    this.stopping.add(name);
    try {
      await this.answered(runtime.stop(name));
    } catch (error) {
      if (isAdapterError(error) && error.code === "not_found") await this.down(name, since);
      else log.error({ err: error, instance: name }, "Instance is to be stopped but may still run; trying again");
      return;
    } finally {
      this.stopping.delete(name);
    }
    log.info({ instance: name }, "Instance whose stop had failed was stopped");
    await audit(db, { action: "instance.stop_retry", target: name, details: { ok: true } });
    // The runtime leaves out an instance it could not read, so a missing one counts as down only by its stop.
    if (!instance) await this.down(name, since);
    else await this.startIfWanted(name);
  }

  /** The Docker client sets no time limit of its own; without one, a lost answer would end the retries for good. */
  private async answered<T>(answer: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("No answer from the runtime"));
      }, this.opts.answerLimitMs ?? ANSWER_LIMIT_MS);
      timer.unref();
    });
    try {
      return await Promise.race([answer, limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Started on purpose while its repeated stop was under way: the runtime saw it still up, then it went down. */
  private async startIfWanted(name: string): Promise<void> {
    const { db, runtime, log } = this.opts;
    const row = await db.selectFrom("instances").select("stop_pending").where("name", "=", name).executeTakeFirst();
    if (!row || row.stop_pending !== null || this.opts.paused?.()) return;
    try {
      await runtime.start(name);
      log.info({ instance: name }, "Instance started while it was being stopped again; started it once more");
      await audit(db, { action: "instance.autostart", target: name, details: { ok: true } });
    } catch (error) {
      log.error({ err: error, instance: name }, "Instance started while it was being stopped again may be down");
    }
  }

  /**
   * The stop is done once the instance was down at two checks in a row: one being restarted or replaced is down for a
   * moment, too, and comes up again.
   */
  private async down(name: string, since: string): Promise<void> {
    if (this.seenDown.get(name) !== since) {
      this.seenDown.set(name, since);
      return;
    }
    this.seenDown.delete(name);
    await this.opts.db
      .updateTable("instances")
      .set({ stop_pending: null })
      .where("name", "=", name)
      .where("stop_pending", "=", since)
      .execute();
  }

  private async checkOnce(): Promise<void> {
    const { db, runtime, log } = this.opts;
    let instances: RuntimeInstance[];
    try {
      instances = await runtime.list();
    } catch {
      // Runtime not reachable (e.g. Docker restarting): nothing to judge until it is back.
      return;
    }
    await syncAlgos(db, instances, this.opts.labelPrefix, new Date((this.opts.now ?? Date.now)())).catch(
      (error: unknown) => {
        log.warn({ err: error }, "Noting the algos of the instances failed; trying again next check");
      },
    );
    const byRef = new Map(instances.map((i) => [i.ref, i]));
    const rows = await db
      .selectFrom("instances")
      .select(["name", "should_run", "paused_until", "stop_pending"])
      .execute();
    for (const row of rows) {
      const instance = byRef.get(row.name);
      if (!instance) continue;
      if (isUp(instance.status)) {
        // A paused one is the scheduler's: it may still be stopping it. One whose stop failed is not meant to run.
        if (!row.should_run && !row.paused_until && !row.stop_pending && !this.tookOver)
          await setShouldRun(db, row.name, true);
        continue;
      }
      // Only clean ends ("stopped" with an exit code); "created" never ran, "error" is left to the restart policy.
      if (!row.should_run || instance.status !== "stopped" || instance.exitCode === undefined) continue;
      if (await this.stoppedItself(instance.ref)) {
        await setShouldRun(db, row.name, false);
        log.info({ instance: row.name }, "Instance stopped itself; it will not be started again automatically");
        continue;
      }
      await this.startAgain(row.name);
    }
    this.tookOver = true;
  }

  /** The runtime must come with the broker's log events (withLogEvents), as the one from createAdapters does. */
  private async stoppedItself(ref: string): Promise<boolean> {
    try {
      for await (const line of this.opts.runtime.logs(ref, { tail: LOG_TAIL })) {
        if (line.event === "algo_stopped") return true;
      }
    } catch {
      // Without a log, treat it as interrupted.
    }
    return false;
  }

  private async startAgain(name: string): Promise<void> {
    const { db, runtime, log } = this.opts;
    // The global pause may have begun while this check ran (it flags the instance first, but the rows were read before).
    if (this.opts.paused?.()) return;
    const now = (this.opts.now ?? Date.now)();
    const last = this.autostartedAt.get(name);
    if (last !== undefined && now - last < GIVE_UP_WITHIN_MS) {
      await setShouldRun(db, name, false);
      this.autostartedAt.delete(name);
      log.warn({ instance: name }, "Instance ended again right after an automatic start; not starting it again");
      await audit(db, { action: "instance.autostart_gave_up", target: name, details: { ok: false } });
      return;
    }
    try {
      await runtime.start(name);
      this.autostartedAt.set(name, now);
      log.info({ instance: name }, "Instance was interrupted (e.g. host or Docker restart); started it again");
      await audit(db, { action: "instance.autostart", target: name, details: { ok: true } });
    } catch (error) {
      log.warn({ err: error, instance: name }, "Starting an interrupted instance failed; trying again next check");
    }
  }
}

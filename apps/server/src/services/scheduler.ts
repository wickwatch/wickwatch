import { pauseWindows, type PauseWindow, type RuntimeAdapter, type ScheduleRules } from "@wickwatch/core";
import { isUp } from "@wickwatch/core/rules";
import type { Updateable } from "kysely";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db";
import { setShouldRun } from "./instance-keeper";
import type { InstancesTable } from "../db/schema";
import { auditOutcome } from "./audit";
import type { NewsCalendar } from "./news-calendar";
import { DAY_MS, holidayDays, rulesOf } from "./schedules";

const INTERVAL_MS = 30_000;

/**
 * Pauses the instances that have a schedule: when one of its pauses begins (weekend, holiday, news), a running
 * instance is stopped and marked as paused, which raises no alert and is not started by the instance keeper; when the
 * pause ends, only the instances it paused are started again. Each pause is handled once: an instance started or
 * stopped by hand during it stays as the user left it. Positions stay open; the bots take them over when they start.
 */
export class Scheduler {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private again = false;
  private readonly now: () => Date;

  constructor(
    private readonly options: {
      db: Db;
      runtime: RuntimeAdapter;
      news: NewsCalendar;
      log: FastifyBaseLogger;
      intervalMs?: number;
      now?: () => Date;
      /** While the global pause holds, the scheduler rests; resuming runs a check. */
      paused?: () => boolean;
      /** After each check, e.g. to follow the paused accounts. */
      checked?: () => Promise<void>;
    },
  ) {
    this.now = options.now ?? (() => new Date());
  }

  start(): void {
    void this.check();
    this.timer = setInterval(() => void this.check(), this.options.intervalMs ?? INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** A check asked for while one runs (e.g. by a resume) runs right after it: the running one read the rows before. */
  async check(): Promise<void> {
    if (this.options.paused?.()) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        try {
          await this.checkOnce();
          await this.options.checked?.();
        } catch (error) {
          this.options.log.warn({ err: error }, "Schedule check failed");
        }
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- set by a check() during the await
      } while (this.again && !this.options.paused?.());
    } finally {
      this.running = false;
    }
  }

  private async checkOnce(): Promise<void> {
    const { db, runtime, news, log } = this.options;
    // The instances with schedules, and those a pause is still marked on.
    const rows = await db
      .selectFrom("instances")
      .leftJoin("instance_schedules", "instance_schedules.instance_id", "instances.id")
      .leftJoin("schedules", "schedules.id", "instance_schedules.schedule_id")
      .select([
        "instances.name",
        "instances.schedule_window",
        "instances.paused_until",
        "instances.stop_pending",
        "instances.stopped_by_user",
        "schedules.rules",
      ])
      .where((eb) =>
        eb.or([
          eb("schedules.id", "is not", null),
          eb("instances.paused_until", "is not", null),
          eb("instances.schedule_window", "is not", null),
        ]),
      )
      .execute();
    if (!rows.length) return;
    const instances = new Map<
      string,
      {
        window: string | null;
        until: string | null;
        stopPending: boolean;
        stoppedByUser: number;
        rules: ScheduleRules[];
      }
    >();
    for (const row of rows) {
      const entry = instances.get(row.name) ?? {
        window: row.schedule_window,
        until: row.paused_until,
        stopPending: row.stop_pending !== null,
        stoppedByUser: row.stopped_by_user,
        rules: [],
      };
      const rules = row.rules === null ? undefined : rulesOf(row.rules);
      if (rules) entry.rules.push(rules);
      instances.set(row.name, entry);
    }

    const now = this.now();
    const all = [...instances.values()].flatMap((i) => i.rules);
    if (all.some((r) => r.news)) await news.refresh();
    const events = all.some((r) => r.news)
      ? await news.events(new Date(now.getTime() - DAY_MS), new Date(now.getTime() + DAY_MS))
      : [];
    const calendars = await holidayDays(db, all);
    const until = new Date(now.getTime() + 1);
    // Paused while any of its schedules pauses: one pause over all of them.
    const plan = [...instances].map(([name, i]) => ({
      name,
      ...i,
      pause: pauseWindows(i.rules, events, now, until, calendars)[0],
    }));
    // The runtime is asked only when a pause begins for one of them.
    const beginning = plan.some((p) => p.pause && p.window !== p.pause.start);
    const status = new Map(beginning ? (await runtime.list()).map((i) => [i.ref, i.status]) : []);

    for (const { name, window, until: pausedUntil, stopPending, stoppedByUser, pause } of plan) {
      try {
        if (pause && window !== pause.start) {
          // One that is to be stopped anyway is not the schedule's to start again; the instance keeper stops it.
          if (isUp(status.get(name)) && !stopPending) await this.pause(name, pause, stoppedByUser);
          else await this.set(name, { schedule_window: pause.start });
        } else if (pause && pausedUntil && pausedUntil !== pause.end) {
          // The pause grew, e.g. news right after a weekend.
          await this.options.db
            .updateTable("instances")
            .set({ paused_until: pause.end, pause_reasons: pause.reasons.join(",") })
            .where("name", "=", name)
            // Not when the user or an emergency stop ended the pause meanwhile.
            .where("paused_until", "=", pausedUntil)
            .execute();
        } else if (!pause && pausedUntil) {
          await this.resume(name);
        } else if (!pause && window) {
          await this.set(name, { schedule_window: null });
        }
      } catch (error) {
        log.warn({ err: error, instance: name }, "Schedule action failed");
      }
    }
  }

  private async set(name: string, values: Updateable<InstancesTable>): Promise<void> {
    await this.options.db.updateTable("instances").set(values).where("name", "=", name).execute();
  }

  /**
   * Not meant to run and stopped on purpose, in one step before the stop, so neither the instance keeper nor an alert
   * reacts to it; `paused_until` marks it as the scheduler's to start again. One stopped by the user or an emergency
   * stop since the check read it (`stoppedByUser`) stays theirs: stopping the instances before it takes a while.
   */
  private async pause(name: string, pause: PauseWindow, stoppedByUser: number): Promise<void> {
    const { numUpdatedRows } = await this.options.db
      .updateTable("instances")
      .set({
        should_run: 0,
        stopped_by_user: 1,
        stop_pending: this.now().toISOString(),
        schedule_window: pause.start,
        paused_until: pause.end,
        pause_reasons: pause.reasons.join(","),
      })
      .where("name", "=", name)
      .where("stop_pending", "is", null)
      .where("stopped_by_user", "=", stoppedByUser)
      .executeTakeFirst();
    if (!numUpdatedRows) {
      await this.set(name, { schedule_window: pause.start });
      return;
    }
    await auditOutcome(
      this.options.db,
      { action: "instance.schedule_pause", target: name },
      () => this.options.runtime.stop(name),
      () => ({
        until: pause.end,
        reasons: pause.reasons,
        labels: [...(pause.holidays ?? []).map((h) => h.en), ...pause.labels],
      }),
    );
  }

  private async resume(name: string): Promise<void> {
    // The global pause may have begun while this check ran: its end starts the instance instead.
    if (this.options.paused?.()) return;
    // Nor one stopped by the user or an emergency stop meanwhile, which ends the pause.
    const { numUpdatedRows } = await this.options.db
      .updateTable("instances")
      .set({ stop_pending: null })
      .where("name", "=", name)
      .where("paused_until", "is not", null)
      .executeTakeFirst();
    if (!numUpdatedRows) return;
    try {
      await auditOutcome(this.options.db, { action: "instance.schedule_resume", target: name }, () =>
        this.options.runtime.start(name),
      );
    } finally {
      // Meant to run either way: if the start failed, the "stopped" alert says so. Not when stopped meanwhile.
      await setShouldRun(this.options.db, name, true);
      await this.set(name, { schedule_window: null, paused_until: null, pause_reasons: null });
    }
  }
}

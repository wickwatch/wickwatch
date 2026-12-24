import type { LogLine, LogOptions, RuntimeAdapter, RuntimeInstance } from "@wickwatch/core";
import { describe, expect, it, vi } from "vitest";
import { LogTracker, withLogEvents } from "../src/services/log-tracker";

const STARTED = "2026-09-28T16:33:30.000Z";
const line = (time: string, text: string): LogLine => ({ time, text, level: "info" });
const running = (startedAt = STARTED): RuntimeInstance => ({
  ref: "ww-probe",
  labels: {},
  status: "running",
  startedAt,
  restartCount: 0,
});

/** A runtime whose log is `lines`; records the options of every read. */
function fakeRuntime(lines: LogLine[]) {
  const reads: LogOptions[] = [];
  const runtime = {
    id: "fake",
    async *logs(_ref: string, opts: LogOptions = {}) {
      reads.push(opts);
      const since = opts.since ? Math.floor(Date.parse(opts.since) / 1000) * 1000 : 0;
      const found = lines.filter((l) => Date.parse(l.time) >= since);
      yield* typeof opts.tail === "number" ? found.slice(-opts.tail) : found;
    },
  } as unknown as RuntimeAdapter;
  return { runtime, reads, lines };
}

const classify = (text: string) =>
  text.startsWith("lost")
    ? "connection_lost"
    : text.startsWith("restored")
      ? "connection_restored"
      : text.startsWith("crash")
        ? "algo_crashed"
        : undefined;

describe("withLogEvents", () => {
  it("adds the broker's events to log lines and raises a lost connection to a warning", async () => {
    const { runtime } = fakeRuntime([
      line("2026-09-28T16:34:50.272Z", "lost"),
      line("2026-09-28T16:35:18.318Z", "restored"),
      line("2026-09-28T16:35:21.356Z", "tick"),
    ]);
    const lines: LogLine[] = [];
    for await (const l of withLogEvents(runtime, { logEvent: classify }).logs("ww-probe")) lines.push(l);
    expect(lines.map((l) => [l.event, l.level])).toEqual([
      ["connection_lost", "warn"],
      ["connection_restored", "info"],
      [undefined, "info"],
    ]);
    expect(withLogEvents(runtime, {})).toBe(runtime);

    const redacted: LogLine[] = [];
    const hide = withLogEvents(runtime, { redactLog: (text) => text.replace("lost", "•••") });
    for await (const l of hide.logs("ww-probe")) redacted.push(l);
    expect(redacted.map((l) => l.text)).toEqual(["•••", "restored", "tick"]);
  });
});

/** The log states of `read`. */
const states = async (tracker: LogTracker, instances: RuntimeInstance[]) => (await tracker.read(instances)).states;

describe("LogTracker", () => {
  it("reports a lost connection until the log says it is back", async () => {
    const { runtime, reads, lines } = fakeRuntime([line("2026-09-28T16:33:36.000Z", "tick")]);
    const tracker = new LogTracker(withLogEvents(runtime, { logEvent: classify }));

    expect(await states(tracker, [running()])).toEqual(new Map());
    expect(reads[0]).toMatchObject({ since: STARTED });

    lines.push(line("2026-09-28T16:34:50.272Z", "lost"), line("2026-09-28T16:34:51.374Z", "tick"));
    expect(await states(tracker, [running()])).toEqual(
      new Map([["ww-probe", { connectionLostSince: "2026-09-28T16:34:50.272Z" }]]),
    );
    // Only the lines since the last one read.
    expect(reads[1]).toMatchObject({ since: "2026-09-28T16:33:36.000Z" });

    // Still lost: the next read starts after the event, the time it was lost stays.
    lines.push(line("2026-09-28T16:35:01.000Z", "tick"));
    expect(await states(tracker, [running()])).toEqual(
      new Map([["ww-probe", { connectionLostSince: "2026-09-28T16:34:50.272Z" }]]),
    );

    lines.push(line("2026-09-28T16:35:18.318Z", "restored"));
    expect(await states(tracker, [running()])).toEqual(new Map());
  });

  it("counts crashes once, although the runtime sends lines of the same second again", async () => {
    const { runtime, lines } = fakeRuntime([
      line("2026-09-28T16:39:01.899Z", "crash one"),
      line("2026-09-28T16:39:01.899Z", "tick"),
    ]);
    const tracker = new LogTracker(withLogEvents(runtime, { logEvent: classify }));
    const crashes = async () => (await states(tracker, [running()])).get("ww-probe")?.crashes;

    expect(await crashes()).toEqual({ count: 1, lastAt: "2026-09-28T16:39:01.899Z", lastText: "crash one" });
    // The same second again, plus a new crash in it.
    lines.push(line("2026-09-28T16:39:01.950Z", "crash two"));
    expect(await crashes()).toMatchObject({ count: 2, lastText: "crash two" });
    expect(await crashes()).toMatchObject({ count: 2 });
    lines.push(line("2026-09-28T16:39:06.902Z", "crash three"));
    expect(await crashes()).toEqual({ count: 3, lastAt: "2026-09-28T16:39:06.902Z", lastText: "crash three" });
    expect(await crashes()).toMatchObject({ count: 3 });
  });

  it("keeps the latest sign of life and when the connection was lost after it", async () => {
    const { runtime, lines } = fakeRuntime([line("2026-09-28T16:34:00.000Z", 'Info | WW-ALIVE {"every":900}')]);
    const tracker = new LogTracker(withLogEvents(runtime, { logEvent: classify }));
    const state = async () => (await states(tracker, [running()])).get("ww-probe");
    expect(await state()).toEqual({ alive: { at: "2026-09-28T16:34:00.000Z", every: 900 } });

    lines.push(line("2026-09-28T16:40:00.000Z", "lost"), line("2026-09-28T16:41:00.000Z", "restored"));
    expect(await state()).toEqual({
      alive: {
        at: "2026-09-28T16:34:00.000Z",
        every: 900,
        offline: [{ from: "2026-09-28T16:40:00.000Z", to: "2026-09-28T16:41:00.000Z" }],
      },
    });
    lines.push(line("2026-09-28T16:45:00.000Z", 'Info | WW-ALIVE {"every":900}'));
    expect((await state())?.alive).toEqual({ at: "2026-09-28T16:45:00.000Z", every: 900 });
  });

  describe("in a log with more new lines than are read at once", () => {
    const ALIVE = 'Info | WW-ALIVE {"every":900}';
    const time = (s: number) => new Date(Date.parse(STARTED) + s * 1000).toISOString();
    const ticks = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => line(time(from + i), "tick"));
    const aliveOf = async (tracker: LogTracker) => (await states(tracker, [running()])).get("ww-probe")?.alive;

    it("finds the last sign of life at the first read, with a connection lost after it", async () => {
      const { runtime, lines } = fakeRuntime([
        line(time(1), ALIVE),
        line(time(5), "lost"),
        line(time(9), "restored"),
        line(time(10), "lost"),
        ...ticks(11, 1500),
      ]);
      const tracker = new LogTracker(withLogEvents(runtime, { logEvent: classify }));
      const alive = { at: time(1), every: 900, offline: [{ from: time(5), to: time(9) }] };
      const state = async () => (await states(tracker, [running()])).get("ww-probe");
      expect(await state()).toEqual({ alive, connectionLostSince: time(10) });
      lines.push(line(time(1600), "restored"));
      expect(await state()).toEqual({
        alive: { ...alive, offline: [...alive.offline, { from: time(10), to: time(1600) }] },
      });
    });

    it("keeps reporting the last sign of life while every read leaves lines out", async () => {
      const { runtime, lines } = fakeRuntime([line(time(1), ALIVE), ...ticks(10, 1500)]);
      const tracker = new LogTracker(runtime);
      expect(await aliveOf(tracker)).toMatchObject({ at: time(1) });
      lines.push(...ticks(1510, 1500));
      expect(await aliveOf(tracker)).toMatchObject({ at: time(1) });
      lines.push(line(time(3010), ALIVE), ...ticks(3011, 1500));
      expect(await aliveOf(tracker)).toMatchObject({ at: time(3010) });
    });

    it("searches one log at a time", async () => {
      const { runtime } = fakeRuntime([line(time(1), ALIVE), ...ticks(10, 2500)]);
      let open = 0;
      let most = 0;
      const counted = new Proxy(runtime, {
        get: (target, key) =>
          key === "logs"
            ? async function* (ref: string, opts: LogOptions) {
                if (opts.tail === "all") most = Math.max(most, ++open);
                yield* target.logs(ref, opts);
                if (opts.tail === "all") open--;
              }
            : (Reflect.get(target, key) as unknown),
      });
      const instances = ["a", "b", "c"].map((ref) => ({ ...running(), ref }));
      expect((await states(new LogTracker(counted), instances)).size).toBe(3);
      expect(most).toBe(1);
    });

    it("says when the search fails, and tries again later", async () => {
      const { runtime, reads } = fakeRuntime([line(time(1), ALIVE), ...ticks(10, 1500)]);
      let fail = true;
      const flaky = new Proxy(runtime, {
        get: (target, key) =>
          key === "logs"
            ? (ref: string, opts: LogOptions) => {
                if (fail && opts.tail === "all") throw new Error("gone");
                return target.logs(ref, opts);
              }
            : (Reflect.get(target, key) as unknown),
      });
      const log = { warn: vi.fn() };
      const tracker = new LogTracker(flaky, log);
      const clock = vi.spyOn(Date, "now");
      try {
        const start = Date.parse(time(2000));
        clock.mockReturnValue(start);
        expect(await aliveOf(tracker)).toBeUndefined();
        expect(await aliveOf(tracker)).toBeUndefined();
        expect(log.warn).toHaveBeenCalledTimes(1);
        fail = false;
        clock.mockReturnValue(start + 5 * 60_000);
        expect(await aliveOf(tracker)).toMatchObject({ at: time(1) });
        await aliveOf(tracker);
        expect(reads.filter((r) => r.tail === "all")).toHaveLength(1);
      } finally {
        clock.mockRestore();
      }
    });
  });

  it("counts a lost connection only from the last sign of life on, and keeps a limited number", async () => {
    const at = (s: number) => new Date(Date.parse(STARTED) + s * 1000).toISOString();
    const { runtime, lines } = fakeRuntime([
      line(at(1), "lost"),
      line(at(100), 'WW-ALIVE {"every":900}'),
      line(at(160), "restored"),
    ]);
    const tracker = new LogTracker(withLogEvents(runtime, { logEvent: classify }));
    const alive = async () => (await states(tracker, [running()])).get("ww-probe")?.alive;
    expect((await alive())?.offline).toEqual([{ from: at(100), to: at(160) }]);
    for (let i = 0; i < 200; i++) lines.push(line(at(200 + 2 * i), "lost"), line(at(201 + 2 * i), "restored"));
    expect((await alive())?.offline).toHaveLength(100);
  });

  it("starts from scratch when the instance was restarted or stopped", async () => {
    const { runtime, lines } = fakeRuntime([line("2026-09-28T16:34:50.272Z", "lost")]);
    const tracker = new LogTracker(withLogEvents(runtime, { logEvent: classify }));
    expect((await states(tracker, [running()])).size).toBe(1);

    expect(await states(tracker, [{ ...running(), status: "stopped" }])).toEqual(new Map());

    // A new start only reads its own lines.
    lines.push(line("2026-09-28T17:00:05.000Z", "tick"));
    expect(await states(tracker, [running("2026-09-28T17:00:00.000Z")])).toEqual(new Map());
  });

  it("gives the last line it read, and reads it separately only for instances it did not read", async () => {
    const last = line("2026-09-28T16:34:50.272Z", "last");
    const { runtime, reads } = fakeRuntime([line("2026-09-28T16:33:36.000Z", "tick"), last]);
    const tracker = new LogTracker(runtime);
    const stopped = { ...running(), ref: "ww-stopped", status: "stopped" as const };

    const { lastLines } = await tracker.read([running(), stopped]);
    expect(lastLines).toEqual(
      new Map([
        ["ww-probe", last],
        ["ww-stopped", last],
      ]),
    );
    expect(reads).toEqual([{ tail: 1000, since: STARTED }, { tail: 1 }]);
  });

  it("keeps what it knew when the log cannot be read", async () => {
    const { runtime } = fakeRuntime([line("2026-09-28T16:34:50.272Z", "lost")]);
    const annotated = withLogEvents(runtime, { logEvent: classify });
    let broken = false;
    let failedReads = 0;
    const flaky = new Proxy(annotated, {
      get: (target, key) =>
        key === "logs" && broken
          ? () => {
              failedReads++;
              throw new Error("gone");
            }
          : (Reflect.get(target, key) as unknown),
    });
    const tracker = new LogTracker(flaky);
    expect((await states(tracker, [running()])).size).toBe(1);
    broken = true;
    const { states: kept, lastLines } = await tracker.read([running()]);
    expect(kept.size).toBe(1);
    // Not read a second time for the last line: that would fail just the same.
    expect(lastLines).toEqual(new Map());
    expect(failedReads).toBe(1);
  });
});

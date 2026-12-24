import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LogLine, LogRule, RuntimeAdapter, RuntimeInstance } from "@wickwatch/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LogRules, logRuleEvents } from "../src/services/log-rules";
import { loginAs, startApp, type TestApp } from "./helpers";

let t: TestApp;
let admin: string;
let algo: string;

const START = Date.parse("2026-11-03T08:00:00.000Z");
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();

beforeEach(async () => {
  t = await startApp({ ALGOS_DIR: mkdtempSync(join(tmpdir(), "ww-algos-")) });
  admin = await loginAs(t, "admin");
  const upload = await t.app.inject({
    method: "POST",
    url: "/api/v1/algos?fileName=alpha.algo",
    headers: { cookie: admin, "content-type": "application/octet-stream" },
    payload: Buffer.from("alpha-v1"),
  });
  const { id, name } = upload.json<{ id: number; name: string }>();
  algo = name;
  const account = await t.db
    .selectFrom("accounts")
    .select("id")
    .where("number", "=", "1111111")
    .executeTakeFirstOrThrow();
  const created = await inject("POST", "/managed-instances", {
    name: "bot-a",
    accountId: account.id,
    config: { algoId: id, symbol: "GER40", period: "m5", parameters: {}, attribution: { mode: "auto" } },
  });
  expect(created.statusCode).toBe(201);
});
afterEach(async () => {
  await t.app.close();
});

const inject = (method: "GET" | "POST" | "PUT", url: string, payload?: object, cookie = admin) =>
  t.app.inject({ method, url: `/api/v1${url}`, headers: { cookie }, ...(payload ? { payload } : {}) });

const rule = (overrides: Partial<LogRule> = {}): LogRule => ({
  pattern: "Interner Takt des Bots hängt",
  regex: false,
  waitSeconds: 120,
  action: "restart",
  withOpenPosition: true,
  cooldownMinutes: 30,
  maxPerDay: 6,
  ...overrides,
});
const saveRules = (...rules: LogRule[]) => inject("PUT", `/algo-settings/${algo}`, { logRules: rules });

const line = (seconds: number, text: string): LogLine => ({ time: at(seconds), text, level: "info" });
const HANG = "Interner Takt des Bots hängt";

/** The service on a runtime with one running instance "bot-a", with its log and clock in the test's hands. */
function harness(
  openPositions: () => Promise<number | undefined> = async () => 0,
  silent: () => Promise<ReadonlySet<string>> = async () => new Set(),
) {
  const lines: LogLine[] = [];
  const instance: RuntimeInstance = {
    ref: "bot-a",
    status: "running",
    labels: {},
    restartCount: 0,
    startedAt: at(-3600),
  };
  const runtime = {
    list: async () => [instance],
    logs: async function* (_ref: string, options?: { since?: string }) {
      for (const l of lines) if (!options?.since || l.time >= options.since) yield l;
    },
    restart: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  };
  let now = START;
  const service = new LogRules({
    db: t.db,
    runtime: runtime as unknown as RuntimeAdapter,
    openPositions,
    silent,
    log: { error: vi.fn(), warn: vi.fn() } as never,
    now: () => new Date(now),
  });
  return {
    runtime,
    instance,
    /** Log lines this many seconds after START. */
    write: (...entries: [number, string][]) => lines.push(...entries.map(([seconds, text]) => line(seconds, text))),
    /** A check this many seconds after START. */
    checkAt: async (seconds: number) => {
      now = START + seconds * 1000;
      await service.check();
    },
    events: () => logRuleEvents(t.db, new Date(now), 3_600_000),
  };
}

describe("log rules", () => {
  it("restarts on a matching line once per cooldown, leaves lines from before alone, and says so", async () => {
    await saveRules(rule());
    const h = harness();
    h.write([-10, `${HANG} seit 30 Sek. (vor dem Start)`]);
    await h.checkAt(0);
    expect(h.runtime.restart).not.toHaveBeenCalled();

    h.write([5, "03/11 | Info | ⚠️ INTERNER TAKT DES BOTS HÄNGT seit ca. 30 Sek."]);
    await h.checkAt(10);
    expect(h.runtime.restart).toHaveBeenCalledWith("bot-a");

    // Within the cooldown: nothing.
    h.write([60, HANG]);
    await h.checkAt(70);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);

    expect((await h.events()).get("bot-a")).toMatchObject({ variant: "restarted", count: 1, pattern: HANG });
    const audited = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "instance.log_rule")
      .execute();
    expect(audited.map((a) => JSON.parse(a.details ?? "{}") as unknown)).toEqual([
      { ok: true, pattern: HANG, action: "restart" },
    ]);
  });

  it("waits for the recovery line and acts only without it", async () => {
    await saveRules(rule({ recoveryPattern: "Takt läuft wieder", waitSeconds: 60 }));
    const h = harness();
    await h.checkAt(0);
    h.write([5, HANG], [30, "✅ Interner Takt läuft wieder (Pause ca. 55 Sek)."]);
    await h.checkAt(10);
    await h.checkAt(120);
    expect(h.runtime.restart).not.toHaveBeenCalled();

    h.write([200, HANG]);
    await h.checkAt(210);
    expect(h.runtime.restart).not.toHaveBeenCalled();
    await h.checkAt(261);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
  });

  it("does not try a failed action again within the cooldown", async () => {
    await saveRules(rule());
    const h = harness();
    h.runtime.restart.mockRejectedValueOnce(new Error("socket proxy down"));
    await h.checkAt(0);
    h.write([5, HANG]);
    await h.checkAt(10);
    h.write([20, HANG]);
    await h.checkAt(30);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
    expect((await h.events()).get("bot-a")?.variant).toBe("failed");
  });

  it("stops for good with a stop rule, and leaves an instance with an open position alone if the rule says so", async () => {
    await saveRules(rule({ pattern: "fatal", action: "stop", withOpenPosition: false }));
    let open: number | undefined = 1;
    const asked = vi.fn(async () => open);
    const h = harness(asked);
    await h.checkAt(0);
    h.write([5, "fatal: broker refused"]);
    await h.checkAt(10);
    expect(h.runtime.stop).not.toHaveBeenCalled();
    expect((await h.events()).get("bot-a")?.variant).toBe("open_position");

    // Asked again only after a minute: each time costs an overview load.
    h.write([20, "fatal again"]);
    await h.checkAt(30);
    expect(asked).toHaveBeenCalledTimes(1);

    open = undefined;
    h.write([70, "fatal again"]);
    await h.checkAt(75);
    expect(h.runtime.stop).not.toHaveBeenCalled();

    open = 0;
    h.write([140, "fatal once more"]);
    await h.checkAt(145);
    expect(h.runtime.stop).toHaveBeenCalledWith("bot-a");
    const row = await t.db
      .selectFrom("instances")
      .select("should_run")
      .where("name", "=", "bot-a")
      .executeTakeFirstOrThrow();
    expect(row.should_run).toBe(0);
  });

  it("says once when the daily limit is reached, and does nothing for an instance that opted out", async () => {
    await saveRules(rule({ cooldownMinutes: 1, maxPerDay: 1 }));
    const h = harness();
    await h.checkAt(0);
    for (const second of [5, 100, 200]) {
      h.write([second, HANG]);
      await h.checkAt(second + 5);
    }
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
    const variants = await t.db.selectFrom("log_rule_actions").select("variant").orderBy("id").execute();
    expect(variants.map((v) => v.variant)).toEqual(["restarted", "limit"]);

    expect((await inject("PUT", "/managed-instances/bot-a/log-rules", { enabled: false })).statusCode).toBe(204);
    await t.db.deleteFrom("log_rule_actions").execute();
    h.write([400, HANG]);
    await h.checkAt(405);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
  });
});

describe("log rules that leave open positions alone", () => {
  const stopRule = () => saveRules(rule({ pattern: "fatal", action: "stop", withOpenPosition: false }));

  it("keep their match while the positions are unknown, and act once they are known", async () => {
    await stopRule();
    const positions = vi.fn(async (): Promise<number | undefined> => undefined);
    const h = harness(positions);
    h.write([1, "fatal"]);
    await h.checkAt(5);
    expect(h.runtime.stop).not.toHaveBeenCalled();
    positions.mockResolvedValue(0);
    await h.checkAt(65);
    expect(h.runtime.stop).toHaveBeenCalledTimes(1);
  });

  it("do not lose their match to another rule that is due as well", async () => {
    await saveRules(
      rule({ pattern: "fatal", action: "stop", withOpenPosition: false }),
      rule({ pattern: "hang", action: "restart", cooldownMinutes: 60 }),
    );
    const positions = vi.fn(async (): Promise<number | undefined> => undefined);
    const h = harness(positions);
    h.write([1, "hang"]);
    await h.checkAt(2);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
    h.write([10, "fatal"]);
    await h.checkAt(15);
    // In its cooldown, and due before the waiting rule.
    h.write([20, "hang"]);
    await h.checkAt(30);
    positions.mockResolvedValue(0);
    await h.checkAt(90);
    expect(h.runtime.stop).toHaveBeenCalledTimes(1);
  });

  it("are not restarted by another rule or for silence while a stop rule waits, and count each wait anew", async () => {
    await saveRules(
      rule({ pattern: "hang", action: "restart" }),
      rule({ pattern: "fatal", action: "stop", withOpenPosition: false }),
    );
    await inject("PUT", "/managed-instances/bot-a/silence", { reaction: "restart", withOpenPosition: true });
    const positions = vi.fn(async (): Promise<number | undefined> => undefined);
    const h = harness(positions, async () => new Set(["bot-a"]));
    h.write([1, "hang"], [2, "fatal"]);
    await h.checkAt(5);
    await h.checkAt(70);
    expect(h.runtime.restart).not.toHaveBeenCalled();
    positions.mockResolvedValue(0);
    await h.checkAt(130);
    expect(h.runtime.stop).toHaveBeenCalledTimes(1);
    expect(h.runtime.restart).not.toHaveBeenCalled();

    // Much later, the broker slow again: its own ten minutes.
    positions.mockResolvedValue(undefined);
    h.write([4000, "fatal"]);
    await h.checkAt(4005);
    positions.mockResolvedValue(0);
    await h.checkAt(4070);
    expect(h.runtime.stop).toHaveBeenCalledTimes(2);
  });

  it("ask again for each check, as the bot may have opened a position since", async () => {
    await saveRules(
      rule({ pattern: "hang", action: "restart", withOpenPosition: false }),
      rule({ pattern: "fatal", action: "stop", withOpenPosition: false }),
    );
    const positions = vi.fn(async (): Promise<number | undefined> => 0);
    const h = harness(positions);
    h.write([1, "hang"]);
    await h.checkAt(2);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
    positions.mockResolvedValue(1);
    h.write([10, "fatal"]);
    await h.checkAt(15);
    expect(h.runtime.stop).not.toHaveBeenCalled();
    expect((await h.events()).get("bot-a")?.variant).toBe("open_position");
  });

  it("do not keep back another rule while they wait", async () => {
    await saveRules(
      rule({ pattern: "fatal", action: "restart", withOpenPosition: false }),
      rule({ pattern: "fatal error", action: "stop" }),
    );
    const h = harness(async () => undefined);
    h.write([1, "fatal error"]);
    await h.checkAt(5);
    expect(h.runtime.stop).toHaveBeenCalledTimes(1);
  });

  it("give up after ten minutes, and keep the user's stop when they stop a bot whose own stop failed", async () => {
    await stopRule();
    const positions = vi.fn(async (): Promise<number | undefined> => undefined);
    const h = harness(positions);
    h.write([1, "fatal"]);
    for (let s = 5; s <= 605; s += 60) await h.checkAt(s);
    positions.mockResolvedValue(0);
    await h.checkAt(700);
    expect(h.runtime.stop).not.toHaveBeenCalled();

    h.write([701, "fatal"]);
    await t.db.updateTable("instances").set({ stopped_by_user: 1 }).where("name", "=", "bot-a").execute();
    await h.checkAt(770);
    expect(h.runtime.stop).toHaveBeenCalledTimes(1);
    const row = await t.db.selectFrom("instances").select("stopped_by_user").where("name", "=", "bot-a").execute();
    expect(row).toEqual([{ stopped_by_user: 1 }]);
  });
});

describe("silent instances", () => {
  const HOUR = 3600;
  const setSilence = (reaction: string, withOpenPosition = false, cookie = admin) =>
    inject("PUT", "/managed-instances/bot-a/silence", { reaction, withOpenPosition }, cookie);
  const silent = vi.fn(async () => new Set(["bot-a"]));
  beforeEach(() => silent.mockClear());

  it("are left alone unless the instance asks for a restart, and nobody loads the overview for it", async () => {
    const h = harness(undefined, silent);
    await h.checkAt(0);
    expect((await setSilence("off")).statusCode).toBe(204);
    await h.checkAt(60);
    expect(silent).not.toHaveBeenCalled();
    expect(h.runtime.restart).not.toHaveBeenCalled();
  });

  it("are restarted at most twice a day, an hour apart, then only an alert says so", async () => {
    await setSilence("restart");
    const h = harness(undefined, silent);
    await h.checkAt(0);
    expect(h.runtime.restart).toHaveBeenCalledWith("bot-a");
    expect((await h.events()).get("bot-a")).toMatchObject({ variant: "restarted", count: 1, silence: true });
    // Asked once a minute at most.
    await h.checkAt(15);
    expect(silent).toHaveBeenCalledTimes(1);
    await h.checkAt(HOUR - 60);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
    await h.checkAt(HOUR + 60);
    expect(h.runtime.restart).toHaveBeenCalledTimes(2);
    await h.checkAt(3 * HOUR);
    await h.checkAt(4 * HOUR);
    expect(h.runtime.restart).toHaveBeenCalledTimes(2);
    expect((await h.events()).get("bot-a")).toMatchObject({ variant: "limit", count: 2, silence: true });
    // The next day (UTC) counts anew.
    await h.checkAt(17 * HOUR);
    expect(h.runtime.restart).toHaveBeenCalledTimes(3);

    const audited = await t.db
      .selectFrom("audit_log")
      .select("details")
      .where("action", "=", "instance.silence_restart")
      .execute();
    expect(audited).toHaveLength(3);
  });

  it("keep running with an open or unknown position unless the setting allows the restart", async () => {
    await setSilence("restart");
    const open = vi.fn<() => Promise<number | undefined>>().mockResolvedValueOnce(undefined).mockResolvedValue(1);
    const h = harness(open, silent);
    await h.checkAt(0);
    expect((await h.events()).size).toBe(0);
    await h.checkAt(60);
    expect(h.runtime.restart).not.toHaveBeenCalled();
    expect((await h.events()).get("bot-a")).toMatchObject({ variant: "open_position", silence: true });
    await setSilence("restart", true);
    await h.checkAt(120);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
  });

  it("are not restarted shortly after a log rule did, nor the other way round, but a stop rule still stops", async () => {
    await setSilence("restart");
    await saveRules(rule(), rule({ pattern: "fatal", action: "stop" }));
    const h = harness(undefined, silent);
    silent.mockResolvedValueOnce(new Set<string>());
    await h.checkAt(0);
    h.write([65, HANG]);
    // Both are due in the same check: the log rule comes first.
    await h.checkAt(70);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
    expect((await h.events()).get("bot-a")?.silence).toBeUndefined();

    await h.checkAt(70 + HOUR + 1);
    expect(h.runtime.restart).toHaveBeenCalledTimes(2);
    expect((await h.events()).get("bot-a")?.silence).toBe(true);
    h.write([HOUR + 100, HANG]);
    await h.checkAt(HOUR + 110);
    expect(h.runtime.restart).toHaveBeenCalledTimes(2);
    h.write([HOUR + 120, "fatal"]);
    await h.checkAt(HOUR + 130);
    expect(h.runtime.stop).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the emergency stop or the user stopped it", { stopped_by_user: 1 }],
    ["a schedule pauses it", { paused_until: "2026-11-04T08:00:00.000Z" }],
    ["everything is paused", { held_by_pause: 1 }],
    ["the setting was changed", { on_silence: "alert" as const }],
  ])("are not restarted when meanwhile %s", async (_case, values) => {
    await setSilence("restart");
    // While the open positions are asked for, the instance is held; its container may still be running.
    const h = harness(async () => {
      await t.db.updateTable("instances").set(values).where("name", "=", "bot-a").execute();
      return 0;
    }, silent);
    await h.checkAt(0);
    expect(h.runtime.restart).not.toHaveBeenCalled();
    expect((await h.events()).size).toBe(0);
  });

  it("are not started again when they stopped meanwhile, and stopped when that came during the restart", async () => {
    await setSilence("restart");
    const h = harness(async () => 0, silent);
    h.instance.status = "stopped";
    await h.checkAt(0);
    expect(h.runtime.restart).not.toHaveBeenCalled();

    h.instance.status = "running";
    h.runtime.restart.mockImplementationOnce(async () => {
      await t.db.updateTable("instances").set({ stopped_by_user: 1 }).where("name", "=", "bot-a").execute();
    });
    await h.checkAt(60);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
    expect(h.runtime.stop).toHaveBeenCalledWith("bot-a");
  });

  it("do not keep a log rule from asking for the open positions", async () => {
    await setSilence("restart");
    await saveRules(rule({ pattern: "fatal", action: "stop", withOpenPosition: false }));
    let open = 1;
    const h = harness(async () => open, silent);
    await h.checkAt(0);
    open = 0;
    h.write([5, "fatal"]);
    await h.checkAt(15);
    expect(h.runtime.stop).toHaveBeenCalledTimes(1);
  });

  it("are stopped again after a restart that failed, and noted for the instance keeper when that fails too", async () => {
    await setSilence("restart");
    const h = harness(async () => 0, silent);
    h.runtime.restart.mockImplementationOnce(async () => {
      await t.db.updateTable("instances").set({ stopped_by_user: 1 }).where("name", "=", "bot-a").execute();
      throw new Error("connection dropped");
    });
    h.runtime.stop.mockRejectedValueOnce(new Error("gone"));
    await h.checkAt(0);
    expect(h.runtime.stop).toHaveBeenCalledTimes(1);
    expect((await h.events()).get("bot-a")?.variant).toBe("failed");
    const row = await t.db.selectFrom("instances").select("stop_pending").where("name", "=", "bot-a").execute();
    expect(row).toEqual([{ stop_pending: at(0) }]);
  });

  it("are not restarted when the restart with an open position was forbidden meanwhile", async () => {
    await setSilence("restart", true);
    const h = harness(
      async () => 1,
      async () => {
        await setSilence("restart", false);
        return new Set(["bot-a"]);
      },
    );
    await h.checkAt(0);
    expect(h.runtime.restart).not.toHaveBeenCalled();
  });

  it("are tried again a minute after the check before the restart failed", async () => {
    await setSilence("restart");
    const h = harness(async () => 0, silent);
    vi.spyOn(h.runtime, "list").mockRejectedValueOnce(new Error("proxy timeout"));
    await h.checkAt(0);
    expect(h.runtime.restart).not.toHaveBeenCalled();
    expect((await h.events()).size).toBe(0);
    await h.checkAt(60);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
  });

  it("do not hold up the log rules while the broker is slow, and are restarted once it answered", async () => {
    await setSilence("restart");
    let answer = (_open: number) => {};
    const h = harness(() => new Promise<number>((resolve) => (answer = resolve)), silent);
    await saveRules(rule({ pattern: "fatal", action: "stop", withOpenPosition: true }));
    const started = Date.now();
    await h.checkAt(0);
    expect(Date.now() - started).toBeLessThan(4000);
    expect(h.runtime.restart).not.toHaveBeenCalled();
    answer(0);
    await h.checkAt(15);
    expect(h.runtime.restart).toHaveBeenCalledTimes(1);
  });

  it("have a setting that only admins change, with an alert by default", async () => {
    const saved = async () => (await inject("GET", "/managed-instances/bot-a")).json<{ silence: object }>().silence;
    expect(await saved()).toEqual({ reaction: "alert", withOpenPosition: false });
    expect((await setSilence("restart", true, await loginAs(t, "viewer"))).statusCode).toBe(403);
    expect((await setSilence("explode")).statusCode).toBe(400);
    expect(
      (await inject("PUT", "/managed-instances/nope/silence", { reaction: "off", withOpenPosition: false })).statusCode,
    ).toBe(404);
    expect((await setSilence("restart", true)).statusCode).toBe(204);
    expect(await saved()).toEqual({ reaction: "restart", withOpenPosition: true });
  });
});

describe("log rule settings", () => {
  it("stores the rules of an algo, ships them with its instances and refuses a broken regular expression", async () => {
    expect((await saveRules(rule({ regex: true, pattern: "Takt (hängt" }))).json()).toEqual({
      error: "log_rule_invalid",
    });
    const saved = await saveRules(rule(), rule({ action: "stop", pattern: "fatal" }));
    expect(saved.json<{ logRules: LogRule[] }>().logRules).toHaveLength(2);
    const detail = (await inject("GET", "/managed-instances/bot-a")).json<{
      logRules: boolean;
      algoLogRules: LogRule[];
    }>();
    expect(detail).toMatchObject({
      logRules: true,
      algoLogRules: [rule(), rule({ action: "stop", pattern: "fatal" })],
    });
    // Other settings stay when the rules change, and an empty list removes them.
    expect((await saveRules()).json<{ logRules?: LogRule[] }>().logRules).toBeUndefined();
  });

  it("lets only admins change rules and switch them off for an instance, and audits that", async () => {
    const viewer = await loginAs(t, "viewer");
    expect((await inject("PUT", `/algo-settings/${algo}`, { logRules: [rule()] }, viewer)).statusCode).toBe(403);
    expect((await inject("PUT", "/managed-instances/bot-a/log-rules", { enabled: false }, viewer)).statusCode).toBe(
      403,
    );
    expect((await inject("PUT", "/managed-instances/nope/log-rules", { enabled: false })).statusCode).toBe(404);
    expect((await inject("PUT", "/managed-instances/bot-a/log-rules", { enabled: false })).statusCode).toBe(204);
    expect((await inject("GET", "/managed-instances/bot-a")).json<{ logRules: boolean }>().logRules).toBe(false);
    const row = await t.db
      .selectFrom("audit_log")
      .select(["target", "details"])
      .where("action", "=", "instance.log_rules")
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ target: "bot-a", details: JSON.stringify({ enabled: false }) });
  });
});

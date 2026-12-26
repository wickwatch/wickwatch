import type { Alert, MarketHours, Overview } from "@wickwatch/core";
import type { FastifyBaseLogger } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase, migrateToLatest, type Db } from "../src/db";
import { alertText } from "../src/services/alert-text";
import { AlertNotifier, type AlertEvent, type NotifierOptions } from "../src/services/notifier";

const WEBHOOK = new URL("https://hooks.example.com/secret-token");
const HEARTBEAT = new URL("https://hc.example.com/ping/uuid");
const NOW = new Date("2026-09-28T16:40:00.000Z");

const disconnected: Alert = {
  level: "warning",
  code: "instance_disconnected",
  subject: "alpha",
  params: { since: "2026-09-28T16:34:50.272Z" },
};
const loginFailed: Alert = {
  level: "error",
  code: "account_error",
  subject: "5902789",
  params: { reason: "auth_failed" },
};
const unreachable: Alert = { ...loginFailed, params: { reason: "unavailable" } };
const stopped: Alert = { level: "warning", code: "instance_stopped", subject: "alpha", params: {} };
const nearLimit: Alert = {
  level: "warning",
  code: "challenge_limit",
  subject: "5902789",
  params: { rule: "dailyLoss", used: 85 },
};

/** Names of the instances and numbers of the accounts that exist; a resolved alert of a missing one was removed. */
let present: { instances: string[]; accounts: string[] };
/** The broker's hours of every instance's symbol; unknown when unset. */
let hours: MarketHours | undefined;
const overview = (alerts: Alert[]): Overview => ({
  time: NOW.toISOString(),
  accounts: present.accounts.map((number) => ({ number })) as unknown as Overview["accounts"],
  instances: present.instances.map((name) => ({
    name,
    account: "5902789",
    marketHours: hours,
  })) as unknown as Overview["instances"],
  alerts,
});

let db: Db;
let alerts: Alert[];
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let log: { warn: ReturnType<typeof vi.fn> };

const posted = () =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([, init]) => JSON.parse(init?.body as string) as AlertEvent);

/** With the webhook unless `webhook: false`. */
function notifier({ webhook = true, ...options }: Partial<NotifierOptions> & { webhook?: boolean } = {}) {
  return new AlertNotifier({
    db,
    load: () => Promise.resolve(overview(alerts)),
    ...(webhook ? { webhookUrl: WEBHOOK } : {}),
    locale: "en",
    log: log as unknown as FastifyBaseLogger,
    fetch: fetchMock,
    now: () => NOW,
    ...options,
  });
}

beforeEach(async () => {
  db = createDatabase({ client: "sqlite", filename: ":memory:" });
  await migrateToLatest(db);
  alerts = [];
  present = { instances: ["alpha"], accounts: ["5902789"] };
  hours = undefined;
  fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
  log = { warn: vi.fn() };
});

describe("AlertNotifier", () => {
  it("posts each new alert once and a resolution when it is gone", async () => {
    const n = notifier();
    alerts = [disconnected, loginFailed];
    await n.check();
    await n.check();
    expect(posted()).toEqual([
      {
        event: "alert_raised",
        time: NOW.toISOString(),
        ...disconnected,
        instance: "alpha",
        text: "Warning: alpha: connection to the broker lost since 9/28/26, 4:34 PM UTC",
        content: "Warning: alpha: connection to the broker lost since 9/28/26, 4:34 PM UTC",
      },
      expect.objectContaining({
        event: "alert_raised",
        account: "5902789",
        text: "Error: Account 5902789 not reachable: Login failed – check the credentials.",
      }),
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(WEBHOOK);

    alerts = [loginFailed];
    await n.check();
    expect(posted().slice(2)).toEqual([
      expect.objectContaining({
        event: "alert_resolved",
        code: "instance_disconnected",
        subject: "alpha",
        text: "Resolved: alpha is connected to the broker again",
      }),
    ]);
  });

  it("says what went away instead of what was wrong", async () => {
    const n = notifier();
    alerts = [disconnected, loginFailed];
    await n.check();

    // Disconnected turns into stopped: not a recovery, so the old text, and the new alert.
    alerts = [stopped, loginFailed];
    await n.check();
    expect(
      posted()
        .slice(2)
        .map((e) => e.text),
    ).toEqual([
      "Warning: alpha is stopped",
      "Resolved: alpha: connection to the broker lost since 9/28/26, 4:34 PM UTC",
    ]);

    // The instance is deleted and the account removed.
    present = { instances: [], accounts: [] };
    alerts = [];
    await n.check();
    expect(
      posted()
        .slice(4)
        .map((e) => e.text),
    ).toEqual(["Closed: account 5902789 was removed", "Closed: alpha was removed"]);
  });

  it("does not take the subject of a general alert for an account", async () => {
    const calendar: Alert = {
      level: "warning",
      code: "holiday_calendar_ending",
      subject: "Test exchange",
      params: { year: "2027" },
    };
    const update: Alert = {
      level: "info",
      code: "wickwatch_update",
      subject: "wickwatch",
      params: { latest: "2.0.0", current: "1.0.0" },
    };
    const n = notifier();
    alerts = [calendar, update];
    await n.check();
    alerts = [];
    await n.check();
    const events = posted();
    expect(events).toHaveLength(4);
    expect(events.every((e) => !("account" in e) && !("instance" in e))).toBe(true);
    const resolved = events.filter((e) => e.event === "alert_resolved").map((e) => e.text);
    expect(resolved.every((text) => text.startsWith("Resolved: "))).toBe(true);
    expect(resolved).toContain(
      "Resolved: The holiday calendar Test exchange has days for 2027 or is no longer used by a schedule",
    );
  });

  it("says a silent bot is back only after a new sign of life", async () => {
    const silent: Alert = {
      level: "error",
      code: "instance_silent",
      subject: "alpha",
      params: { since: "2026-09-28T16:00:00.000Z" },
    };
    const resolvedWith = async (at?: string) => {
      const load = () => {
        const base = overview(alerts);
        const alive = at ? { alive: { at, every: 900 } } : {};
        return Promise.resolve({ ...base, instances: base.instances.map((i) => ({ ...i, ...alive })) });
      };
      const n = notifier({ load });
      alerts = [silent];
      await n.check();
      alerts = [];
      await n.check();
      return posted().at(-1)?.text;
    };
    // Gone because the market closed: no recovery.
    expect(await resolvedWith("2026-09-28T15:50:00.000Z")).toMatch(/^Resolved: alpha is running but gave no sign/);
    expect(await resolvedWith()).toMatch(/^Resolved: alpha is running but gave no sign/);
    expect(await resolvedWith("2026-09-28T16:39:00.000Z")).toBe("Resolved: alpha gives signs of life again");
  });

  it("posts every restart of a silent bot, also while the alert about the last one stands", async () => {
    const restarted = (last: string, count: number): Alert => ({
      level: "warning",
      code: "instance_silence_restarted",
      subject: "alpha",
      params: { last, count },
    });
    const n = notifier();
    alerts = [restarted("2026-09-28T15:39:00.000Z", 1)];
    await n.check();
    await n.check();
    expect(posted()).toHaveLength(1);
    alerts = [restarted("2026-09-28T16:40:00.000Z", 2)];
    await n.check();
    await n.check();
    expect(posted().map((e) => [e.event, e.params.count])).toEqual([
      ["alert_raised", 1],
      ["alert_raised", 2],
    ]);
  });

  it("posts a lost connection only once it outlasted the grace time", async () => {
    // Lost 5 min 10 s before NOW.
    const n = notifier({ disconnectGraceMs: 10 * 60_000 });
    alerts = [disconnected, nearLimit];
    await n.check();
    expect(posted().map((e) => e.code)).toEqual(["challenge_limit"]);

    // Back before the grace time ended: neither the alert nor a resolution.
    alerts = [nearLimit];
    await n.check();
    expect(posted()).toHaveLength(1);

    alerts = [disconnected, nearLimit];
    await notifier({ disconnectGraceMs: 5 * 60_000 }).check();
    expect(posted().map((e) => e.code)).toEqual(["challenge_limit", "instance_disconnected"]);
  });

  it("waits longer while the market is closed", async () => {
    // NOW is a Monday afternoon; the only session is Sunday 00:00–00:01. Lost 5 min 10 s before NOW.
    hours = { alwaysOpen: false, sessions: [{ start: 0, end: 60 }] };
    alerts = [disconnected];
    const closed = (ms: number) => notifier({ disconnectGraceMs: 60_000, disconnectGraceClosedMs: ms }).check();
    await closed(30 * 60_000);
    await closed(Infinity);
    expect(posted()).toEqual([]);
    await closed(5 * 60_000);
    expect(posted().map((e) => e.code)).toEqual(["instance_disconnected"]);
  });

  it("holds an unreachable account from when it was first seen, but not a failed login", async () => {
    let now = NOW;
    const n = notifier({ disconnectGraceMs: 3 * 60_000, now: () => now });
    alerts = [unreachable];
    await n.check();
    now = new Date(NOW.getTime() + 2 * 60_000);
    await n.check();
    expect(posted()).toEqual([]);
    now = new Date(NOW.getTime() + 3 * 60_000);
    await n.check();
    expect(posted().map((e) => e.code)).toEqual(["account_error"]);

    present = { instances: ["alpha"], accounts: ["5902789", "other"] };
    alerts = [unreachable, { ...loginFailed, subject: "other" }];
    await n.check();
    expect(posted().map((e) => e.subject)).toEqual(["5902789", "other"]);
  });

  it("holds an unreachable account longer while the markets of its instances are closed", async () => {
    // The account's only instance trades Sunday 00:00–00:01; NOW is a Monday afternoon.
    hours = { alwaysOpen: false, sessions: [{ start: 0, end: 60 }] };
    let now = NOW;
    const n = notifier({ disconnectGraceMs: 3 * 60_000, disconnectGraceClosedMs: 30 * 60_000, now: () => now });
    alerts = [unreachable];
    await n.check();
    now = new Date(NOW.getTime() + 10 * 60_000);
    await n.check();
    expect(posted()).toEqual([]);
    now = new Date(NOW.getTime() + 30 * 60_000);
    await n.check();
    expect(posted().map((e) => e.code)).toEqual(["account_error"]);
  });

  it("resolves an alert only once it stayed away for the delay", async () => {
    let now = NOW;
    const n = notifier({ resolveDelayMs: 2 * 60_000, now: () => now });
    alerts = [loginFailed];
    await n.check();

    // Away for a minute and back: no resolution, no second alert.
    alerts = [];
    await n.check();
    now = new Date(NOW.getTime() + 60_000);
    alerts = [loginFailed];
    await n.check();
    expect(posted().map((e) => e.event)).toEqual(["alert_raised"]);

    alerts = [];
    now = new Date(NOW.getTime() + 2 * 60_000);
    await n.check();
    now = new Date(NOW.getTime() + 4 * 60_000);
    await n.check();
    // Resolved once.
    await n.check();
    expect(posted().map((e) => e.event)).toEqual(["alert_raised", "alert_resolved"]);
  });

  it("uses the open market's grace time while it is open, and when its hours are unknown", async () => {
    const options = { disconnectGraceMs: 60_000, disconnectGraceClosedMs: Infinity };
    alerts = [disconnected];
    await notifier(options).check();
    expect(posted()).toHaveLength(1);

    present = { instances: ["alpha", "beta"], accounts: [] };
    hours = { alwaysOpen: true, sessions: [] };
    alerts = [disconnected, { ...disconnected, subject: "beta" }];
    await notifier(options).check();
    expect(posted().map((e) => e.subject)).toEqual(["alpha", "beta"]);
  });

  it("does not repeat alerts after a restart", async () => {
    alerts = [loginFailed];
    await notifier().check();
    await notifier().check();
    expect(posted()).toHaveLength(1);
  });

  it("retries an alert the webhook did not take, without logging the URL", async () => {
    alerts = [loginFailed];
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    const n = notifier();
    await n.check();
    await n.check();
    expect(posted().map((e) => e.event)).toEqual(["alert_raised", "alert_raised"]);
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain("secret-token");
  });

  it("pings the heartbeat only after a successful check", async () => {
    let fail = false;
    const n = notifier({
      webhook: false,
      heartbeatUrl: HEARTBEAT,
      load: () => (fail ? Promise.reject(new Error("docker down")) : Promise.resolve(overview([loginFailed]))),
    });
    await n.check();
    fail = true;
    await n.check();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([HEARTBEAT]);
    expect(posted()).toEqual([]);
  });

  it("posts the open risk once until it is over, not while the positions are unknown", async () => {
    const risky: Alert = {
      level: "warning",
      code: "account_open_risk",
      subject: "5902789",
      params: { rule: "dailyLoss", risk: 1500.5, left: 1200, currency: "USD", approximate: "true" },
    };
    let openPositions: number | undefined = 2;
    const n = notifier({
      load: () => {
        const now = overview(alerts);
        return Promise.resolve({
          ...now,
          accounts: now.accounts.map((a) => ({ ...a, openPositions })) as typeof now.accounts,
        });
      },
    });
    const texts = () => posted().map((e) => e.text);
    alerts = [risky];
    await n.check();
    alerts = [{ ...risky, params: { ...risky.params, risk: 1600 } }];
    await n.check();
    // The broker does not answer.
    openPositions = undefined;
    alerts = [];
    await n.check();
    expect(texts()).toEqual([
      "Warning: Account 5902789: if every stop loss is hit, 1,500.50 USD is lost, but only ≈ 1,200.00 USD is left until the Daily loss limit",
    ]);
    expect(posted()[0]).toMatchObject({ account: "5902789" });
    openPositions = 0;
    await n.check();
    expect(texts().slice(1)).toEqual([
      "Resolved: Account 5902789: the known open risk is no longer higher than what is left until the loss limits",
    ]);
  });

  it("stays idle without URLs", () => {
    vi.useFakeTimers();
    try {
      const n = notifier({ webhook: false });
      n.start();
      vi.advanceTimersByTime(120_000);
      expect(fetchMock).not.toHaveBeenCalled();
      n.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("alertText", () => {
  it("says when the open risk is not known of all positions", () => {
    const params = { rule: "dailyLoss", risk: 1500.5, left: 1200, currency: "USD", unknown: 2 };
    expect(alertText({ level: "warning", code: "account_open_risk", subject: "1", params }, "de")).toBe(
      "Achtung: Konto 1: Greift jeder Stop-Loss, gehen mindestens 1.500,50 USD verloren (Positionen mit unbekanntem Risiko, nicht enthalten: 2), aber bis zum Limit Tagesverlust bleiben nur 1.200,00 USD",
    );
  });

  it("uses the UI translations with the level in words", () => {
    expect(alertText(disconnected, "de")).toBe(
      "Achtung: alpha: Verbindung zum Broker seit 28.09.26, 16:34 UTC unterbrochen",
    );
    expect(
      alertText({ level: "error", code: "challenge_breached", subject: "1", params: { rule: "dailyLoss" } }, "de"),
    ).toBe("Fehler: Konto 1: Challenge-Regel verletzt – Tagesverlust");
    expect(
      alertText(
        {
          level: "error",
          code: "instance_crashed",
          subject: "alpha",
          params: { count: 3, last: "2026-09-28T16:29:01.899Z", detail: "x" },
        },
        "en",
      ),
    ).toBe("Error: alpha: the bot threw an error 3 times since its start, last at 9/28/26, 4:29 PM UTC");
  });

  it("names what is fine again, and falls back to the alert where nothing is known", () => {
    expect(alertText(stopped, "de", "recovered")).toBe("Behoben: alpha läuft wieder");
    const stopFailed: Alert = {
      level: "error",
      code: "instance_stop_failed",
      subject: "alpha",
      params: { since: "2026-09-28T16:29:01.899Z" },
    };
    expect(alertText(stopFailed, "en", "recovered")).toBe(
      "Resolved: The failed stop of alpha is settled: it is down or was started again",
    );
    const limit: Alert = {
      level: "warning",
      code: "challenge_limit",
      subject: "1",
      params: { rule: "dailyLoss", used: 85 },
    };
    expect(alertText(limit, "de", "recovered")).toBe("Behoben: Konto 1: Tagesverlust wieder unter der Warnschwelle");
    const inactive: Alert = {
      level: "warning",
      code: "challenge_inactive",
      subject: "1",
      params: { days: 14, limit: 21 },
    };
    expect(alertText(inactive, "de")).toBe(
      "Achtung: Konto 1: seit 14 Tagen kein Trade – der Anbieter schließt das Konto nach 21 Tagen ohne Trade",
    );
    expect(alertText(inactive, "en", "recovered")).toBe("Resolved: Account 1 has traded again");
    const breached: Alert = { level: "error", code: "challenge_breached", subject: "1", params: { rule: "dailyLoss" } };
    expect(alertText(breached, "en", "recovered")).toBe("Resolved: Account 1: challenge rule breached – Daily loss");
    expect(alertText(stopped, "de", "removed")).toBe("Erledigt: alpha wurde entfernt");
  });
});

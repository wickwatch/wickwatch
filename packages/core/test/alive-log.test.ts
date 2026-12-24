import { describe, expect, it } from "vitest";
import { markSilent, parseAliveLine, silenceAlerts, silentSince, type InstanceSummary, type MarketHours } from "../src";

const HOUR = 3600;
const DAY = 24 * HOUR;
// Sun 23:00 – Fri 22:00 UTC with a daily break 22:00–23:00, like gold in winter.
const gold: MarketHours = {
  alwaysOpen: false,
  sessions: [0, 1, 2, 3, 4].map((d) => ({ start: d * DAY + 23 * HOUR, end: (d + 1) * DAY + 22 * HOUR })),
};
const at = (iso: string) => new Date(iso);
const bot = (values: Partial<InstanceSummary> = {}): InstanceSummary => ({
  ref: "ww-alpha",
  name: "alpha",
  status: "running",
  restartCount: 0,
  marketHours: gold,
  alive: { at: "2026-12-23T21:45:00.000Z", every: 900 },
  ...values,
});

describe("parseAliveLine", () => {
  it("reads the interval, also after a log timestamp", () => {
    expect(parseAliveLine('WW-ALIVE {"every":900}')).toBe(900);
    expect(
      parseAliveLine('24/12/2026 07:45:00.1 | Info | WW-ALIVE {"label":"a","every":3600,"bar":"2026-12-24T07:45:00Z"}'),
    ).toBe(3600);
  });

  it.each([
    "tick",
    "WW-ALIVE",
    "WW-ALIVE {broken",
    "WW-ALIVE {}",
    'WW-ALIVE {"every":"900"}',
    'WW-ALIVE {"every":0}',
    'WW-ALIVE {"every":1e12}',
    'WW-SETUP {"every":900}',
  ])("ignores %j", (line) => {
    expect(parseAliveLine(line)).toBeUndefined();
  });
});

describe("silentSince", () => {
  it("counts from the opening when the bot went silent during the daily break", () => {
    // The reconnect was in the break, no bar came after it.
    const silent = bot({ connectionRestoredAt: "2026-12-23T22:16:28.000Z" });
    expect(silentSince(silent, at("2026-12-23T22:59:00Z"))).toBeUndefined();
    expect(silentSince(silent, at("2026-12-23T23:35:00Z"))).toBeUndefined();
    expect(silentSince(silent, at("2026-12-23T23:35:01Z"))).toBe("2026-12-23T23:00:00.000Z");
  });

  it("counts from the last sign of life within a session, by the bot's own interval", () => {
    const now = at("2026-12-23T12:00:00Z");
    const last = (iso: string, every: number) => silentSince(bot({ alive: { at: iso, every } }), now);
    expect(last("2026-12-23T11:30:00.000Z", 900)).toBeUndefined();
    expect(last("2026-12-23T11:15:00.000Z", 900)).toBe("2026-12-23T11:15:00.000Z");
    expect(last("2026-12-23T10:00:00.000Z", HOUR)).toBeUndefined();
    expect(last("2026-12-23T09:00:00.000Z", HOUR)).toBe("2026-12-23T09:00:00.000Z");
  });

  it("counts anew when the connection comes back", () => {
    const back = bot({
      alive: { at: "2026-12-23T09:00:00.000Z", every: 900 },
      connectionRestoredAt: "2026-12-23T11:50:00.000Z",
    });
    expect(silentSince(back, at("2026-12-23T12:00:00Z"))).toBeUndefined();
    expect(silentSince(back, at("2026-12-23T12:26:00Z"))).toBe("2026-12-23T11:50:00.000Z");
  });

  it("says nothing over the weekend, without hours or signs of life, disconnected or not running", () => {
    const now = at("2026-12-23T18:00:00Z");
    const old = { alive: { at: "2026-12-23T09:00:00.000Z", every: 900 } };
    expect(silentSince(bot(old), now)).toBeDefined();
    expect(silentSince(bot(old), at("2026-12-26T12:00:00Z"))).toBeUndefined();
    const { marketHours: _hours, ...noHours } = bot(old);
    const { alive: _alive, ...noSign } = bot(old);
    expect(silentSince(noHours, now)).toBeUndefined();
    expect(silentSince(noSign, now)).toBeUndefined();
    expect(silentSince(bot({ ...old, connectionLostSince: "2026-12-23T09:01:00.000Z" }), now)).toBeUndefined();
    expect(silentSince(bot({ ...old, status: "stopped" }), now)).toBeUndefined();
  });

  it("works for a market that is always open", () => {
    const crypto = bot({ marketHours: { alwaysOpen: true, sessions: [] } });
    expect(silentSince(crypto, at("2026-12-26T12:00:00Z"))).toBe("2026-12-23T21:45:00.000Z");
  });
});

it("leaves out instances whose silence is not watched", () => {
  const [instance] = markSilent([bot()], at("2026-12-24T00:00:00Z"), new Set(["ww-alpha"]));
  expect(instance?.silentSince).toBeUndefined();
});

it("raises one alert per silent instance", () => {
  const instances = markSilent(
    [bot(), bot({ name: "beta", alive: { at: "2026-12-23T23:45:00.000Z", every: 900 } })],
    at("2026-12-24T00:00:00Z"),
  );
  expect(silenceAlerts(instances)).toEqual([
    { level: "error", code: "instance_silent", subject: "alpha", params: { since: "2026-12-23T23:00:00.000Z" } },
  ]);
});

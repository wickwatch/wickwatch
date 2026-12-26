import { describe, expect, it } from "vitest";
import {
  attributeDeals,
  buildAccountDetail,
  buildLabels,
  buildOverview,
  overrideKey,
  type ChallengeEvaluation,
  type Deal,
  type Position,
  type RuleResult,
  type RuntimeInstance,
} from "../src";

const time = new Date("2026-09-25T12:00:00.000Z");
const instance = (name: string, account: string, status: RuntimeInstance["status"]): RuntimeInstance => ({
  ref: `ww-${name}`,
  labels: buildLabels("ww", { instance: name, account, symbol: "GER40", period: "M5" }),
  status,
  restartCount: status === "error" ? 3 : 0,
  ...(status === "running" ? { startedAt: "2026-09-24T12:00:00.000Z" } : {}),
});
const position = (label: string, pnl: number): Position => ({
  id: `p-${label}`,
  symbol: "GER40",
  side: "buy",
  volume: 1,
  entry: 19400,
  pnl,
  label,
  openedAt: "2026-09-25T10:00:00.000Z",
});
const deal = (label: string, pnl: number): Deal => ({
  id: `d-${label}-${pnl}`,
  positionId: "x",
  symbol: "GER40",
  side: "sell",
  volume: 1,
  price: 19410,
  pnl,
  commission: -3,
  label,
  time: "2026-09-25T09:00:00.000Z",
});

describe("buildOverview", () => {
  const overview = buildOverview({
    time,
    labelPrefix: "ww",
    instances: [
      instance("alpha", "111", "running"),
      instance("beta", "111", "error"),
      instance("gamma", "222", "stopped"),
    ],
    lastLogs: new Map([["ww-beta", { time: "2026-09-25T11:59:00.000Z", text: "Login failed", level: "error" }]]),
    accounts: [
      {
        number: "111",
        displayName: "Main",
        currency: "USD",
        data: {
          stats: { balance: 1000, equity: 1050, time: "2026-09-25T12:00:00.000Z" },
          positions: [position("alpha", 50)],
          dealsToday: [deal("alpha", 20), deal("other", 10)],
        },
      },
      { number: "222", displayName: "Second", error: "auth_failed" },
      { number: "333", displayName: "Empty" },
    ],
  });

  it("attributes positions and deals to instances by label", () => {
    const alpha = overview.instances.find((i) => i.name === "alpha");
    expect(alpha).toMatchObject({ ref: "ww-alpha", account: "111", symbol: "GER40", openPositions: 1, dayPnl: 67 });
    expect(overview.instances.find((i) => i.name === "beta")?.lastLog?.text).toBe("Login failed");
  });

  it("summarises accounts with state and day P&L including unattributed deals", () => {
    expect(overview.accounts.map((a) => [a.number, a.state, a.dayPnl])).toEqual([
      ["111", "attention", 74],
      ["222", "error", undefined],
      ["333", "idle", undefined],
    ]);
    expect(overview.accounts[0]).toMatchObject({ balance: 1000, equity: 1050, instances: { total: 2, running: 1 } });
  });

  it("shows an account the user paused as paused, with its figures from then", () => {
    const paused = buildOverview({
      time,
      labelPrefix: "ww",
      instances: [instance("gamma", "222", "stopped")],
      lastLogs: new Map(),
      accounts: [
        {
          number: "222",
          displayName: "Second",
          pausedSince: "2026-09-24T08:00:00.000Z",
          data: {
            stats: { balance: 900, equity: 900, time: "2026-09-24T08:00:00.000Z" },
            positions: [],
            dealsToday: [],
          },
        },
      ],
    });
    expect(paused.accounts[0]).toMatchObject({
      state: "paused",
      pausedSince: "2026-09-24T08:00:00.000Z",
      balance: 900,
    });
  });

  it("leaves positions and day P&L out where the broker gave no answer: unknown, not none", () => {
    expect(overview.accounts.map((a) => a.openPositions)).toEqual([1, undefined, undefined]);
    const gamma = overview.instances.find((i) => i.name === "gamma");
    expect(gamma).not.toHaveProperty("openPositions");
    expect(gamma).not.toHaveProperty("dayPnl");
  });

  it("raises alerts for unreachable accounts, errors and stopped instances", () => {
    expect(overview.alerts).toEqual([
      { level: "error", code: "account_error", subject: "222", params: { reason: "auth_failed" } },
      { level: "error", code: "instance_error", subject: "beta", params: { restarts: 3, detail: "Login failed" } },
      { level: "warning", code: "instance_stopped", subject: "gamma", params: {} },
    ]);
  });

  it("warns about a server clock that is off, not about a small offset", () => {
    const base = { time, labelPrefix: "ww", instances: [], lastLogs: new Map(), accounts: [] };
    expect(buildOverview({ ...base, clockOffsetMs: 1500 }).alerts).toEqual([]);
    expect(buildOverview({ ...base, clockOffsetMs: -3240 }).alerts).toEqual([
      { level: "warning", code: "host_clock", subject: "host", params: { offset: -3.2 } },
    ]);
  });

  it("tells about newer versions of the platform and of wickwatch", () => {
    const base = { time, labelPrefix: "ww", instances: [], lastLogs: new Map(), accounts: [] };
    expect(buildOverview({ ...base, updates: {} }).alerts).toEqual([]);
    expect(
      buildOverview({
        ...base,
        updates: {
          platform: { current: "5.9.11", latest: "5.10.6" },
          wickwatch: { current: "0.8.7", latest: "0.9.0" },
        },
      }).alerts,
    ).toEqual([
      { level: "info", code: "platform_update", subject: "platform", params: { current: "5.9.11", latest: "5.10.6" } },
      { level: "info", code: "wickwatch_update", subject: "wickwatch", params: { current: "0.8.7", latest: "0.9.0" } },
    ]);
  });

  it("raises no alert for an instance stopped on purpose, not even for a lost connection in its log", () => {
    const result = buildOverview({
      time,
      labelPrefix: "ww",
      instances: [instance("gamma", "111", "stopped"), instance("delta", "111", "stopped")],
      lastLogs: new Map(),
      logStates: new Map([["ww-gamma", { connectionLostSince: "2026-09-25T11:58:00.000Z" }]]),
      accounts: [],
      stoppedByUser: new Set(["ww-gamma"]),
    });
    expect(result.instances.map((i) => [i.name, i.stoppedByUser])).toEqual([
      ["gamma", true],
      ["delta", undefined],
    ]);
    expect(result.alerts).toEqual([{ level: "warning", code: "instance_stopped", subject: "delta", params: {} }]);
  });

  it("raises an alert for an instance that still runs a minute after it was to be stopped", () => {
    const ago = (seconds: number) => new Date(time.getTime() - seconds * 1000).toISOString();
    const names = ["runs", "unhealthy", "slow", "down", "crashed"];
    const { instances, alerts } = buildOverview({
      time,
      labelPrefix: "ww",
      instances: [
        instance("runs", "111", "running"),
        instance("unhealthy", "111", "error"),
        instance("slow", "111", "running"),
        instance("down", "111", "stopped"),
        { ...instance("crashed", "111", "error"), exitCode: 1 },
      ],
      lastLogs: new Map(),
      accounts: [],
      stoppedByUser: new Set(names.map((n) => `ww-${n}`)),
      stopPending: new Map(names.map((n) => [`ww-${n}`, n === "slow" ? ago(59) : ago(60)])),
    });
    expect(instances.map((i) => [i.name, i.status, i.stopFailedSince])).toEqual([
      ["runs", "running", ago(60)],
      ["unhealthy", "error", ago(60)],
      ["slow", "running", undefined],
      ["down", "stopped", undefined],
      ["crashed", "stopped", undefined],
    ]);
    expect(alerts.filter((a) => a.code === "instance_stop_failed")).toEqual(
      ["runs", "unhealthy"].map((subject) => ({
        level: "error",
        code: "instance_stop_failed",
        subject,
        params: { since: ago(60) },
      })),
    );
  });

  it("shows an instance stopped on purpose as stopped, even when its exit code reads as an error", () => {
    const result = buildOverview({
      time,
      labelPrefix: "ww",
      instances: [instance("gamma", "111", "error"), instance("delta", "111", "error")],
      lastLogs: new Map(),
      accounts: [],
      stoppedByUser: new Set(["ww-gamma"]),
    });
    expect(result.instances.map((i) => [i.name, i.status])).toEqual([
      ["gamma", "stopped"],
      ["delta", "error"],
    ]);
    expect(result.alerts.map((a) => [a.code, a.subject])).toEqual([["instance_error", "delta"]]);
  });

  it("marks running instances that lost their broker connection and raises a warning", () => {
    const since = "2026-09-25T11:58:00.000Z";
    const result = buildOverview({
      time,
      labelPrefix: "ww",
      instances: [instance("alpha", "111", "running"), instance("gamma", "111", "stopped")],
      lastLogs: new Map(),
      logStates: new Map([
        ["ww-alpha", { connectionLostSince: since }],
        ["ww-gamma", { connectionLostSince: since }],
      ]),
      accounts: [],
    });
    expect(result.instances.map((i) => [i.name, i.connectionLostSince])).toEqual([
      ["alpha", since],
      ["gamma", undefined],
    ]);
    expect(result.alerts).toContainEqual({
      level: "warning",
      code: "instance_disconnected",
      subject: "alpha",
      params: { since },
    });
    expect(result.alerts.filter((a) => a.subject === "gamma").map((a) => a.code)).toEqual(["instance_stopped"]);
  });

  it("raises an error for a running bot that threw within the last hour", () => {
    const crashes = (lastAt: string) => ({ count: 3, lastAt, lastText: "Error | Crashed in OnBar event with X: boom" });
    const result = buildOverview({
      time,
      labelPrefix: "ww",
      instances: [instance("alpha", "111", "running"), instance("delta", "111", "running")],
      lastLogs: new Map(),
      logStates: new Map([
        ["ww-alpha", { crashes: crashes("2026-09-25T11:30:00.000Z") }],
        ["ww-delta", { crashes: crashes("2026-09-25T10:30:00.000Z") }],
      ]),
      accounts: [],
    });
    expect(result.instances.map((i) => i.crashes?.count)).toEqual([3, 3]);
    expect(result.alerts).toEqual([
      {
        level: "error",
        code: "instance_crashed",
        subject: "alpha",
        params: { count: 3, last: "2026-09-25T11:30:00.000Z", detail: "Error | Crashed in OnBar event with X: boom" },
      },
    ]);
  });

  it("reports what a log rule did within the last hour, as an error when it could not act", () => {
    const event = (variant: "restarted" | "limit", at: string) => ({ variant, pattern: "Takt hängt", at, count: 2 });
    const result = buildOverview({
      time,
      labelPrefix: "ww",
      instances: [
        instance("alpha", "111", "running"),
        instance("delta", "111", "running"),
        instance("gamma", "111", "running"),
      ],
      lastLogs: new Map(),
      logRuleEvents: new Map([
        ["ww-alpha", event("restarted", "2026-09-25T11:30:00.000Z")],
        ["ww-delta", event("limit", "2026-09-25T11:45:00.000Z")],
        ["ww-gamma", event("restarted", "2026-09-25T10:30:00.000Z")],
      ]),
      accounts: [],
    });
    expect(result.alerts).toEqual([
      {
        level: "warning",
        code: "instance_log_rule_restarted",
        subject: "alpha",
        params: { pattern: "Takt hängt", last: "2026-09-25T11:30:00.000Z", count: 2 },
      },
      {
        level: "error",
        code: "instance_log_rule_limit",
        subject: "delta",
        params: { pattern: "Takt hängt", last: "2026-09-25T11:45:00.000Z", count: 2 },
      },
    ]);
  });

  it("says apart from log rules what was done about a silent instance", () => {
    const silence = { pattern: "", at: "2026-09-25T11:30:00.000Z", silence: true as const };
    const result = buildOverview({
      time,
      labelPrefix: "ww",
      instances: [instance("alpha", "111", "running"), instance("delta", "111", "running")],
      lastLogs: new Map(),
      logRuleEvents: new Map([
        ["ww-alpha", { ...silence, variant: "restarted" as const, count: 1 }],
        ["ww-delta", { ...silence, variant: "limit" as const, count: 2 }],
      ]),
      accounts: [],
    });
    const last = silence.at;
    expect(result.alerts).toEqual([
      { level: "warning", code: "instance_silence_restarted", subject: "alpha", params: { last, count: 1 } },
      { level: "error", code: "instance_silence_limit", subject: "delta", params: { last, count: 2 } },
    ]);
  });

  it("warns about an inactive account next to a loss limit, and only reports the breach once it is closed", () => {
    const rule = (id: RuleResult["id"], status: RuleResult["status"], value: number, limit: number): RuleResult => ({
      id,
      status,
      value,
      limit,
      usage: value / limit,
      unit: id === "inactivity" ? "days" : "percent",
    });
    const alerts = (status: ChallengeEvaluation["status"], rules: RuleResult[]) =>
      buildOverview({
        time,
        labelPrefix: "ww",
        instances: [],
        lastLogs: new Map(),
        accounts: [
          {
            number: "111",
            displayName: "Main",
            challenge: { name: "Prop", day: 20, status, rules, tradingDayStart: "2026-09-25T00:00:00.000Z" },
          },
        ],
      }).alerts;

    expect(alerts("warning", [rule("dailyLoss", "warning", 3, 5), rule("inactivity", "danger", 17, 21)])).toEqual([
      { level: "warning", code: "challenge_inactive", subject: "111", params: { days: 17, limit: 21 } },
      { level: "warning", code: "challenge_limit", subject: "111", params: { rule: "dailyLoss", used: 60 } },
    ]);
    expect(alerts("running", [rule("inactivity", "ok", 10, 21)])).toEqual([]);
    expect(alerts("breached", [rule("inactivity", "breached", 21, 21)])).toEqual([
      { level: "error", code: "challenge_breached", subject: "111", params: { rule: "inactivity" } },
    ]);
  });

  it("warns when more is lost at the stops than is left until a loss limit, and not once it is breached", () => {
    // 5 points in profit are 50, so 15 points to the stop are 150.
    const open = { ...position("", 50), entry: 100, price: 105, sl: 90, volume: 1, side: "buy" as const };
    const alerts = (left: [number, number], status: RuleResult["status"] = "ok", positions: Position[] = [open]) => {
      const rule = { status: "ok", value: 1, limit: 5, usage: 0.2, unit: "percent" } as const;
      const rules: RuleResult[] = [
        { ...rule, id: "dailyLoss", status, left: left[0], approximate: true },
        { ...rule, id: "maxLoss", left: left[1] },
      ];
      return buildOverview({
        time,
        labelPrefix: "ww",
        instances: [],
        lastLogs: new Map(),
        accounts: [
          {
            number: "111",
            displayName: "Main",
            currency: "USD",
            challenge: { name: "Prop", day: 2, status: "running", rules, tradingDayStart: "2026-09-25T00:00:00.000Z" },
            data: {
              stats: { balance: 1000, equity: 1050, time: time.toISOString() },
              positions,
              dealsToday: [],
            },
          },
        ],
      }).alerts;
    };
    const params = { risk: 150, currency: "USD" };
    const alert = { level: "warning", code: "account_open_risk", subject: "111" };
    expect(alerts([150, 400])).toEqual([]);
    expect(alerts([149, 400])).toEqual([
      { ...alert, params: { ...params, rule: "dailyLoss", left: 149, approximate: "true" } },
    ]);
    // The limit reached first.
    expect(alerts([149, 100])).toEqual([{ ...alert, params: { ...params, rule: "maxLoss", left: 100 } }]);
    expect(alerts([0, 100], "breached").map((x) => x.code)).toEqual(["challenge_breached"]);
    expect(alerts([1, 1], "ok", [])).toEqual([]);
    // One without a stop is not in the sum, and named.
    const { sl: _, ...noStop } = open;
    expect(alerts([400, 100], "ok", [open, { ...noStop, id: "b" }])[0]?.params).toEqual({
      ...params,
      rule: "maxLoss",
      left: 100,
      unknown: 1,
    });
  });
});

describe("trades of no instance on the account page", () => {
  // Two bots on one account and symbol: a trade opened by hand carries no label of theirs, so the rules cannot place it.
  const instances = [instance("m30", "111", "running"), instance("h1", "111", "running")];
  const byHand: Deal = { ...deal("", 60), id: "d-hand", positionId: "p-hand" };
  const input = { instances, labelPrefix: "ww" };

  it("lists every deal of the account, oldest first, with its instance where the rules know one", () => {
    const later = { ...deal("m30", 20), positionId: "p-bot", time: "2026-09-25T11:00:00.000Z" };
    expect(attributeDeals(input, "111", [later, byHand]).map((d) => [d.id, d.instance, d.manual])).toEqual([
      ["d-hand", undefined, undefined],
      ["d-m30-20", "m30", undefined],
    ]);
  });

  it("gives a deal attributed by hand to its instance and marks it, also when set to no instance", () => {
    const to = (owner: string | null) =>
      attributeDeals({ ...input, overrides: new Map([[overrideKey("111", "p-hand"), owner]]) }, "111", [byHand])[0];
    expect(to("h1")).toMatchObject({ instance: "h1", manual: true });
    expect(to(null)).toMatchObject({ manual: true });
    expect(to(null)).not.toHaveProperty("instance");
  });

  it("marks an open position attributed by hand", () => {
    const open = { ...position("", 5), id: "p-hand" };
    const detail = buildAccountDetail(
      {
        ...input,
        time,
        lastLogs: new Map(),
        overrides: new Map([[overrideKey("111", "p-hand"), "h1"]]),
        accounts: [
          {
            number: "111",
            displayName: "A",
            data: {
              stats: { balance: 1000, equity: 1005, time: time.toISOString() },
              positions: [open, position("m30", 1)],
              dealsToday: [],
            },
          },
        ],
      },
      "111",
    );
    expect(detail?.positions.map((p) => [p.id, p.instance, p.manual])).toEqual([
      ["p-hand", "h1", true],
      ["p-m30", "m30", undefined],
    ]);
  });
});

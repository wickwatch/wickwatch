import type { Alert, Exposure, Overview } from "@wickwatch/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AlertList from "../src/components/AlertList.vue";
import OpenRisk from "../src/components/OpenRisk.vue";
import { i18n, setLocale } from "../src/i18n";
import { router } from "../src/router";
import { session } from "../src/session";
import { system } from "../src/system";
import OverviewView from "../src/views/OverviewView.vue";

const overview: Overview = {
  time: "2026-09-25T12:00:00.000Z",
  accounts: [
    {
      number: "1111111",
      displayName: "Prop A",
      currency: "USD",
      credentialLabel: "Login A",
      state: "running",
      balance: 104180.2,
      equity: 104390.6,
      dayPnl: 320.4,
      openPositions: 1,
      instances: { total: 2, running: 2 },
    },
    {
      number: "2222222",
      displayName: "Prop B",
      state: "error",
      error: "auth_failed",
      openPositions: 0,
      instances: { total: 0, running: 0 },
    },
  ],
  instances: [
    {
      ref: "alpha",
      name: "alpha",
      account: "1111111",
      symbol: "GER40",
      period: "M5",
      status: "running",
      startedAt: "2026-09-22T08:00:00.000Z",
      restartCount: 0,
      openPositions: 1,
      dayPnl: -412.8,
      lastLog: { time: "2026-09-25T11:59:00.000Z", text: "Waiting for signal", level: "info" },
    },
  ],
  alerts: [{ level: "error", code: "account_error", subject: "2222222", params: { reason: "auth_failed" } }],
};

const side = { positions: 1, accounts: 1, unknown: 0 };
const EXPOSURE: Exposure = {
  time: overview.time,
  accounts: [
    {
      number: "1111111",
      displayName: "Prop A",
      currency: "USD",
      equity: 104390.6,
      positions: 2,
      pendingOrders: 1,
      risk: 1500.5,
      riskPct: 1.44,
      unknown: 1,
      limits: [
        { rule: "dailyLoss", left: 1200, exceeded: true },
        { rule: "maxLoss", left: 9000, exceeded: false, approximate: true },
      ],
    },
  ],
  markets: [
    {
      name: "DAX",
      joined: true,
      symbols: ["GER40", "GER40.cash"],
      buy: { ...side, risk: [{ currency: "USD", amount: 1500.5 }] },
      sell: { ...side, unknown: 1, risk: [] },
    },
  ],
  positions: [
    {
      id: "1",
      symbol: "GER40",
      side: "buy",
      volume: 1.5,
      account: "1111111",
      instance: "alpha",
      ref: "alpha",
      risk: 1500.5,
    },
    { id: "2", symbol: "GER40.cash", side: "sell", volume: 1, account: "1111111", unknown: "stop" },
  ],
  missing: [{ number: "2222222", displayName: "Prop B", reason: "auth_failed" }],
};
let exposure: () => Promise<Response>;

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setLocale("en", false);
  session.value = {
    setupRequired: false,
    masterKeyConfigured: true,
    user: { username: "admin", role: "admin", totpEnabled: true, apiTokens: 0 },
  };
  system.value = {
    version: "test",
    defaultLocale: "en",
    labelPrefix: "wickwatch",
    adapters: { runtime: "demo", broker: "demo", config: "demo" },
    capabilities: {
      backtest: false,
      optimize: false,
      partialClose: false,
      pendingOrders: true,
      emergencyStop: true,
      parameterExport: [],
    },
    algoFormats: ["algo"],
    parameterFormats: [],
    sourceUrl: "https://github.com/wickwatch/wickwatch",
    mcp: true,
    apiTokensRequire2fa: false,
    newsCalendar: false,
    charts: false,
  };
  exposure = () => json(EXPOSURE);
  fetchMock = vi.fn((input: URL) => {
    const path = input.pathname;
    if (path.endsWith("/overview")) return json(overview);
    if (path.endsWith("/exposure")) return exposure();
    if (path.endsWith("/emergency-stop"))
      return json({ stoppedInstances: ["alpha"], failedInstances: [], closed: 1, cancelled: 0 });
    if (path.endsWith("/instances/alpha/stop")) return json({ error: "unavailable" }, 503);
    return json({ error: "not_found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function render() {
  const wrapper = mount(OverviewView, { global: { plugins: [i18n, router] }, attachTo: document.body });
  await flushPromises();
  return wrapper;
}

describe("OverviewView", () => {
  it("shows accounts, instances and alerts with text and signs, not colour alone", async () => {
    const wrapper = await render();
    const text = wrapper.text();
    expect(text).toContain("Prop A");
    expect(text).toContain("104,180.20");
    expect(text).toContain("+320.40");
    expect(text).toContain("−412.80");
    expect(text).toContain("Running");
    expect(text).toContain("Not reachable");
    expect(text).toContain("Account 2222222 not reachable: Login failed – check the credentials.");
    expect(text).toContain("2 of 2 instances active");
    wrapper.unmount();
  });

  it("says in the alert how much is lost at the stops and how much is left", async () => {
    const params = { rule: "dailyLoss", risk: 1500.5, left: 1200, currency: "USD", approximate: "true" };
    const alerts = [{ level: "warning", code: "account_open_risk", subject: "1111111", params }];
    const respond = fetchMock.getMockImplementation() as (input: URL) => Promise<Response>;
    fetchMock.mockImplementation((input: URL) =>
      input.pathname.endsWith("/overview") ? json({ ...overview, alerts }) : respond(input),
    );
    const wrapper = await render();
    expect(wrapper.text()).toContain(
      "Account 1111111: if every stop loss is hit, 1,500.50 USD is lost, but only ≈ 1,200.00 USD is left until the Daily loss limit",
    );
    wrapper.unmount();
  });

  it("announces an alert that came while the page was open, once", async () => {
    const [failed] = overview.alerts;
    const stopped: Alert = { level: "warning", code: "instance_stopped", subject: "alpha", params: {} };
    const wrapper = mount(AlertList, { props: { alerts: [failed!] }, global: { plugins: [i18n] } });
    const news = () => wrapper.get("[role=status]").text();
    expect(news()).toBe("");
    await wrapper.setProps({ alerts: [failed!, stopped] });
    expect(news()).toBe("Warning: alpha is stopped");
    // The same alerts with other figures.
    await wrapper.setProps({ alerts: [{ ...failed!, params: { reason: "timeout" } }, stopped] });
    expect(news()).toBe("");
    const unclear = (symbol: string): Alert => {
      const params = { symbol, instances: "a, b" };
      return { level: "warning", code: "attribution_ambiguous", subject: "1111111", params };
    };
    await wrapper.setProps({ alerts: [unclear("US30")] });
    await wrapper.setProps({ alerts: [unclear("US30"), unclear("EURUSD")] });
    expect(news()).toMatch(/EURUSD/);
    expect(news()).not.toMatch(/US30/);
    wrapper.unmount();
  });

  it("shows the open risk by account next to its limits, and by market with its positions", async () => {
    const wrapper = await render();
    const section = wrapper.get("[aria-labelledby=exposure-title]");
    const [accounts, markets] = section.findAll("table");
    expect(accounts!.text()).toMatch(/1,500\.50 USD.*1\.4%/s);
    expect(accounts!.text()).toMatch(/Daily: 1,200\.00 USD.*Less than the open risk.*Max: ≈ 9,000\.00 USD/s);
    expect(accounts!.text()).toMatch(/2 positions.*1 with unknown risk.*1 pending order, not included/s);
    expect(section.text()).toContain("Prop B · 2222222");
    expect(section.text()).toContain("≈ Estimated:");
    expect(markets!.findAll("tbody tr")).toHaveLength(1);
    await markets!.get("button").trigger("click");
    expect(markets!.get("button").attributes("aria-expanded")).toBe("true");
    const rows = markets!.findAll("tbody tr").map((r) => r.text());
    expect(rows[0]).toMatch(/DAX.*GER40, GER40\.cash/s);
    expect(rows[1]).toMatch(/alpha.*GER40 · Prop A.*1,500\.50 USD.*Lots: 1\.5/s);
    expect(rows[2]).toMatch(/No instance.*GER40\.cash · Prop A.*No stop loss, risk unknown/s);
    wrapper.unmount();
  });

  it("keeps a market open when only the symbol with its name has positions left", async () => {
    const [market] = EXPOSURE.markets;
    const answer = (symbols: string[]) => () => json({ ...EXPOSURE, markets: [{ ...market, name: "GER40", symbols }] });
    exposure = answer(["GER40", "GER40.cash"]);
    const wrapper = mount(OpenRisk, { props: { time: "1" }, global: { plugins: [i18n, router] } });
    await flushPromises();
    await wrapper.get("button.toggle").trigger("click");
    exposure = answer(["GER40"]);
    await wrapper.setProps({ time: "2" });
    await flushPromises();
    expect(wrapper.text()).not.toContain("GER40, GER40.cash");
    expect(wrapper.get("button.toggle").attributes("aria-expanded")).toBe("true");
    wrapper.unmount();
  });

  it("shows no old risk when it did not load, and asks for none without open positions", async () => {
    exposure = () => json({ error: "internal" }, 500);
    const failed = await render();
    const section = failed.get("[aria-labelledby=exposure-title]");
    expect(section.find("[role=alert]").exists()).toBe(true);
    expect(section.find("table").exists()).toBe(false);
    failed.unmount();

    fetchMock.mockClear();
    const flat = { ...overview, accounts: overview.accounts.slice(0, 1).map((a) => ({ ...a, openPositions: 0 })) };
    const respond = fetchMock.getMockImplementation() as (input: URL) => Promise<Response>;
    fetchMock.mockImplementation((input: URL) => (input.pathname.endsWith("/overview") ? json(flat) : respond(input)));
    const wrapper = await render();
    expect(wrapper.find("[aria-labelledby=exposure-title]").exists()).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => (url as URL).pathname.endsWith("/exposure"))).toBe(false);
    wrapper.unmount();
  });

  it("says that positions are not known when an account did not answer or all is paused, not for a paused account", async () => {
    const respond = fetchMock.getMockImplementation() as (input: URL) => Promise<Response>;
    const shown = async (reason: Exposure["missing"][number]["reason"]) => {
      const account = { number: "1111111", displayName: "Prop A", instances: { total: 0, running: 0 } };
      // An account the user paused is known to have no position.
      const state =
        reason === "account_paused" ? { state: "paused", openPositions: 0 } : { state: "error", error: reason };
      exposure = () =>
        json({ ...EXPOSURE, accounts: [], markets: [], positions: [], missing: [{ ...account, reason }] });
      fetchMock.mockImplementation((input: URL) =>
        input.pathname.endsWith("/overview")
          ? json({ ...overview, accounts: [{ ...account, ...state }] })
          : respond(input),
      );
      const wrapper = await render();
      const section = wrapper.find("[aria-labelledby=exposure-title]");
      const result = section.exists() ? [section.text(), section.find("table").exists()] : undefined;
      wrapper.unmount();
      return result;
    };
    const unknown = [expect.stringMatching(/Positions not known.*Prop A · 1111111/), false];
    expect(await shown("timeout")).toEqual(unknown);
    expect(await shown("paused")).toEqual(unknown);
    expect(await shown("account_paused")).toBeUndefined();
  });

  it("shows a lost broker connection instead of running, with the time in the alert", async () => {
    const since = "2026-09-25T11:58:00.000Z";
    const lost: Overview = {
      ...overview,
      instances: overview.instances.map((i) => ({ ...i, connectionLostSince: since })),
      alerts: [{ level: "warning", code: "instance_disconnected", subject: "alpha", params: { since } }],
    };
    const answer = fetchMock.getMockImplementation() as (input: URL) => Promise<Response>;
    fetchMock.mockImplementation((input: URL) => (input.pathname.endsWith("/overview") ? json(lost) : answer(input)));
    const wrapper = await render();
    const text = wrapper.text();
    expect(wrapper.find("tbody .pill").text()).toBe("Connection lost");
    expect(text).toContain("alpha: connection to the broker lost since");
    expect(text).not.toContain(since);
    wrapper.unmount();
  });

  it("shows a running instance whose bot gives no sign of life", async () => {
    const since = "2026-09-25T11:58:00.000Z";
    const silent: Overview = {
      ...overview,
      instances: overview.instances.map((i) => ({ ...i, silentSince: since })),
      alerts: [{ level: "error", code: "instance_silent", subject: "alpha", params: { since } }],
    };
    const answer = fetchMock.getMockImplementation() as (input: URL) => Promise<Response>;
    fetchMock.mockImplementation((input: URL) => (input.pathname.endsWith("/overview") ? json(silent) : answer(input)));
    const wrapper = await render();
    const text = wrapper.text();
    expect(wrapper.find("tbody .pill").text()).toBe("No sign of life");
    expect(text).toContain("alpha is running but gave no sign of life since");
    expect(text).not.toContain(since);
    wrapper.unmount();
  });

  it("hides start, stop, restart and the emergency stop from viewers, but offers the log", async () => {
    session.value = {
      setupRequired: false,
      masterKeyConfigured: true,
      user: { username: "anna", role: "viewer", totpEnabled: false, apiTokens: 0 },
    };
    const wrapper = await render();
    const labels = wrapper.findAll("button").map((b) => b.text());
    expect(labels).not.toContain("Stop");
    expect(labels).not.toContain("Emergency stop");
    const actions = wrapper
      .findAll("[aria-labelledby=instances-title] tbody button")
      .map((b) => b.attributes("aria-label") ?? "");
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((label) => label.startsWith("Show log: "))).toBe(true);
    wrapper.unmount();
  });

  it("opens the log of a row in the larger view and closes its stream with it", async () => {
    const streams: { url: string; closed: boolean }[] = [];
    vi.stubGlobal(
      "EventSource",
      class {
        static readonly CLOSED = 2;
        readonly stream: { url: string; closed: boolean };
        constructor(url: URL) {
          this.stream = { url: String(url), closed: false };
          streams.push(this.stream);
        }
        addEventListener() {}
        close() {
          this.stream.closed = true;
        }
      },
    );
    const wrapper = await render();
    expect(streams).toEqual([]);

    await wrapper.find('button[aria-label="Show log: alpha"]').trigger("click");
    const dialog = wrapper.findAll("dialog").find((d) => d.find("h2").text() === "Live log: alpha")!;
    expect(dialog.find("input[type=search]").exists()).toBe(true);
    expect(streams).toEqual([{ url: "http://localhost/api/v1/instances/alpha/logs/stream?tail=1000", closed: false }]);

    await dialog.find('button[aria-label="Close"]').trigger("click");
    expect(streams[0]?.closed).toBe(true);
    wrapper.unmount();
  });

  it("renders German when the locale changes", async () => {
    setLocale("de", false);
    const wrapper = await render();
    expect(wrapper.text()).toContain("104.180,20");
    expect(wrapper.text()).toContain("Läuft");
    expect(wrapper.text()).toContain("Notstopp");
    wrapper.unmount();
  });

  it("asks for confirmation before the emergency stop and sends the account number", async () => {
    const wrapper = await render();
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Emergency stop")!
      .trigger("click");
    const dialog = wrapper
      .findAll("dialog")
      .find((d) => d.findAll("button").some((b) => b.text() === "Stop and close everything"))!;
    expect(dialog.text()).toContain("Stop all instances on account Prop A · 1111111");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("emergency-stop"))).toBe(false);

    await dialog
      .findAll("button")
      .find((b) => b.text() === "Stop and close everything")!
      .trigger("click");
    await flushPromises();

    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("emergency-stop"));
    expect(String(call?.[0])).toBe("http://localhost/api/v1/accounts/1111111/emergency-stop");
    expect(call?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ confirm: "1111111" }) });
    expect(wrapper.find('[role="status"]').text()).toBe(
      "Emergency stop 1111111: 1 instances stopped, 1 positions closed, 0 orders cancelled.",
    );
    wrapper.unmount();
  });

  it("reports a failed instance action with the translated reason", async () => {
    const wrapper = await render();
    // The row action names its instance, for screen readers and in the tooltip.
    const stop = wrapper.find('button[aria-label="Stop: alpha"]');
    expect(stop.attributes("data-tooltip")).toBe("Stop: alpha");
    await stop.trigger("click");
    await flushPromises();
    expect(wrapper.find('[role="status"]').text()).toBe("Stop alpha failed: Service not reachable – try again later.");
    wrapper.unmount();
  });
});

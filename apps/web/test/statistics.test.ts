import type { Statistics, TradeGroup } from "@wickwatch/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n, setLocale } from "../src/i18n";
import { router } from "../src/router";
import StatisticsView from "../src/views/StatisticsView.vue";

const money = (currency: string, net: number) => ({ currency, net, maxDrawdown: 12.5, profitFactor: 1.5 });
const group = (name: string | undefined, trades: number, amounts: TradeGroup["stats"]["money"]): TradeGroup => ({
  key: name ?? "none",
  ...(name ? { name } : {}),
  stats: { trades, wins: 1, losses: 1, winRate: 0.5, averageR: 0.2, totalR: 4, rTrades: trades, money: amounts },
});
const bots = [
  group("Loser", 40, [money("USD", -100)]),
  group("Mixed", 50, [money("USD", 20), money("EUR", 30)]),
  group("Lucky", 5, [money("USD", 500)]),
  group("Euro", 40, [money("EUR", 900)]),
];
const STATS: Statistics = {
  range: { to: "2026-12-24T12:00:00.000Z" },
  total: group("", 95, [money("USD", 420), money("EUR", 30)]).stats,
  groups: {
    bot: bots,
    instance: [
      { ...group("alpha", 40, [money("USD", 1)]), account: "1111111", ref: "ww-alpha" },
      group(undefined, 40, [money("USD", 2)]),
    ],
    symbol: [],
    account: [{ ...group("Main", 40, [money("USD", 1)]), account: "1111111" }],
  },
  incomplete: [
    { number: "2222222", displayName: "Paused", older: true, paused: true, until: "2026-11-01T12:00:00.000Z" },
    { number: "1111111", displayName: "Main", older: false, paused: false, until: "2026-12-01T12:00:00.000Z" },
  ],
};
const ACCOUNTS = [
  { id: 1, number: "1111111", displayName: "Main" },
  { id: 2, number: "2222222", displayName: "Paused" },
];

let searches: string[];
let answer: () => Promise<Response>;
beforeEach(() => {
  setLocale("en", false);
  searches = [];
  answer = () => Promise.resolve(new Response(JSON.stringify(STATS)));
  vi.stubGlobal(
    "fetch",
    vi.fn((input: URL) => {
      if (!input.pathname.endsWith("/statistics")) return Promise.resolve(new Response(JSON.stringify(ACCOUNTS)));
      searches.push(input.search);
      return answer();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function render() {
  const wrapper = mount(StatisticsView, { global: { plugins: [i18n, router] } });
  await flushPromises();
  const click = async (text: string) => {
    await wrapper
      .findAll("button")
      .find((b) =>
        b
          .text()
          .replace(/^[↑↓]\s*/, "")
          .startsWith(text),
      )!
      .trigger("click");
    await flushPromises();
  };
  return { wrapper, click, names: () => wrapper.findAll("tbody th").map((h) => h.text()) };
}

describe("StatisticsView", () => {
  it("lists the bots by net result with a total, amounts per currency, and marks few trades", async () => {
    const { wrapper, names } = await render();
    expect(names()).toEqual(["Lucky", "Mixed", "Loser", "Euro", "Total"]);
    const rows = wrapper.findAll("tbody tr");
    expect(rows[0]!.text()).toContain("few trades");
    expect(rows[1]!.text()).not.toContain("few trades");
    expect(rows[1]!.findAll("td")[5]!.text()).toBe("+20.00 USD+30.00 EUR");
    expect(rows[1]!.findAll("td")[2]!.text()).toBe("1.50 USD1.50 EUR");
    expect(rows[0]!.findAll("td")[2]!.text()).toBe("1.50");
    expect(rows[2]!.findAll("td")[6]!.text()).toBe("−12.50 USD");
    expect(wrapper.text()).toContain("still missing for: Paused · 2222222.");
    expect(wrapper.text()).toMatch(/could not ask the broker about Main · 1111111 since .*2026/);
    expect(wrapper.text()).toContain("fewer than 30");
    expect(wrapper.find('[role="status"]').text()).toMatch(
      /95 trades.*about Paused · 2222222 since .* because of a pause.*Warning.*still missing/s,
    );
  });

  it("sorts by a column, and the other way round on the second click", async () => {
    const { wrapper, click, names } = await render();
    await click("Trades");
    expect(names()).toEqual(["Mixed", "Loser", "Euro", "Lucky", "Total"]);
    expect(wrapper.find('[aria-sort="descending"]').text()).toContain("Trades");
    await click("Trades");
    expect(names()).toEqual(["Lucky", "Loser", "Euro", "Mixed", "Total"]);
  });

  it("switches the comparison without loading; links instances and accounts", async () => {
    const { wrapper, click, names } = await render();
    await click("Instance");
    expect(names()).toEqual(["No instance", "alpha", "Total"]);
    expect(wrapper.find("tbody a").attributes("href")).toBe("/instances/ww-alpha");
    await click("Account");
    // One row needs no total.
    expect(names()).toEqual(["Main · 1111111"]);
    expect(wrapper.find("tbody a").attributes("href")).toBe("/accounts/1111111");
    await click("Symbol");
    expect(wrapper.text()).toContain("No closed trades in this time range.");
    expect(searches).toEqual(["?days=90"]);
  });

  it("names the account of instances with the same name", async () => {
    const twin = (account: string) => ({ ...group("alpha", 40, [money("USD", 1)]), key: account, account });
    const groups = { ...STATS.groups, instance: [twin("1111111"), twin("2222222"), bots[0]!] };
    answer = () => Promise.resolve(new Response(JSON.stringify({ ...STATS, groups })));
    const { click, names } = await render();
    await click("Instance");
    expect(names()).toEqual(["alpha · 1111111", "alpha · 2222222", "Loser", "Total"]);
  });

  it("loads for the range and account chosen, and shows no old figures after an error", async () => {
    const { wrapper, click } = await render();
    await click("All");
    await wrapper.find("select").setValue("1111111");
    await flushPromises();
    expect(searches).toEqual(["?days=90", "", "?account=1111111"]);

    answer = () => Promise.resolve(new Response(JSON.stringify({ error: "internal" }), { status: 500 }));
    await click("30 days");
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(wrapper.find("table").exists()).toBe(false);
  });
});

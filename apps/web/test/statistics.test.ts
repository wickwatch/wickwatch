import type { Statistics, TradeGroup } from "@wickwatch/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n, setLocale } from "../src/i18n";
import { router } from "../src/router";
import { session } from "../src/session";
import StatisticsView from "../src/views/StatisticsView.vue";

const money = (currency: string, net: number) => ({ currency, net, maxDrawdown: 12.5, profitFactor: 1.5 });
const group = (name: string | undefined, trades: number, amounts: TradeGroup["stats"]["money"]): TradeGroup => ({
  key: name ?? "unknown",
  ...(name ? { name } : {}),
  stats: {
    trades,
    wins: 1,
    losses: 1,
    winRate: 0.5,
    averageR: 0.2,
    totalR: 4,
    rTrades: trades,
    longestWinStreak: 4,
    longestLossStreak: 3,
    money: amounts,
  },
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
    side: [group("buy", 40, [money("USD", 1)])],
    account: [{ ...group("Main", 40, [money("USD", 1)]), account: "1111111" }],
    month: [group("2026-11", 40, [money("USD", 1)]), group("2026-12", 40, [money("USD", 9)])],
    weekday: [
      group("1", 40, [money("USD", 1)]),
      group("0", 40, [money("USD", 9)]),
      group(undefined, 3, [money("USD", -5)]),
    ],
    hour: [group("9", 40, [money("USD", 1)])],
    tag: [group("News", 40, [money("USD", 1)]), { ...group(undefined, 60, [money("USD", 9)]), key: "," }],
  },
  heatmap: [
    {
      weekday: "1",
      hour: "9",
      trades: 40,
      averageR: 0.25,
      rTrades: 2,
      money: [{ currency: "USD", net: 100, trades: 40 }],
    },
    {
      weekday: "2",
      hour: "11",
      trades: 40,
      money: [
        { currency: "USD", net: -50, trades: 5 },
        { currency: "EUR", net: -0.4, trades: 35 },
      ],
    },
  ],
  bots: bots.map(({ key, name }) => ({ key, name: name! })),
  instances: [{ key: '["none"]' }, { key: '["instance","1111111","alpha"]', name: "alpha", account: "1111111" }],
  symbols: ["NAS100", "USTEC"].map((name) => ({ key: name, name })),
  months: ["2026-11", "2026-12"].map((name) => ({ key: name, name })),
  tags: [{ key: "News", name: "News" }, { key: "," }],
  timeZone: "Europe/Berlin",
  hidden: [],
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
beforeEach(async () => {
  setLocale("en", false);
  session.value = { user: { username: "sam", role: "viewer" }, setupRequired: false } as typeof session.value;
  searches = [];
  answer = () => Promise.resolve(new Response(JSON.stringify(STATS)));
  vi.stubGlobal(
    "fetch",
    vi.fn((input: URL) => {
      if (!/\/statistics(\/trades\.csv)?$/.test(input.pathname))
        return Promise.resolve(new Response(JSON.stringify(ACCOUNTS)));
      const params = new URLSearchParams(input.search);
      expect(params.get("timeZone")).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
      params.delete("timeZone");
      searches.push(params.size ? `?${params.toString()}` : "");
      return answer();
    }),
  );
  await router.push("/statistics");
});
/** The address is shared by the tests: a page still mounted would follow it into the next one. */
let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  vi.unstubAllGlobals();
});

async function render() {
  const wrapper = mount(StatisticsView, { global: { plugins: [i18n, router] } });
  unmount = () => wrapper.unmount();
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
  const field = (label: string) => wrapper.findAll(".filter").find((f) => f.get("span").text() === label)!;
  /** Opens the filter if needed and ticks or unticks a value. */
  const tick = async (label: string, value: string) => {
    if (!field(label).find("input").exists()) await field(label).get("button").trigger("click");
    await field(label)
      .findAll("label")
      .find((l) => l.text() === value)!
      .get("input")
      .trigger("change");
    await flushPromises();
  };
  return { wrapper, click, field, tick, names: () => wrapper.findAll("tbody th").map((h) => h.text()) };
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
      /95 trades.*about Paused · 2222222 on .* because of a pause.*Warning.*still missing/s,
    );
  });

  it("lets admins hide a deleted bot and bring it back", async () => {
    const gone = { ...STATS, groups: { ...STATS.groups, bot: bots.map((b, i) => (i ? b : { ...b, gone: true })) } };
    const hidden = {
      ...STATS,
      bots: STATS.bots.filter((b) => b.key !== "Loser"),
      // Its only instance goes with it.
      instances: STATS.instances.slice(0, 1),
      hidden: [{ id: 7, dimension: "bot", name: "Loser", since: "2026-12-26T12:00:00.000Z", inUse: true }],
    };
    answer = () => Promise.resolve(new Response(JSON.stringify(gone)));
    const viewer = await render();
    expect(viewer.wrapper.find('[aria-label="Hide Loser from the statistics"]').exists()).toBe(false);
    viewer.wrapper.unmount();

    session.value = { user: { username: "sam", role: "admin" }, setupRequired: false } as typeof session.value;
    await router.push("/statistics?bot=Loser&bot=Mixed&instance=%5B%22instance%22%2C%221111111%22%2C%22alpha%22%5D");
    const { wrapper, click } = await render();
    document.body.append(wrapper.element);
    expect(wrapper.findAll('[aria-label^="Hide "]')).toHaveLength(1);
    const reads = fetch as unknown as ReturnType<typeof vi.fn>;
    const respond = reads.getMockImplementation() as (input: URL, init?: RequestInit) => Promise<Response>;
    const sent: string[] = [];
    reads.mockImplementation((input: URL, init?: RequestInit) => {
      if (!input.pathname.includes("/statistics/hidden")) return respond(input, init);
      sent.push(`${init?.method ?? ""} ${input.pathname.split("/v1/")[1] ?? ""} ${String(init?.body ?? "")}`.trim());
      answer = () => Promise.resolve(new Response(JSON.stringify(init?.method === "DELETE" ? STATS : hidden)));
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    await wrapper.get('[aria-label="Hide Loser from the statistics"]').trigger("click");
    // Another view meanwhile changes nothing about it.
    await click("Month");
    await flushPromises();
    expect(document.activeElement?.tagName).toBe("SUMMARY");
    expect(wrapper.text()).toContain("Loser is hidden from the statistics.");
    expect(wrapper.get("details").text()).toMatch(/Hidden bots and instances: 1.*Loser/s);
    // No filter is left on what is not there any more.
    expect(searches.at(-1)).toBe("?days=90&bot=Mixed");
    await wrapper.get('[aria-label="Show again: Bot: Loser"]').trigger("click");
    // In use again: it asks first.
    expect(sent).toHaveLength(1);
    await wrapper.get("dialog .btn--danger").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Bot: Loser is no longer hidden.");
    expect(wrapper.find("details").exists()).toBe(false);
    expect(sent).toEqual(['POST statistics/hidden {"dimension":"bot","key":"Loser"}', "DELETE statistics/hidden/7"]);
  });

  it("keeps the filter on other bots when the range changes while it hides", async () => {
    session.value = { user: { username: "sam", role: "admin" }, setupRequired: false } as typeof session.value;
    const gone = { ...STATS, groups: { ...STATS.groups, bot: bots.map((b) => ({ ...b, gone: true })) } };
    answer = () => Promise.resolve(new Response(JSON.stringify(gone)));
    await router.push("/statistics?bot=Loser&bot=Mixed");
    const { wrapper, click } = await render();
    const pending: ((response: Response) => void)[] = [];
    answer = () => new Promise((resolve) => pending.push(resolve));
    await wrapper.get('[aria-label="Hide Loser from the statistics"]').trigger("click");
    await flushPromises();
    await click("30 days");
    // Neither traded in that range.
    const hidden = [1, 2].map((id) => ({
      id,
      dimension: "bot",
      name: "Loser",
      since: `2026-12-2${String(id)}T12:00:00.000Z`,
    }));
    const later = JSON.stringify({ ...STATS, bots: [], hidden });
    answer = () => Promise.resolve(new Response(later));
    expect(pending).toHaveLength(2);
    for (const respond of pending) respond(new Response(later));
    await flushPromises();
    expect(router.currentRoute.value.query["bot"]).toEqual(["Mixed"]);
    // Two of one name are told apart by the time.
    const labels = wrapper.findAll('[aria-label^="Show again"]').map((b) => b.attributes("aria-label"));
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
  });

  it("does not touch the next page's address or a focus that moved on while it hides", async () => {
    session.value = { user: { username: "sam", role: "admin" }, setupRequired: false } as typeof session.value;
    const gone = { ...STATS, groups: { ...STATS.groups, bot: bots.map((b) => ({ ...b, gone: true })) } };
    const hidden = {
      ...STATS,
      bots: STATS.bots.filter((b) => b.key !== "Loser"),
      hidden: [{ id: 7, dimension: "bot", name: "Loser", since: "2026-12-26T12:00:00.000Z" }],
    };
    // The router forgets where it is once the last app using it is gone.
    const app = mount({ template: "<i />" }, { global: { plugins: [router] } });
    for (const leave of [false, true]) {
      answer = () => Promise.resolve(new Response(JSON.stringify(gone)));
      await router.push("/statistics?bot=Loser&bot=Mixed");
      const { wrapper } = await render();
      document.body.append(wrapper.element);
      let respond: (() => void) | undefined;
      answer = () =>
        new Promise((resolve) => {
          respond = () => resolve(new Response(JSON.stringify(hidden)));
        });
      const button = wrapper.get<HTMLButtonElement>('[aria-label="Hide Loser from the statistics"]');
      button.element.focus();
      await button.trigger("click");
      await flushPromises();
      const other = wrapper.get<HTMLButtonElement>("thead button").element;
      other.focus();
      if (leave) {
        await router.push("/journal?bot=Loser");
        wrapper.unmount();
        unmount = undefined;
      }
      respond!();
      await flushPromises();
      if (leave) expect(router.currentRoute.value.fullPath).toBe("/journal?bot=Loser");
      else {
        expect(document.activeElement).toBe(other);
        expect(router.currentRoute.value.query["bot"]).toEqual(["Mixed"]);
        wrapper.unmount();
      }
    }
    app.unmount();
  });

  it("compares and filters by tag, also trades without one", async () => {
    await router.push("/statistics?tag=NEWS&tag=news&tag=%20");
    const { wrapper, click, names } = await render();
    expect(searches).toEqual(["?days=90&tag=NEWS"]);
    expect(wrapper.findAll(".chip").map((c) => c.text())).toEqual(["Tag: News"]);
    await router.push("/statistics?by=tag");
    await flushPromises();
    expect(names()).toEqual(["Without a tag", "News", "Total"]);
    expect(wrapper.text()).toContain("do not add up to the total");
    await wrapper.get('[aria-label="Only Without a tag"]').trigger("click");
    await flushPromises();
    expect(new URLSearchParams(searches.at(-1)).get("tag")).toBe(",");
    await click("Symbol");
    expect(wrapper.findAll(".chip").map((c) => c.text())).toEqual(["Tag: Without a tag"]);
  });

  it("links to the trades of the selection", async () => {
    await router.push("/statistics?days=30&by=symbol&side=buy");
    const { wrapper } = await render();
    const link = wrapper.findAll("a").find((l) => l.text() === "Show trades")!;
    expect(link.attributes("href")).toBe("/journal?days=30&side=buy");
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
    expect(wrapper.text()).toContain("No closed trades for this selection.");
    expect(searches).toEqual(["?days=90"]);
  });

  it("shows weekdays and hours in their order until sorted, and goes back to net", async () => {
    const { wrapper, click, names } = await render();
    await click("Weekday");
    expect(names()).toEqual(["Monday", "Sunday", "Opening time unknown", "Total"]);
    expect(wrapper.text()).toContain("in the time zone Europe/Berlin");
    await click("Net");
    expect(names()).toEqual(["Sunday", "Monday", "Opening time unknown", "Total"]);
    await click("Time of day");
    expect(names()).toEqual(["09:00 AM–09:59 AM"]);
    await click("Bot");
    expect(names()[0]).toBe("Lucky");
  });

  it("compares by month in their order, offers the newest first and ignores one that does not exist", async () => {
    await router.push("/statistics?month=2026-13&month=2026-10");
    const { wrapper, field, names } = await render();
    expect(searches).toEqual(["?days=90&month=2026-10"]);
    expect(wrapper.text()).toContain("Month, weekday and time of day are filtered in the time zone Europe/Berlin");
    // Not by its text alone: the chip of the filter begins with it, too.
    await wrapper
      .get(".card")
      .findAll("button")
      .find((b) => b.text() === "Month")!
      .trigger("click");
    expect(names()).toEqual(["November 2026", "December 2026", "Total"]);
    await field("Month").get("button").trigger("click");
    const offered = field("Month")
      .findAll("label")
      .map((l) => l.text());
    // The chosen one has no trades in the range and is still offered, in its place.
    expect(offered.slice(-3)).toEqual(["December 2026", "November 2026", "October 2026"]);
    await wrapper.get('[aria-label="Only December 2026"]').trigger("click");
    await flushPromises();
    expect(searches.at(-1)).toBe("?days=90&month=2026-12");
  });

  it("says when the time range leaves out trades of a chosen month, in every comparison", async () => {
    const from = "2026-09-26T12:00:00.000Z";
    answer = () => Promise.resolve(new Response(JSON.stringify({ ...STATS, range: { ...STATS.range, from } })));
    const hint = "leaves out trades of a chosen month";
    await router.push("/statistics?month=2026-10");
    const { wrapper } = await render();
    expect(wrapper.text()).not.toContain(hint);
    await router.push("/statistics?month=2026-10&month=2026-09&by=heatmap");
    await flushPromises();
    // Where it is announced.
    expect(wrapper.get(".notices[role=status]").text()).toContain(hint);
    answer = () => Promise.resolve(new Response(JSON.stringify(STATS)));
    await router.push("/statistics?month=2026-09&days=all");
    await flushPromises();
    expect(wrapper.text()).not.toContain(hint);
  });

  it("asks for one bot, which stays chosen without trades, and exports what is shown", async () => {
    const { wrapper, click, field, tick } = await render();
    await tick("Bot", "Euro");
    expect(searches.at(-1)).toBe("?days=90&bot=Euro");
    const exported = (init: ResponseInit) => {
      answer = () => Promise.resolve(new Response(JSON.stringify({ error: "internal" }), init));
      return click("Export CSV");
    };
    const saved: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    await exported({ headers: { "content-disposition": 'attachment; filename="trades.csv"' } });
    expect(searches.at(-1)).toBe("?days=90&bot=Euro&decimal=point");
    expect(saved).toEqual(["trades.csv"]);
    await exported({ status: 500 });
    expect(saved).toHaveLength(1);
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    vi.restoreAllMocks();

    const without = { ...STATS, bots: STATS.bots.filter((b) => b.key !== "Euro") };
    answer = () => Promise.resolve(new Response(JSON.stringify(without)));
    await click("30 days");
    expect(searches.at(-1)).toBe("?days=30&bot=Euro");
    expect(field("Bot").get("button").text()).toBe("Euro");
  });

  it("combines filters, keeps them in the address and takes them away by their chips", async () => {
    const { wrapper, click, field, tick } = await render();
    await tick("Symbol", "NAS100");
    await tick("Symbol", "USTEC");
    await tick("Weekday", "Tuesday");
    expect(searches.at(-1)).toBe("?days=90&symbol=NAS100&symbol=USTEC&weekday=2");
    expect(field("Symbol").get("button").text()).toBe("2 chosen");
    expect(router.currentRoute.value.query).toEqual({ symbol: ["NAS100", "USTEC"], weekday: ["2"] });
    const chips = () => wrapper.findAll(".chip").map((c) => c.text());
    expect(chips()).toEqual(["Symbol: NAS100", "Symbol: USTEC", "Weekday: Tuesday"]);

    await wrapper.get('[aria-label="Remove filter: Symbol: NAS100"]').trigger("click");
    await flushPromises();
    expect(chips()).toEqual(["Symbol: USTEC", "Weekday: Tuesday"]);
    expect(searches.at(-1)).toBe("?days=90&symbol=USTEC&weekday=2");
    await click("Reset filters");
    expect(searches.at(-1)).toBe("?days=90");
    expect(chips()).toEqual([]);
    expect(router.currentRoute.value.query).toEqual({});
  });

  it("opens with what the address says, ignoring values that do not exist, and follows it", async () => {
    const bot = encodeURIComponent('["algo","gone"]');
    await router.push(`/statistics?days=all&by=weekday&hour=9&hour=99&side=long&bot=${bot}`);
    const { wrapper, names } = await render();
    expect(searches).toEqual([`?${new URLSearchParams({ bot: '["algo","gone"]', hour: "9" }).toString()}`]);
    expect(names()[0]).toBe("Monday");
    expect(wrapper.findAll(".chip").map((c) => c.text())).toEqual(["Bot: gone", "Time of day: 09:00 AM–09:59 AM"]);
    // The link in the header while on the page.
    await router.push("/statistics");
    await flushPromises();
    expect(searches.at(-1)).toBe("?days=90");
    // Leaving loads nothing.
    await router.push("/profile");
    await flushPromises();
    expect(searches).toHaveLength(2);
  });

  it("shows weekday by hour as a heatmap, and narrows to a cell and back", async () => {
    const { wrapper, click, names } = await render();
    await click("Weekday × time");
    expect(router.currentRoute.value.query).toEqual({ by: "heatmap" });
    // The hour without trades in between stays as a gap; no trades on the weekend.
    expect(names()).toEqual(["09:00 AM", "10:00 AM", "11:00 AM"]);
    expect(wrapper.findAll("thead th")).toHaveLength(6);
    const cells = () => wrapper.findAll(".heat").map((c) => c.attributes("aria-label"));
    expect(cells()).toEqual([
      "Monday 09:00 AM, +100 USD, 40 trades",
      "Tuesday 11:00 AM, −50 USD, from 5 of 40 trades, few trades",
    ]);
    await click("Net EUR");
    // Cents keep their sign.
    expect(cells()[1]).toBe("Tuesday 11:00 AM, −0.40 EUR, from 35 of 40 trades");
    await click("Avg R");
    expect(cells()).toEqual([
      "Monday 09:00 AM, +0.25 R, from 2 of 40 trades, few trades",
      "Tuesday 11:00 AM, –, from 0 of 40 trades",
    ]);

    await wrapper.findAll(".heat")[1]!.trigger("click");
    await flushPromises();
    expect(searches.at(-1)).toBe("?days=90&weekday=2&hour=11");
    expect(wrapper.findAll(".heat")[1]!.attributes("aria-pressed")).toBe("true");
    await wrapper.findAll(".heat")[1]!.trigger("click");
    await flushPromises();
    expect(searches.at(-1)).toBe("?days=90");
  });

  it("says which trades the heatmap leaves out, instead of that there are none", async () => {
    const hour = [{ ...group(undefined, 3, [money("USD", 1)]) }];
    const only = { ...STATS, heatmap: [], groups: { ...STATS.groups, hour } };
    answer = () => Promise.resolve(new Response(JSON.stringify(only)));
    await router.push("/statistics?by=heatmap");
    const { wrapper } = await render();
    expect(wrapper.text()).toContain("3 trades without a known opening time are not shown.");
    expect(wrapper.text()).not.toContain("No closed trades");
  });

  it("brings back the weekdays chosen before a cell was clicked", async () => {
    await router.push("/statistics?by=heatmap&weekday=2&weekday=3");
    const { wrapper } = await render();
    for (const expected of ["?days=90&weekday=2&hour=11", "?days=90&weekday=2&weekday=3"]) {
      await wrapper.findAll(".heat")[1]!.trigger("click");
      await flushPromises();
      expect(searches.at(-1)).toBe(expected);
    }
  });

  it("undoes a row click also after a cell of the same weekday was clicked", async () => {
    await router.push("/statistics?by=weekday&weekday=1&weekday=0");
    const { wrapper, click } = await render();
    const press = async (selector: string) => {
      await wrapper.get(selector).trigger("click");
      await flushPromises();
      return searches.at(-1);
    };
    expect(await press('[aria-label="Only Monday"]')).toBe("?days=90&weekday=1");
    await click("Weekday × time");
    expect(await press(".heat")).toBe("?days=90&weekday=1&hour=9");
    expect(await press(".heat")).toBe("?days=90&weekday=1");
    // By its full text: the chip starts with "Weekday", too.
    await wrapper
      .findAll(".card button")
      .find((b) => b.text() === "Weekday")!
      .trigger("click");
    await flushPromises();
    expect(await press('[aria-label="Only Monday"]')).toBe("?days=90&weekday=1&weekday=0");
  });

  it("brings back several values chosen before a row was clicked", async () => {
    await router.push("/statistics?by=weekday&weekday=1&weekday=0");
    const { wrapper } = await render();
    const only = () => wrapper.get('[aria-label="Only Monday"]');
    await only().trigger("click");
    await flushPromises();
    expect(searches.at(-1)).toBe("?days=90&weekday=1");
    await only().trigger("click");
    await flushPromises();
    expect(searches.at(-1)).toBe("?days=90&weekday=1&weekday=0");
  });

  it("names the time zone of a weekday filter in every comparison", async () => {
    await router.push("/statistics?weekday=1");
    const { wrapper } = await render();
    expect(wrapper.text()).toContain("filtered in the time zone Europe/Berlin");
  });

  it("keeps the choices and the focus after a failed load", async () => {
    const { wrapper, click, field, tick } = await render();
    const root = document.body.appendChild(document.createElement("div"));
    root.append(wrapper.element);
    await click("Weekday");
    answer = () => Promise.resolve(new Response(JSON.stringify({ error: "internal" }), { status: 500 }));
    const row = wrapper.get<HTMLElement>('[aria-label="Only Monday"]');
    row.element.focus();
    await row.trigger("click");
    await flushPromises();
    expect(wrapper.find("table").exists()).toBe(false);
    expect(document.activeElement).toBe(field("Bot").get("button").element);
    await wrapper.get(".chip").trigger("click");
    await flushPromises();
    expect(document.activeElement).toBe(field("Bot").get("button").element);
    await tick("Symbol", "USTEC");
    expect(searches.at(-1)).toBe("?days=90&symbol=USTEC");
    root.remove();
  });

  it("keeps a value without trades in the open list when it is unticked", async () => {
    await router.push("/statistics?symbol=GONE");
    const { field, tick } = await render();
    await tick("Symbol", "GONE");
    expect(searches.at(-1)).toBe("?days=90");
    expect(
      field("Symbol")
        .findAll("label")
        .map((l) => l.text()),
    ).toContain("GONE");
  });

  it("moves the focus on when the filter of the only account goes with its value", async () => {
    await router.push("/statistics?account=1111111");
    vi.stubGlobal(
      "fetch",
      vi.fn((input: URL) => {
        const body = input.pathname.endsWith("/statistics") ? STATS : ACCOUNTS.slice(0, 1);
        return Promise.resolve(new Response(JSON.stringify(body)));
      }),
    );
    const { wrapper, field, tick } = await render();
    const root = document.body.appendChild(document.createElement("div"));
    root.append(wrapper.element);
    await tick("Account", "Main · 1111111");
    expect(field("Account")).toBeUndefined();
    expect(document.activeElement).toBe(field("Bot").get("button").element);
    root.remove();
  });

  it("does not claim there are no trades before anything is loaded", async () => {
    answer = () => Promise.resolve(new Response(JSON.stringify({ error: "internal" }), { status: 500 }));
    const { field } = await render();
    await field("Symbol").get("button").trigger("click");
    expect(field("Symbol").text()).toContain("Not loaded.");
  });

  it("narrows to a row by a click on it or its button, and back", async () => {
    const { wrapper, click } = await render();
    await click("Weekday");
    await wrapper.findAll("tbody tr")[0]!.findAll("td")[1]!.trigger("click");
    await flushPromises();
    // The fixtures use the name as key.
    expect(searches.at(-1)).toBe("?days=90&weekday=1");
    const button = wrapper.get('[aria-label="Only Monday"]');
    expect(button.attributes("aria-pressed")).toBe("true");
    await button.trigger("click");
    await flushPromises();
    expect(searches.at(-1)).toBe("?days=90");
    // The total is no group.
    await wrapper.get("tr.total").trigger("click");
    await flushPromises();
    expect(searches).toHaveLength(3);
  });

  it("falls back to UTC when the server does not know the browser's time zone", async () => {
    const zones: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: URL) => {
        if (!input.pathname.endsWith("/statistics")) return Promise.resolve(new Response(JSON.stringify(ACCOUNTS)));
        zones.push(input.searchParams.get("timeZone"));
        const known = zones.at(-1) === "UTC";
        const body = known ? STATS : { error: "invalid_timezone" };
        return Promise.resolve(new Response(JSON.stringify(body), { status: known ? 200 : 400 }));
      }),
    );
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
    zone.mockReturnValue({ timeZone: "Etc/Unknown" } as Intl.ResolvedDateTimeFormatOptions);
    const { names } = await render();
    zone.mockRestore();
    expect(zones).toEqual(["Etc/Unknown", "UTC"]);
    expect(names()).toContain("Total");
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
    const { wrapper, click, tick } = await render();
    await click("All");
    await tick("Account", "Main · 1111111");
    expect(searches).toEqual(["?days=90", "", "?account=1111111"]);

    answer = () => Promise.resolve(new Response(JSON.stringify({ error: "internal" }), { status: 500 }));
    await click("30 days");
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(wrapper.find("table").exists()).toBe(false);
  });
});

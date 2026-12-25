import type { JournalEntry, Trade, Trades } from "@wickwatch/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../src/api";
import { i18n, setLocale } from "../src/i18n";
import { router } from "../src/router";
import { session } from "../src/session";
import JournalView from "../src/views/JournalView.vue";

const trade = (id: string, extra: Partial<Trade> = {}): Trade => ({
  id,
  positionId: `p${id}`,
  symbol: "GER40",
  side: "buy",
  volume: 1,
  price: 110,
  pnl: 10,
  net: 9,
  currency: "EUR",
  time: `2026-12-0${id}T10:00:00.000Z`,
  account: "1111111",
  accountName: "Main",
  tags: [],
  ...extra,
});
const page = (trades: Trade[], extra: Partial<Trades> = {}): Trades => ({
  range: { to: "2026-12-24T12:00:00.000Z" },
  timeZone: "Europe/Berlin",
  total: {
    trades: 3,
    wins: 2,
    losses: 1,
    winRate: 2 / 3,
    longestWinStreak: 1,
    longestLossStreak: 1,
    money: [{ currency: "EUR", net: 18, maxDrawdown: 1 }],
  },
  trades,
  bots: [],
  instances: [],
  symbols: [{ key: "GER40", name: "GER40" }],
  months: [],
  incomplete: [],
  ...extra,
});
const ENTRY: JournalEntry = { note: "", tags: [], revision: 0 };

let asked: string[];
let answer: () => Trades | Promise<Trades>;
let unmount: (() => void) | undefined;
beforeEach(async () => {
  setLocale("en", false);
  session.value = { user: { username: "sam", role: "admin" }, setupRequired: false } as typeof session.value;
  asked = [];
  answer = () =>
    page([trade("3", { instance: "alpha", ref: "ww-alpha" }), trade("2", { positionId: "same", net: -4 })], {
      next: "cursor",
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL) => {
      if (!input.pathname.endsWith("/trades")) return new Response("[]");
      const params = new URLSearchParams(input.search);
      params.delete("timeZone");
      asked.push(params.toString());
      return new Response(JSON.stringify(await answer()));
    }),
  );
  vi.spyOn(api, "journalTags").mockResolvedValue(["News"]);
  vi.spyOn(api, "journalEntry").mockResolvedValue(ENTRY);
  vi.spyOn(api, "positionChanges").mockResolvedValue([]);
  await router.push("/journal");
});
afterEach(() => {
  unmount?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render() {
  const wrapper = mount(JournalView, { global: { plugins: [i18n, router] }, attachTo: document.body });
  unmount = () => wrapper.unmount();
  await flushPromises();
  const rows = () => wrapper.findAll("tbody tr").map((row) => row.text());
  const button = (text: string) => wrapper.findAll("button").find((b) => b.text() === text);
  return { wrapper, rows, button };
}

describe("JournalView", () => {
  it("lists trades of all accounts with the total of the selection", async () => {
    const { wrapper, rows } = await render();
    expect(asked).toEqual(["days=90"]);
    expect(rows()[0]).toMatch(/Main.*alpha.*GER40.*Buy.*\+9\.00 EUR/);
    expect(rows()[1]).toMatch(/No instance.*−4\.00 EUR/);
    expect(wrapper.get('tbody a[href="/instances/ww-alpha"]').text()).toBe("alpha");
    expect(wrapper.get(".summary").text()).toMatch(/3.*67.*\+18\.00 EUR/);
    expect(wrapper.get('[role="status"]').text()).toBe("2 of 3 trades shown.");
  });

  it("adds the next page, and moves the focus on when the button goes", async () => {
    const { rows, button } = await render();
    answer = () => page([trade("1")]);
    button("Show more")!.element.focus();
    await button("Show more")!.trigger("click");
    await flushPromises();
    expect(asked.at(-1)).toBe("days=90&before=cursor");
    expect(rows()).toHaveLength(3);
    expect(button("Show more")).toBeUndefined();
    expect(document.activeElement?.closest("tr")?.textContent).toContain("12/01/2026");
  });

  it("does not add a page of the filter before", async () => {
    const { rows, button } = await render();
    let late: (page: Trades) => void = () => undefined;
    answer = () => new Promise<Trades>((resolve) => (late = resolve));
    await button("Show more")!.trigger("click");
    await flushPromises();
    answer = () => page([trade("5")]);
    await button("30 days")!.trigger("click");
    await flushPromises();
    late(page([trade("1")]));
    await flushPromises();
    expect(rows()).toHaveLength(1);
    expect(asked.at(-1)).toBe("days=30");
  });

  it("filters by tag and note from the address; with and without a note is all", async () => {
    await router.push("/journal?days=all&tag=News&tag=news&withNote=true&withNote=maybe");
    const { wrapper } = await render();
    expect(asked).toEqual(["tag=News&withNote=true"]);
    expect(wrapper.findAll(".chip").map((c) => c.text())).toEqual(["Tag: News", "Note: With a note"]);
    // In the spelling of the journal, not twice.
    await router.push("/journal?tag=NEWS");
    await flushPromises();
    expect(wrapper.findAll(".chip").map((c) => c.text())).toEqual(["Tag: News"]);
    await wrapper.get(".chip").trigger("click");
    await flushPromises();
    expect(asked.at(-1)).toBe("days=90");
    await router.push("/journal?withNote=true&withNote=false");
    await flushPromises();
    expect(asked.at(-1)).toBe("days=90");
  });

  it("shows a saved note on every partial close of the position", async () => {
    answer = () => page([trade("3", { positionId: "same" }), trade("2", { positionId: "same" }), trade("1")]);
    vi.spyOn(api, "saveJournalEntry").mockResolvedValue({ note: "Too early", tags: ["News"], revision: 1 });
    const { wrapper, rows } = await render();
    await wrapper.get("tbody tr").trigger("click");
    await flushPromises();
    await wrapper.get(".journal textarea").setValue("Too early");
    await wrapper.get(".journal form").trigger("submit");
    await flushPromises();
    expect(rows().map((text) => text.includes("Too early") && text.includes("News"))).toEqual([true, true, false]);
  });

  it("keeps a note being typed when a filter is refused, and the filter with it", async () => {
    const { wrapper, button } = await render();
    await wrapper.get("tbody tr").trigger("click");
    await flushPromises();
    await wrapper.get(".journal textarea").setValue("Unsaved");
    await button("30 days")!.trigger("click");
    await flushPromises();
    const question = wrapper.findAllComponents({ name: "ConfirmDialog" }).find((d) => d.props("open"));
    question!.vm.$emit("cancel");
    await flushPromises();
    expect(wrapper.get<HTMLTextAreaElement>(".journal textarea").element.value).toBe("Unsaved");
    expect(button("90 days")!.attributes("aria-pressed")).toBe("true");
    expect(asked.at(-1)).toBe("days=90");
  });

  it("shows no trades of the selection before after an error", async () => {
    const { wrapper, rows, button } = await render();
    answer = () => Promise.reject(new ApiError(503, "unavailable"));
    await button("30 days")!.trigger("click");
    await flushPromises();
    expect(rows()).toEqual([]);
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
  });

  it("names the trade on its button", async () => {
    const { wrapper } = await render();
    expect(wrapper.get("tbody button").attributes("aria-label")).toMatch(/^Details: GER40, 12\/03\/2026/);
  });

  it("says next to the button that more trades did not load, but not for the filter before", async () => {
    const { wrapper, button } = await render();
    let fail: (error: Error) => void = () => undefined;
    const failing = () => new Promise<Trades>((_, reject) => (fail = reject));
    answer = failing;
    await button("Show more")!.trigger("click");
    await flushPromises();
    fail(new Error("network"));
    await flushPromises();
    expect(wrapper.get(".more [role=alert]").text()).not.toBe("");
    await button("Show more")!.trigger("click");
    await flushPromises();
    answer = () => page([trade("3")], { next: "cursor" });
    await button("30 days")!.trigger("click");
    await flushPromises();
    fail(new Error("network"));
    await flushPromises();
    expect(wrapper.find("[role=alert]").exists()).toBe(false);
  });

  it("leaves the focus where it went while the last page was loading", async () => {
    const { wrapper, rows, button } = await render();
    let late: (page: Trades) => void = () => undefined;
    answer = () => new Promise<Trades>((resolve) => (late = resolve));
    button("Show more")!.element.focus();
    await button("Show more")!.trigger("click");
    await flushPromises();
    await wrapper.get("tbody tr").trigger("click");
    await flushPromises();
    const area = wrapper.get<HTMLTextAreaElement>(".journal textarea").element;
    area.focus();
    late(page([trade("1")]));
    await flushPromises();
    expect(rows()).toHaveLength(3);
    expect(document.activeElement).toBe(area);
  });

  it("shows a note whose form was closed before the answer came", async () => {
    let saved: (entry: JournalEntry) => void = () => undefined;
    vi.spyOn(api, "saveJournalEntry").mockReturnValue(new Promise((resolve) => (saved = resolve)));
    const { wrapper, rows } = await render();
    await wrapper.get("tbody tr").trigger("click");
    await flushPromises();
    await wrapper.get(".journal textarea").setValue("Too early");
    await wrapper.get(".journal form").trigger("submit");
    await wrapper.findAll("tbody button")[1]!.trigger("click");
    wrapper
      .findAllComponents({ name: "ConfirmDialog" })
      .find((d) => d.props("open"))!
      .vm.$emit("confirm");
    await flushPromises();
    saved({ note: "Too early", tags: [], revision: 1 });
    await flushPromises();
    expect(rows().map((text) => text.includes("Too early"))).toEqual([true, false]);
  });

  it("does not take tags that did not load for none", async () => {
    vi.spyOn(api, "journalTags").mockRejectedValue(new Error("network"));
    const { wrapper } = await render();
    const field = wrapper.findAll(".filter").find((f) => f.get("span").text() === "Tag")!;
    await field.get("button").trigger("click");
    expect(field.text()).toContain("Not loaded.");
  });

  it("asks again in UTC for each of two requests in a time zone the server does not know", async () => {
    const zones: string[] = [];
    const refused = () => new Response(JSON.stringify({ error: "invalid_timezone" }), { status: 400 });
    const waiting: (() => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL) => {
        if (!input.pathname.endsWith("/trades")) return new Response("[]");
        const zone = new URLSearchParams(input.search).get("timeZone")!;
        zones.push(zone);
        if (zone === "UTC") return new Response(JSON.stringify(page([trade("3")])));
        await new Promise<void>((resolve) => waiting.push(resolve));
        return refused();
      }),
    );
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      timeZone: "Mars/Base",
    } as Intl.ResolvedDateTimeFormatOptions);
    const { wrapper, rows, button } = await render();
    await button("30 days")!.trigger("click");
    await flushPromises();
    for (const go of waiting) {
      go();
      await flushPromises();
    }
    expect(zones).toEqual(["Mars/Base", "Mars/Base", "UTC", "UTC"]);
    expect(rows()).toHaveLength(1);
    expect(wrapper.find("[role=alert]").exists()).toBe(false);
  });
});

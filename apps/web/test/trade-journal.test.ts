import type { JournalEntry, TradeDeal } from "@wickwatch/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../src/api";
import TradeTables from "../src/components/TradeTables.vue";
import { i18n, setLocale } from "../src/i18n";
import { router } from "../src/router";
import { session } from "../src/session";

const deal = (id: string, positionId: string): TradeDeal => ({
  id,
  positionId,
  symbol: "GER40",
  side: "buy",
  volume: 1,
  price: 100,
  pnl: 10,
  time: `2026-12-0${id}T10:00:00.000Z`,
});
const SAVED: JournalEntry = {
  note: "Late entry",
  tags: ["News"],
  revision: 3,
  updatedAt: "2026-12-02T10:00:00.000Z",
  updatedBy: "sam",
};
const login = (role: "admin" | "viewer") =>
  (session.value = { user: { username: "sam", role }, setupRequired: false } as typeof session.value);

let unmount: (() => void) | undefined;
beforeEach(() => {
  setLocale("en", false);
  // The router asks for the session.
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
  login("admin");
  vi.spyOn(api, "positionChanges").mockResolvedValue([]);
  vi.spyOn(api, "journalTags").mockResolvedValue(["News", "Trend"]);
  vi.spyOn(api, "journalEntry").mockResolvedValue(SAVED);
});
afterEach(() => {
  unmount?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The trades of an account with the details of the newest open. */
async function render() {
  const wrapper = mount(TradeTables, {
    props: { kind: "deals", deals: [deal("1", "p1"), deal("2", "p2")], account: "1111111" },
    global: { plugins: [i18n, router] },
    attachTo: document.body,
  });
  unmount = () => wrapper.unmount();
  await wrapper.findAll("tbody tr")[0]!.trigger("click");
  await flushPromises();
  const journal = () => wrapper.get(".journal");
  const type = async (text: string, key = "Enter") => {
    const input = journal().get("input");
    await input.setValue(text);
    await input.trigger("keydown", { key });
  };
  const submit = async () => {
    await journal().get("form").trigger("submit");
    await flushPromises();
  };
  const tags = () =>
    journal()
      .findAll(".tags li")
      .map((l) => l.text());
  const discard = () => wrapper.findAllComponents({ name: "ConfirmDialog" }).find((d) => d.props("open"));
  return { wrapper, journal, type, submit, tags, discard, note: () => journal().get("textarea") };
}

describe("TradeJournal", () => {
  it("shows note and tags, and saves what changed with the tag still being typed", async () => {
    const save = vi
      .spyOn(api, "saveJournalEntry")
      .mockResolvedValue({ ...SAVED, note: "Better", tags: ["Range", "Trend"], revision: 4 });
    const { journal, type, submit, tags, note } = await render();
    expect(api.journalEntry).toHaveBeenCalledWith("1111111", "p2");
    expect(note().element.value).toBe("Late entry");
    expect(journal().text()).toContain("by sam");
    const button = () => journal().get("button[type=submit]");
    expect(button().attributes("disabled")).toBeDefined();

    await journal().get('[aria-label="Remove tag: News"]').trigger("click");
    expect(document.activeElement).toBe(journal().get("input").element);
    await type("Trend", ",");
    await type("trend");
    expect(tags()).toEqual(["Trend"]);
    await note().setValue("Better");
    await journal().get("input").setValue("Range");
    await submit();
    expect(save).toHaveBeenCalledWith("1111111", "p2", { note: "Better", tags: ["Trend", "Range"], revision: 3 });
    expect(tags()).toEqual(["Range", "Trend"]);
    expect(journal().get("[role=status]").text()).toBe("Saved.");
    expect(button().attributes("disabled")).toBeDefined();
  });

  it("asks before another trade or closing loses what was typed", async () => {
    const { wrapper, note, discard } = await render();
    await note().setValue("Unsaved");
    await wrapper.findAll("tbody tr")[1]!.trigger("click");
    await flushPromises();
    expect(note().element.value).toBe("Unsaved");
    discard()!.vm.$emit("cancel");
    await flushPromises();
    expect(discard()).toBeUndefined();

    await wrapper.get('[aria-label="Next entry"]').trigger("click");
    expect(discard()).toBeDefined();
    discard()!.vm.$emit("confirm");
    await flushPromises();
    expect(api.journalEntry).toHaveBeenLastCalledWith("1111111", "p1");
    expect(note().element.value).toBe("Late entry");
    // Nothing typed there: closes at once.
    await wrapper.get('[aria-label="Close"]').trigger("click");
    await flushPromises();
    expect(wrapper.find(".journal").exists()).toBe(false);
  });

  it("keeps the text when someone else was faster, until the saved one is asked for", async () => {
    vi.spyOn(api, "saveJournalEntry").mockRejectedValue(new ApiError(409, "journal_changed"));
    const { journal, submit, note } = await render();
    await note().setValue("Mine");
    await submit();
    expect(journal().get("[role=alert]").text()).toContain("changed meanwhile");
    expect(note().element.value).toBe("Mine");
    vi.mocked(api.journalEntry).mockResolvedValue({ ...SAVED, note: "Theirs", revision: 4 });
    await journal()
      .findAll("button")
      .find((b) => b.text() === "Load the saved version")!
      .trigger("click");
    await flushPromises();
    expect(note().element.value).toBe("Theirs");
    expect(journal().find("[role=alert]").exists()).toBe(false);
  });

  it("limits the tags and says so", async () => {
    const { journal, type, note } = await render();
    await note().setValue("x");
    for (let i = 0; i < 20; i++) await type(`t${String(i)}`);
    expect(journal().text()).toContain("At most 20 tags");
    expect(journal().get("button[type=submit]").attributes("disabled")).toBeDefined();
  });

  it("is only text for viewers, and not there without any", async () => {
    login("viewer");
    const { wrapper, journal, tags } = await render();
    expect(journal().text()).toContain("Late entry");
    expect(tags()).toEqual(["News"]);
    expect(journal().find("form").exists()).toBe(false);
    expect(api.journalTags).not.toHaveBeenCalled();
    vi.mocked(api.journalEntry).mockResolvedValue({ note: "", tags: [], revision: 0 });
    await wrapper.findAll("tbody tr")[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".journal").exists()).toBe(false);
  });

  it("says when it cannot be loaded, instead of showing an empty form", async () => {
    vi.mocked(api.journalEntry).mockRejectedValue(new ApiError(0, "network"));
    const { journal } = await render();
    expect(journal().get("[role=alert]").text()).toBe("Server not reachable.");
    expect(journal().find("form").exists()).toBe(false);
  });
});

import type { JournalEntry, TradeDeal } from "@wickwatch/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isNavigationFailure, NavigationFailureType } from "vue-router";
import { api, ApiError } from "../src/api";
import TradeTables from "../src/components/TradeTables.vue";
import { mayLeave } from "../src/composables/unsaved";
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

  it("asks for the info button of another trade, not of the one shown", async () => {
    const { wrapper, note, discard } = await render();
    await note().setValue("Unsaved");
    const info = wrapper.findAll('[aria-label="Details"]');
    await info[0]!.trigger("click");
    await wrapper.findAll("tbody tr")[0]!.trigger("click");
    expect(discard()).toBeUndefined();
    await info[1]!.trigger("click");
    expect(discard()).toBeDefined();
    expect(note().element.value).toBe("Unsaved");
  });

  it("asks before leaving the page, and stays or goes", async () => {
    await router.push("/profile");
    const { wrapper, note, discard } = await render();
    await note().setValue("Unsaved");
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(true);
    const leaving = router.push("/statistics");
    await flushPromises();
    // The same click outside the drawer does not replace the question.
    document.body.click();
    discard()!.vm.$emit("cancel");
    await leaving;
    expect(router.currentRoute.value.path).toBe("/profile");
    expect(note().element.value).toBe("Unsaved");

    // Logging out asks itself, before it does anything.
    const out = mayLeave();
    await flushPromises();
    discard()!.vm.$emit("cancel");
    expect(await out).toBe(false);

    const going = router.push("/statistics");
    await flushPromises();
    discard()!.vm.$emit("confirm");
    await going;
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/statistics");
    expect(wrapper.find(".journal").exists()).toBe(false);
    expect(unload()).toBe(false);
    expect(await mayLeave()).toBe(true);
  });

  it("does not take a navigation for a yes to logging out", async () => {
    await router.push("/profile");
    const { note, discard } = await render();
    await note().setValue("Unsaved");
    const out = mayLeave();
    await flushPromises();
    const going = router.push("/statistics");
    expect(await out).toBe(false);
    await flushPromises();
    discard()!.vm.$emit("cancel");
    await going;
    expect(router.currentRoute.value.path).toBe("/profile");
    expect(note().element.value).toBe("Unsaved");
  });

  it("goes on by itself when saving ends while the question is open", async () => {
    await router.push("/profile");
    let saved: (entry: JournalEntry) => void = () => undefined;
    vi.spyOn(api, "saveJournalEntry").mockReturnValue(new Promise((resolve) => (saved = resolve)));
    const { wrapper, note, submit, discard } = await render();
    await note().setValue("Changed");
    await submit();
    const going = router.push("/statistics");
    await flushPromises();
    expect(discard()).toBeDefined();
    saved({ ...SAVED, note: "Changed", revision: 4 });
    await going;
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/statistics");
    expect(discard()).toBeUndefined();
    // Also on a page that stays.
    expect(wrapper.find(".journal").exists()).toBe(false);
  });

  it("keeps the focus on the page when closed by its button after the row has gone", async () => {
    const { wrapper } = await render();
    await wrapper.setProps({ deals: [] });
    const close = wrapper.get<HTMLElement>('[aria-label="Close"]');
    close.element.focus();
    await close.trigger("click");
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get(".table-wrap").element);
  });

  it("keeps the address of the page when staying after Back and Forward, or after going back twice", async () => {
    // The history of a browser: a step changes the address first, and is reported later.
    const entries: { state: unknown; path: string }[] = [];
    let at = -1;
    for (const path of ["/statistics", "/algos", "/profile"]) {
      await router.push(path);
      entries.push({ state: history.state, path });
      at++;
    }
    const travel = (by: number) => {
      at += by;
      const { state, path } = entries[at]!;
      history.replaceState(state, "", path);
      window.dispatchEvent(new PopStateEvent("popstate", { state }));
    };
    vi.spyOn(history, "go").mockImplementation((by = 0) => void setTimeout(() => travel(by)));
    const settle = async () => {
      for (let i = 0; i < 4; i++) {
        await flushPromises();
        await new Promise((resolve) => setTimeout(resolve));
      }
    };
    const { note, discard } = await render();
    await note().setValue("Unsaved");
    for (const steps of [[-1, 1], [-1, -1], [-1]]) {
      for (const by of steps) {
        travel(by);
        await settle();
      }
      discard()!.vm.$emit("cancel");
      await settle();
      expect([location.pathname, router.currentRoute.value.path, at]).toEqual(["/profile", "/profile", 2]);
      expect(note().element.value).toBe("Unsaved");
    }
  });

  it("lets a newer navigation take the place of the one asked about", async () => {
    await router.push("/profile");
    const { note, discard } = await render();
    await note().setValue("Unsaved");
    const first = router.push("/statistics");
    await flushPromises();
    const second = router.push("/algos");
    await flushPromises();
    expect(isNavigationFailure(await first, NavigationFailureType.cancelled)).toBe(true);
    discard()!.vm.$emit("confirm");
    await second;
    expect(router.currentRoute.value.path).toBe("/algos");
  });

  it("stays with its text when the last trade leaves the table, and keeps the focus there", async () => {
    const { wrapper, note, discard } = await render();
    await note().setValue("Unsaved");
    await wrapper.setProps({ deals: [], empty: "No trades" });
    expect(wrapper.text()).toContain("No trades");
    expect(note().element.value).toBe("Unsaved");
    expect(wrapper.emitted("drawer")).toEqual([[true]]);
    note().element.focus();
    await note().trigger("keydown", { key: "Escape" });
    discard()!.vm.$emit("confirm");
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get(".table-wrap").element);
    expect(wrapper.emitted("drawer")).toEqual([[true], [false]]);
  });

  it("leaves keys alone that something else on the page has used", async () => {
    const { wrapper } = await render();
    const menu = document.body.appendChild(document.createElement("button"));
    menu.addEventListener("keydown", (event) => event.preventDefault());
    for (const key of ["ArrowDown", "Escape"])
      menu.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await flushPromises();
    menu.remove();
    expect(api.journalEntry).toHaveBeenCalledTimes(1);
    expect(wrapper.find(".journal").exists()).toBe(true);
  });

  it("does not take a removed tag for a click outside the drawer", async () => {
    const { wrapper, discard } = await render();
    const button = wrapper.get<HTMLElement>('[aria-label="Remove tag: News"]').element;
    // As in a browser, where the page is updated before the click reaches the document.
    button.addEventListener("click", () => button.closest("li")!.remove());
    const event = new MouseEvent("click", { bubbles: true, composed: true });
    // A browser keeps the path of the click; happy-dom makes it anew when asked.
    const path: EventTarget[] = [];
    for (let el: Element | null = button; el; el = el.parentElement) path.push(el);
    event.composedPath = () => path;
    button.dispatchEvent(event);
    await flushPromises();
    expect(discard()).toBeUndefined();
    expect(wrapper.find(".journal").exists()).toBe(true);
  });

  it("gives the focus back to the info button when closed from the form", async () => {
    const { wrapper, note } = await render();
    await wrapper.get('[aria-label="Close"]').trigger("click");
    const info = wrapper.get<HTMLElement>('[aria-label="Details"]');
    info.element.focus();
    await info.trigger("click");
    await flushPromises();
    note().element.focus();
    await note().trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find(".journal").exists()).toBe(false);
    expect(document.activeElement).toBe(info.element);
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
    expect(document.activeElement).toBe(note().element);
    expect(journal().get("[role=status]").text()).toBe("Saved version loaded.");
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

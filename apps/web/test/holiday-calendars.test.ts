import type { HolidayCalendar } from "@wickwatch/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HolidayCalendarForm from "../src/components/HolidayCalendarForm.vue";
import ScheduleForm from "../src/components/ScheduleForm.vue";
import { i18n, setLocale } from "../src/i18n";
import { router } from "../src/router";
import { session } from "../src/session";
import HolidayCalendarsView from "../src/views/HolidayCalendarsView.vue";

const calendar: HolidayCalendar = {
  id: 3,
  name: "NYSE / Nasdaq",
  builtIn: true,
  days: [
    { day: "2026-12-24", name: { en: "Christmas Eve", de: "Heiligabend" }, early: true },
    { day: "2026-12-25", name: { en: "Christmas Day", de: "1. Weihnachtstag" } },
  ],
  schedules: ["Weekend"],
};
let sent: { method: string; path: string; body: unknown }[];
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-20T12:00:00Z"), toFake: ["Date"] });
  setLocale("en", false);
  session.value = {
    setupRequired: false,
    masterKeyConfigured: true,
    user: { username: "a", role: "admin", totpEnabled: false, apiTokens: 0 },
  };
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: URL, init?: RequestInit) => {
      const path = input.pathname.replace(/^.*\/api\/v1\//, "");
      if (init?.method && init.method !== "GET") {
        sent.push({ method: init.method, path, body: JSON.parse(String(init.body)) });
        return Promise.resolve(Response.json(path === "schedules/preview" ? [] : calendar));
      }
      return Promise.resolve(Response.json(path === "holiday-calendars" ? [calendar] : []));
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("holiday calendars page", () => {
  it("shows a calendar with its next days, and offers no delete for an included one", async () => {
    const wrapper = mount(HolidayCalendarsView, { global: { plugins: [i18n, router] }, attachTo: document.body });
    await flushPromises();
    const card = wrapper.find(".calendar");
    expect(card.text()).toContain("Included");
    expect(card.text()).toContain("Used by: Weekend");
    expect(card.text()).toMatch(/Next: Thu .*2026 Christmas Eve \(closes early\) · Fri .*2026 Christmas Day/);
    expect(wrapper.find(`button[aria-label="Delete: NYSE / Nasdaq"]`).exists()).toBe(false);
    wrapper.unmount();
  });

  it("loads the list after a save when it could not be loaded before", async () => {
    const answer = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation(() => Promise.reject(new TypeError("offline")));
    const wrapper = mount(HolidayCalendarsView, { global: { plugins: [i18n, router] }, attachTo: document.body });
    await flushPromises();
    expect(wrapper.findAll(".calendar")).toHaveLength(0);
    if (answer) vi.mocked(fetch).mockImplementation(answer);
    await wrapper.find(".head__action").trigger("click");
    await flushPromises();
    const own = { ...calendar, id: 9, name: "Own", builtIn: false };
    wrapper.findComponent(HolidayCalendarForm).vm.$emit("saved", own);
    await flushPromises();
    // The list is the server's, which has the included one.
    expect(wrapper.find(".calendar").text()).toContain("NYSE / Nasdaq");
    expect(wrapper.text()).toContain("Calendar Own created.");
    wrapper.unmount();
  });

  it("adds the days of an .ics file to those there and keeps untouched names in both languages", async () => {
    const wrapper = mount(HolidayCalendarsView, { global: { plugins: [i18n, router] }, attachTo: document.body });
    await flushPromises();
    await wrapper.find(`button[aria-label="Edit: NYSE / Nasdaq"]`).trigger("click");
    await flushPromises();
    const form = wrapper.find("dialog[open] form");
    const event = (day: string, name: string) =>
      `BEGIN:VEVENT\nDTSTART;VALUE=DATE:${day}\nSUMMARY:${name}\nEND:VEVENT\n`;
    const input = form.find("input[type=file]");
    const file = new File([event("20270101", "New Year"), event("20261225", "Other")], "days.ics");
    Object.defineProperty(input.element, "files", { value: [file] });
    await input.trigger("change");
    await vi.waitFor(() => {
      expect(form.text()).toContain("1 day added.");
    });
    await form.trigger("submit");
    await flushPromises();
    expect(sent).toEqual([
      {
        method: "PUT",
        path: "holiday-calendars/3",
        body: {
          name: "NYSE / Nasdaq",
          days: [...calendar.days, { day: "2027-01-01", name: { en: "New Year", de: "New Year" } }],
        },
      },
    ]);
    wrapper.unmount();
  });
});

describe("holiday calendar form", () => {
  const open = () =>
    mount(HolidayCalendarForm, {
      props: { calendar, close: () => undefined },
      global: { plugins: [i18n, router] },
      attachTo: document.body,
    });

  it("marks the row that lacks something and focuses it, without sending", async () => {
    const wrapper = open();
    await wrapper.find(".add").trigger("click");
    await wrapper.trigger("submit");
    await flushPromises();
    const rows = wrapper.findAll(".row");
    expect(rows.map((r) => r.text().includes("Enter a date and a name."))).toEqual([false, false, true]);
    expect(document.activeElement).toBe(rows[2]?.find("input").element);
    expect(sent).toEqual([]);
    wrapper.unmount();
  });

  it("survives a year with a digit too many", async () => {
    const wrapper = open();
    const input = wrapper.find<HTMLInputElement>(".row input");
    // The browser takes it, the test DOM would drop it.
    Object.defineProperty(input.element, "value", { value: "20261-12-24", configurable: true });
    await input.trigger("input");
    expect(wrapper.findAll(".row")).toHaveLength(2);
    expect(wrapper.find(".row").attributes("aria-label")).toBe("Day 1");
    wrapper.unmount();
  });

  it("says which day was removed and focuses the next one", async () => {
    const wrapper = open();
    await wrapper.find(".row .btn--danger").trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".row")).toHaveLength(1);
    expect(wrapper.text()).toMatch(/24.*2026 removed\.|12\/24\/2026 removed\./);
    expect(document.activeElement).toBe(wrapper.find(".row .btn--danger").element);
    await wrapper.find(".row .btn--danger").trigger("click");
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.find(".add").element);
    wrapper.unmount();
  });

  it("does not take a file without events for one with nothing new", async () => {
    const wrapper = open();
    const input = wrapper.find("input[type=file]");
    Object.defineProperty(input.element, "files", { value: [new File(["<html>Log in</html>"], "days.ics")] });
    await input.trigger("change");
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain("No events found");
    });
    expect(wrapper.text()).not.toContain("No new days");
    wrapper.unmount();
  });
});

describe("holiday calendars in a schedule", () => {
  it("are ticked by name, early closes included unless unticked", async () => {
    const wrapper = mount(ScheduleForm, {
      props: { close: () => undefined },
      global: { plugins: [i18n, router] },
    });
    await flushPromises();
    await wrapper.find("input").setValue("Holidays");
    await wrapper.find(".calendar input").setValue(true);
    expect(wrapper.find(".calendar").text()).toContain("Christmas Day");
    await wrapper.trigger("submit");
    await flushPromises();
    await wrapper.findAll(".calendar input")[1]?.trigger("change");
    await wrapper.trigger("submit");
    await flushPromises();
    const saved = sent.filter((s) => s.path === "schedules").map((s) => s.body);
    expect(saved).toMatchObject([
      { rules: { calendars: [{ id: 3, earlyCloses: true }] } },
      { rules: { calendars: [{ id: 3, earlyCloses: false }] } },
    ]);
  });
});

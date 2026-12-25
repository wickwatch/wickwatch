import type { HolidayCalendar } from "@wickwatch/core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import { describe, expect, it } from "vitest";
import { mergeDays, nextHolidays, orderedDays, parseIcs, pauseWindows, type HolidayDay } from "../src";

const day = (d: string, name = d, early = false): HolidayDay => ({
  day: d,
  name: { en: name, de: name },
  ...(early ? { early: true } : {}),
});

describe("orderedDays", () => {
  it("sorts the days and refuses impossible and repeated ones", () => {
    expect(orderedDays([day("2027-01-01"), day("2026-12-25")])?.map((d) => d.day)).toEqual([
      "2026-12-25",
      "2027-01-01",
    ]);
    expect(orderedDays([day("2026-02-30")])).toBeUndefined();
    expect(orderedDays([day("2026-13-01")])).toBeUndefined();
    expect(orderedDays([day("2026-12-25"), day("2026-12-25", "again")])).toBeUndefined();
  });
});

describe("mergeDays", () => {
  const before = [day("2026-01-01"), day("2026-05-01"), day("2026-12-24"), day("2026-12-25")];

  it("keeps what the user changed, added or removed, and takes over everything else", () => {
    const current = [
      day("2026-01-01"),
      // 1 May removed, Christmas Eve changed, a day added.
      day("2026-12-24", "Early for gold", true),
      day("2026-12-25"),
      day("2026-12-28", "Mine"),
    ];
    const next = [day("2026-01-01", "New Year"), day("2026-05-01"), day("2026-12-24"), day("2027-01-01")];
    expect(mergeDays(current, before, next)).toEqual([
      day("2026-01-01", "New Year"),
      day("2026-12-24", "Early for gold", true),
      day("2026-12-28", "Mine"),
      day("2027-01-01"),
    ]);
  });
});

describe("parseIcs", () => {
  it("reads whole days, ranges, folded and escaped titles, and early closes", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20261225",
      "DTEND;VALUE=DATE:20261227",
      "SUMMARY:Christmas\\, both",
      "  days",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:Early close at 13:00",
      "DTSTART;TZID=America/New_York:20261224T130000",
      "DTEND;TZID=America/New_York:20261224T160000",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:No date",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:A whole year",
      "DTSTART;VALUE=DATE:20260101",
      "DTEND;VALUE=DATE:20270101",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseIcs(ics)).toEqual([
      day("2026-12-24", "Early close at 13:00", true),
      day("2026-12-25", "Christmas, both days"),
      day("2026-12-26", "Christmas, both days"),
    ]);
    expect(parseIcs("not a calendar")).toEqual([]);
  });

  const event = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\n");
  it.each([
    ["Early May bank holiday", false],
    ["Yearly closing", false],
    ["Early May closing", false],
    ["Early closure – Christmas Eve", true],
    ["Early-close", true],
    ["Early closes", true],
    ["Early NYSE close", true],
    ["Market closes early", true],
    ["Early market close", true],
    ["Christmas Holiday half day", true],
    ["Verkürzter Handel", true],
    ["Börse schließt früher", true],
  ])("takes %j as an early close: %s", (title, early) => {
    expect(parseIcs(event("DTSTART:20270503", `SUMMARY:${title}`))).toEqual([day("2027-05-03", title, early)]);
  });

  it("keeps the event's title when its reminder has one", () => {
    const alarm = ["BEGIN:VALARM", "SUMMARY:Alarm notification", "END:VALARM"];
    expect(parseIcs(event("DTSTART:20261224", "SUMMARY:Early close", ...alarm))).toEqual([
      day("2026-12-24", "Early close", true),
    ]);
  });

  it("reads a time whose zone has a colon in its name", () => {
    const start = 'DTSTART;TZID="(UTC-05:00) Eastern Time (US & Canada)":20261224T130000';
    expect(parseIcs(event(start, "SUMMARY:A"))).toEqual([day("2026-12-24", "A")]);
  });

  it("takes all days of an event with times; an end at midnight is after the last one", () => {
    const days = (end: string) =>
      parseIcs(event("DTSTART:20270208T000000", `DTEND:${end}`, "SUMMARY:A")).map((d) => d.day);
    expect(days("20270210T000000")).toEqual(["2027-02-08", "2027-02-09"]);
    expect(days("20270210T120000")).toEqual(["2027-02-08", "2027-02-09", "2027-02-10"]);
  });

  it("keeps a holiday when an early close runs on into its day", () => {
    const early = event("DTSTART:20261224T130000", "DTEND:20261225T093000", "SUMMARY:Early close");
    const closed = event("DTSTART;VALUE=DATE:20261225", "SUMMARY:Christmas Day");
    const expected = [day("2026-12-24", "Early close", true), day("2026-12-25", "Christmas Day")];
    expect(parseIcs(`${early}\n${closed}`)).toEqual(expected);
    expect(parseIcs(`${closed}\n${early}`)).toEqual(expected);
  });

  it("takes an early close only on the day it starts, also when it lasts until the next session", () => {
    const ics = event("DTSTART:20261127T130000", "DTEND:20261130T093000", "SUMMARY:Early close");
    expect(parseIcs(ics)).toEqual([day("2026-11-27", "Early close", true)]);
  });

  it("keeps an early close when another event is on the same day", () => {
    const early = event("DTSTART:20261224T130000", "DTEND:20261224T160000", "SUMMARY:Early close");
    const eve = event("DTSTART;VALUE=DATE:20261224", "SUMMARY:Christmas Eve");
    const expected = [day("2026-12-24", "Early close", true)];
    expect(parseIcs(`${early}\n${eve}`)).toEqual(expected);
    expect(parseIcs(`${eve}\n${early}`)).toEqual(expected);
  });

  it("puts times in UTC on the day it is in the file's time zone, else in the given one", () => {
    const ics = event("DTSTART:20270325T230000Z", "DTEND:20270326T230000Z", "SUMMARY:Good Friday");
    expect(parseIcs(ics, "Europe/Berlin")).toEqual([day("2027-03-26", "Good Friday")]);
    expect(parseIcs(`X-WR-TIMEZONE:Europe/Berlin\n${ics}`)).toEqual([day("2027-03-26", "Good Friday")]);
  });
});

describe("nextHolidays", () => {
  it("starts with today", () => {
    const days = [day("2026-12-24"), day("2026-12-25"), day("2027-01-01")];
    expect(nextHolidays(days, "2026-12-25", 1)).toEqual([day("2026-12-25")]);
  });
});

describe("pauseWindows with holiday calendars", () => {
  const calendars = new Map([[3, [day("2026-12-24", "Christmas Eve", true), day("2026-12-25", "Christmas")]]]);
  const windows = (earlyCloses: boolean, from: string, id = 3) =>
    pauseWindows(
      [
        {
          timezone: "Europe/Berlin",
          weekend: { from: { day: 5, time: "23:00" }, to: { day: 0, time: "23:00" } },
          holidays: [],
          calendars: [{ id, earlyCloses }],
        },
      ],
      [],
      new Date(from),
      new Date("2026-12-28T00:00:00Z"),
      calendars,
    );

  it("pauses whole local days, early closes only on request, and runs on into the weekend", () => {
    expect(windows(false, "2026-12-21T00:00:00Z")).toEqual([
      {
        start: "2026-12-24T23:00:00.000Z",
        end: "2026-12-27T22:00:00.000Z",
        reasons: ["holiday", "weekend"],
        labels: [],
        holidays: [{ en: "Christmas", de: "Christmas" }],
      },
    ]);
    expect(windows(true, "2026-12-21T00:00:00Z")[0]?.start).toBe("2026-12-23T23:00:00.000Z");
  });

  it("keeps the start of a pause a holiday began, so a bot started by hand meanwhile is not stopped again", () => {
    expect(windows(true, "2026-12-27T12:00:00Z")[0]?.start).toBe("2026-12-23T23:00:00.000Z");
  });

  it("goes without a calendar that is gone", () => {
    expect(windows(true, "2026-12-21T00:00:00Z", 9)[0]?.reasons).toEqual(["weekend"]);
  });
});

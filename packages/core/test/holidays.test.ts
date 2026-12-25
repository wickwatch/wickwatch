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

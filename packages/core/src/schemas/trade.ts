import Type from "typebox";
import { JournalEntry } from "./journal";
import { TradeDeal } from "./instance";
import { CurrencyStats, Statistics } from "./statistics";

/** A closed deal of any account, with what it belongs to and what people noted on its position. */
export const Trade = Type.Object({
  ...Type.Omit(TradeDeal, ["riskPct"]).properties,
  /** The result with commission and swap, in `currency`. */
  net: Type.Number(),
  currency: Type.String(),
  /** The account's number. */
  account: Type.String(),
  accountName: Type.String(),
  /** Missing for a trade of no instance. */
  instance: Type.Optional(Type.String()),
  /** Runtime ref and period of that instance, if it still exists. */
  ref: Type.Optional(Type.String()),
  period: Type.Optional(Type.String()),
  /** The algo the instance ran when the trade opened, if known. */
  algo: Type.Optional(Type.String()),
  tags: JournalEntry.properties.tags,
  /** Missing without one. */
  note: Type.Optional(Type.String()),
});
export type Trade = Type.Static<typeof Trade>;

/** One page of the closed trades, newest first. */
export const Trades = Type.Object({
  ...Type.Pick(Statistics, ["range", "timeZone", "total"]).properties,
  trades: Type.Array(Trade),
  /** For the next page, as `before`; missing on the last one. */
  next: Type.Optional(Type.String()),
  ...Type.Pick(Statistics, ["bots", "instances", "symbols", "months", "tags", "incomplete"]).properties,
});
export type Trades = Type.Static<typeof Trades>;

/** The trades of a calendar month by the day they closed on. */
export const JournalCalendar = Type.Object({
  /** "2026-12" */
  month: Type.String(),
  timeZone: Type.String(),
  /** In their order; only those with trades or costs. */
  days: Type.Array(
    Type.Object({
      /** "2026-12-03" */
      day: Type.String(),
      trades: Type.Integer({ minimum: 0 }),
      /** How many of the trades have a note. */
      notes: Type.Integer({ minimum: 0 }),
      /** One entry per account currency, the one with the most trades first. */
      money: Type.Array(Type.Pick(CurrencyStats, ["currency", "net"])),
    }),
  ),
  ...Type.Pick(Statistics, ["incomplete"]).properties,
});
export type JournalCalendar = Type.Static<typeof JournalCalendar>;

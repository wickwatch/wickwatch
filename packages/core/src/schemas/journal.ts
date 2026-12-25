import Type from "typebox";
import { JOURNAL } from "../rules";
import { IsoTime } from "./common";

/** What people noted on a trade. It belongs to the position: open, closed, and for all its partial closes. */
export const JournalEntry = Type.Object({
  /** Plain text; empty without one. */
  note: Type.String({ maxLength: JOURNAL.note }),
  /** By name. */
  tags: Type.Array(Type.String()),
  /** Counts the changes, 0 before the first; a change names the one it is based on. */
  revision: Type.Integer({ minimum: 0 }),
  updatedAt: Type.Optional(IsoTime),
  /** Missing when that user was deleted. */
  updatedBy: Type.Optional(Type.String()),
});
export type JournalEntry = Type.Static<typeof JournalEntry>;

export const JournalInput = Type.Object({
  ...Type.Pick(JournalEntry, ["note", "revision"]).properties,
  /** "News" and "news" are the same tag; the spelling already in use stays. */
  tags: Type.Array(Type.String({ minLength: 1, maxLength: JOURNAL.tag }), { maxItems: JOURNAL.tags }),
});
export type JournalInput = Type.Static<typeof JournalInput>;

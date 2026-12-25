import type { JournalEntry } from "@wickwatch/core";
import { onScopeDispose } from "vue";

type Listener = (account: string, positionId: string, entry: JournalEntry) => void;
const listeners = new Set<Listener>();

/** Called for every saved note, also when its form is closed before the answer comes: its events would be lost then. */
export function onJournalSaved(listener: Listener) {
  listeners.add(listener);
  onScopeDispose(() => listeners.delete(listener));
}
export const journalSaved: Listener = (...saved) => {
  for (const listener of listeners) listener(...saved);
};

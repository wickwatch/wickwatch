/** Asks whether typed input may be lost; resolves to whether to go on. */
type Ask = () => Promise<boolean>;

const asks = new Set<Ask>();

/** While there is unsaved input: `ask` is called before the page is left. Returns how to end that. */
export function holdUnsaved(ask: Ask): () => void {
  asks.add(ask);
  return () => asks.delete(ask);
}

/** Before an action that leaves the page by itself, such as logging out: false when the user would rather stay. */
export async function mayLeave(): Promise<boolean> {
  for (const ask of [...asks]) if (!(await ask())) return false;
  return true;
}

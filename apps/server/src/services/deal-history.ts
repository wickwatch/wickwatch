import { isAdapterError, type BrokerAdapter, type Deal } from "@wickwatch/core";
import type { FastifyBaseLogger } from "fastify";
import type { AccountEntry } from "../accounts";
import type { DealStore } from "./deal-store";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The detail ranges go back this far; older deals come from here. */
export const RECENT_DAYS = 90;
/** Asked in pieces the size of the longest range, which every broker adapter answers. */
const CHUNK_MS = 90 * DAY_MS;
/** That many empty pieces in a row (over two years) count as the start of the account's history: accounts do rest. */
const EMPTY_CHUNKS = 9;
/** The whole history is read again after this long: an answer may have missed deals, or the initial stops. */
const REPEAT_MS = 30 * DAY_MS;
const MAX_YEARS = 10;
/** After a failure: when a page asks again, and when wickwatch does by itself. */
const RETRY_MS = 5 * 60 * 1000;
const CATCH_UP_RETRY_MS = 60 * 60 * 1000;
/** The regular queries keep the stored deals up to date; only after a longer downtime they leave a gap. */
const GAP_MS = DAY_MS;

export interface DealHistory {
  /** Start of the recent part: the current UTC day minus RECENT_DAYS. Older deals come from here. */
  cutoff(): Date;
  /** The account's deals before the cutoff if stored; starts loading them otherwise. */
  peek(entry: AccountEntry): Promise<Deal[] | undefined>;
  /** The account's deals before `before`, a cutoff(); waits for them. Rejects at once shortly after a failure. */
  load(entry: AccountEntry, before: Date): Promise<Deal[]>;
  /** Loads what the stored deals miss, if anything. Never fails: errors are logged, a later call tries again. */
  catchUp(entry: AccountEntry): Promise<void>;
}

/**
 * Loads the deals the store does not have: per account the older history, walking back until a long stretch without
 * deals (brokers do not say when an account started trading), and what was missed while wickwatch was down. Each piece
 * is stored at once, so a first load that fails goes on from there. The walk is repeated now and then (REPEAT_MS).
 */
export function createDealHistory(broker: BrokerAdapter, store: DealStore, log: FastifyBaseLogger): DealHistory {
  const running = new Map<number, Promise<void>>();
  /** How far a repeated walk got, by account id. */
  const repeated = new Map<number, number>();
  const failed = new Map<number, number>();
  const now = () => store.now().getTime();
  const repeat = (walkedAt: Date) => now() - walkedAt.getTime() > REPEAT_MS;
  const cutoff = () => Math.floor(now() / DAY_MS) * DAY_MS - RECENT_DAYS * DAY_MS;

  async function fill(entry: AccountEntry): Promise<void> {
    const c = await entry.credentials();
    const ask = async (from: number, to: number) => {
      const asked = store.now();
      const range = [new Date(from), new Date(to)] as const;
      const deals = await broker.deals(c, entry.number, range[0].toISOString(), range[1].toISOString());
      await store.record(entry.id, ...range, deals, asked);
      // The broker includes both ends; a deal on the end belongs to the piece after it.
      return deals.filter((d) => Date.parse(d.time) < to).length;
    };
    const end = now();
    const covered = await store.coverage(entry.id);
    if (covered && end - covered.to.getTime() > GAP_MS) {
      for (let from = covered.to.getTime(); from < end; from += CHUNK_MS)
        await ask(from, Math.min(from + CHUNK_MS, end));
    }
    if (covered?.walkedAt && !repeat(covered.walkedAt)) return;
    // The first walk goes on below what is stored; a repeated one reads everything again, after a failure from there.
    const start = covered && !covered.walkedAt ? covered.from.getTime() : (repeated.get(entry.id) ?? end);
    const limit = end - MAX_YEARS * 365 * DAY_MS;
    let empty = 0;
    for (let to = start; to > limit && empty < EMPTY_CHUNKS; to -= CHUNK_MS) {
      empty = (await ask(to - CHUNK_MS, to)) ? 0 : empty + 1;
      if (covered?.walkedAt) repeated.set(entry.id, to - CHUNK_MS);
    }
    await store.markWalked(entry.id);
    repeated.delete(entry.id);
  }

  /** One load per account at a time. */
  function start(entry: AccountEntry): Promise<void> {
    const current = running.get(entry.id);
    if (current) return current;
    const run = fill(entry)
      .then(
        () => {
          failed.delete(entry.id);
        },
        (error: unknown) => {
          // Held back on purpose by a pause: nothing to report, and nothing to wait for once it ends.
          if (!isAdapterError(error, "paused")) {
            log.warn({ err: error, account: entry.number }, "Deal history unavailable");
            failed.set(entry.id, now());
          }
          throw error;
        },
      )
      .finally(() => {
        running.delete(entry.id);
      });
    running.set(entry.id, run);
    return run;
  }

  const waits = (entry: AccountEntry, ms: number) => {
    const at = failed.get(entry.id);
    return at !== undefined && now() - at < ms;
  };
  /** The deals before `before` if all of them are stored. */
  const stored = async (entry: AccountEntry, before: Date): Promise<Deal[] | undefined> => {
    try {
      const covered = await store.coverage(entry.id);
      return covered?.walkedAt && covered.to >= before ? await store.read(entry.id, { before }) : undefined;
    } catch (error) {
      log.warn({ err: error, account: entry.number }, "Reading the stored deals failed");
      throw error;
    }
  };

  return {
    cutoff: () => new Date(cutoff()),
    async peek(entry) {
      const deals = await stored(entry, new Date(cutoff()));
      if (deals) return deals;
      // Its error is logged; the caller does without the older deals.
      if (!waits(entry, RETRY_MS)) start(entry).catch(() => undefined);
      return undefined;
    },
    async load(entry, before) {
      const deals = await stored(entry, before);
      if (deals) return deals;
      if (waits(entry, RETRY_MS)) throw new Error("Deal history unavailable, not asked again yet");
      await start(entry);
      return (await stored(entry, before)) ?? [];
    },
    async catchUp(entry) {
      try {
        const covered = await store.coverage(entry.id);
        if (covered?.walkedAt && !repeat(covered.walkedAt) && now() - covered.to.getTime() <= GAP_MS) return;
      } catch (error) {
        log.warn({ err: error, account: entry.number }, "Reading the stored deals failed");
        return;
      }
      if (!waits(entry, CATCH_UP_RETRY_MS)) await start(entry).catch(() => undefined);
    },
  };
}

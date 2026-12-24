import { groupBy, type BrokerAdapter, type Credentials, type Deal } from "@wickwatch/core";
import type { FastifyBaseLogger } from "fastify";
import type { Insertable, Selectable } from "kysely";
import { findAccountId, type AccountDirectory } from "../accounts";
import type { Db } from "../db";
import type { DealsTable } from "../db/schema";

/** A deal may show up at the broker a little late: the last minutes before an answer do not count as covered yet. */
const SETTLE_MS = 5 * 60_000;
/** Rows per statement; SQLite limits the values of one. */
const BATCH = 500;

export interface DealCoverage {
  /** Every deal between these times is stored. */
  from: Date;
  to: Date;
  /** When the older history was last read to its start; missing before. */
  walkedAt?: Date;
}

export interface DealStoreOptions {
  db: Db;
  accounts: AccountDirectory;
  log: FastifyBaseLogger;
  now?: () => Date;
}

/**
 * Keeps the closed deals of all accounts, from every deals answer the broker gives anyway (withDealStore), so
 * evaluations need no broker, also not for a paused account. Per account it notes the time covered without a gap;
 * createDealHistory loads what is missing. Deals are never deleted here: an answer that misses some removes none.
 */
export class DealStore {
  readonly now: () => Date;

  constructor(private readonly options: DealStoreOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** Stores an answer for `from` to `to`, asked at `asked`. Never fails: errors are logged, the range stays uncovered. */
  async observe(account: string, from: Date, to: Date, deals: Deal[], asked: Date): Promise<void> {
    try {
      const accountId = await findAccountId(this.options.accounts, account);
      // An account wickwatch does not store, e.g. one just being added.
      if (accountId !== undefined) await this.record(accountId, from, to, deals, asked);
    } catch (error) {
      this.options.log.warn({ err: error, account }, "Storing deals failed");
    }
  }

  /** Stores an answer and extends the covered time by its range, unless a gap lies between. */
  async record(accountId: number, from: Date, to: Date, deals: Deal[], asked: Date): Promise<void> {
    const answer = toRows(accountId, deals);
    await this.options.db.transaction().execute(async (trx) => {
      const first = answer[0]?.time;
      const last = answer.at(-1)?.time;
      if (first !== undefined && last !== undefined) {
        const stored = await trx
          .selectFrom("deals")
          .selectAll()
          .where("account_id", "=", accountId)
          .where("time", ">=", first)
          .where("time", "<=", last)
          .execute();
        const known = new Map(stored.map((row) => [keyOf(row), row]));
        const rows = numberFills(answer, stored);
        // Most answers repeat what is stored: only what is new or says more is written.
        const changed = rows.flatMap((row) => {
          const old = known.get(keyOf(row));
          const merged = old ? merge(old, row) : row;
          return old && COLUMNS.every((column) => old[column] === merged[column]) ? [] : [merged];
        });
        for (let i = 0; i < changed.length; i += BATCH) {
          await trx
            .replaceInto("deals")
            .values(changed.slice(i, i + BATCH))
            .execute();
        }
      }

      const start = from.toISOString();
      const end = new Date(Math.min(to.getTime(), asked.getTime() - SETTLE_MS)).toISOString();
      if (end <= start) return;
      const covered = await trx
        .selectFrom("deal_coverage")
        .select(["covered_from", "covered_to"])
        .where("account_id", "=", accountId)
        .executeTakeFirst();
      if (!covered) {
        await trx
          .insertInto("deal_coverage")
          .values({ account_id: accountId, covered_from: start, covered_to: end, walked_at: null })
          .execute();
      } else if (start <= covered.covered_to && end >= covered.covered_from) {
        const covered_from = start < covered.covered_from ? start : covered.covered_from;
        const covered_to = end > covered.covered_to ? end : covered.covered_to;
        if (covered_from === covered.covered_from && covered_to === covered.covered_to) return;
        await trx
          .updateTable("deal_coverage")
          .set({ covered_from, covered_to })
          .where("account_id", "=", accountId)
          .execute();
      }
    });
  }

  /** Undefined before the first answer. */
  async coverage(accountId: number): Promise<DealCoverage | undefined> {
    const row = await this.options.db
      .selectFrom("deal_coverage")
      .selectAll()
      .where("account_id", "=", accountId)
      .executeTakeFirst();
    if (!row) return undefined;
    return {
      from: new Date(row.covered_from),
      to: new Date(row.covered_to),
      ...(row.walked_at !== null ? { walkedAt: new Date(row.walked_at) } : {}),
    };
  }

  /** The older history was read to its start. */
  async markWalked(accountId: number): Promise<void> {
    await this.options.db
      .updateTable("deal_coverage")
      .set({ walked_at: this.now().toISOString() })
      .where("account_id", "=", accountId)
      .execute();
  }

  /** The stored deals of an account from `from` on and before `before`, oldest first. */
  async read(accountId: number, { from, before }: { from?: Date; before?: Date } = {}): Promise<Deal[]> {
    let query = this.options.db.selectFrom("deals").selectAll().where("account_id", "=", accountId);
    if (from) query = query.where("time", ">=", from.toISOString());
    if (before) query = query.where("time", "<", before.toISOString());
    const rows = await query.orderBy("time").orderBy("deal_id").orderBy("fill").execute();
    return rows.map(toDeal);
  }
}

/** The broker with every deals answer passed to `store`. Below any cache, so only what the broker really said counts. */
export function withDealStore(broker: BrokerAdapter, store: DealStore): BrokerAdapter {
  return new Proxy(broker, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      if (key !== "deals") return (value as (...args: unknown[]) => unknown).bind(target);
      return async (c: Credentials, account: string, from: string, to: string): Promise<Deal[]> => {
        const asked = store.now();
        const deals = await target.deals(c, account, from, to);
        await store.observe(account, new Date(from), new Date(to), deals, asked);
        return deals;
      };
    },
  });
}

type Row = Selectable<DealsTable>;

/** What a later answer may add or correct. */
const COLUMNS = [
  "position_id",
  "symbol",
  "side",
  "volume",
  "price",
  "pnl",
  "commission",
  "swap",
  "label",
  "entry_price",
  "initial_stop_loss",
  "opened_at",
] as const satisfies readonly (keyof Row)[];

const keyOf = (row: Pick<Row, "time" | "deal_id" | "fill">) => JSON.stringify([row.time, row.deal_id, row.fill]);

/** Oldest first; `fill` is set by numberFills. */
function toRows(accountId: number, deals: Deal[]): Row[] {
  return deals
    .map((deal) => ({
      account_id: accountId,
      deal_id: deal.id,
      time: new Date(deal.time).toISOString(),
      fill: 0,
      position_id: deal.positionId,
      symbol: deal.symbol,
      side: deal.side,
      volume: deal.volume,
      price: deal.price,
      pnl: deal.pnl,
      commission: deal.commission ?? null,
      swap: deal.swap ?? null,
      label: deal.label ?? null,
      entry_price: deal.entryPrice ?? null,
      initial_stop_loss: deal.initialStopLoss ?? null,
      opened_at: deal.openedAt ?? null,
    }))
    .sort((a, b) => a.time.localeCompare(b.time));
}

const sameDeal = (row: Row) => JSON.stringify([row.time, row.deal_id]);

/**
 * An adapter may name several fills of one order by the same id and time: each gets the number of the stored fill with
 * its volume and price, whatever the order or completeness of the answer. Of the others, a complete answer (at least as
 * many as stored) corrects what is left of the stored ones, any other adds a fill.
 */
function numberFills(answer: Row[], stored: Row[]): Row[] {
  const known = groupBy(stored, sameDeal);
  return [...groupBy(answer, sameDeal)].flatMap(([key, rows]) => {
    const left = [...(known.get(key) ?? [])];
    const complete = rows.length >= left.length;
    let next = Math.max(-1, ...left.map((row) => row.fill)) + 1;
    const matched = rows.map((row) => {
      const at = left.findIndex((old) => old.volume === row.volume && old.price === row.price);
      const [match] = at < 0 ? [] : left.splice(at, 1);
      return { row, fill: match?.fill };
    });
    return matched.map(({ row, fill }) => ({
      ...row,
      fill: fill ?? (complete ? left.shift()?.fill : undefined) ?? next++,
    }));
  });
}

/**
 * The newer row, with what it leaves out (e.g. the initial stop when the broker did not answer that query) kept. Of two
 * opening times the earlier one is right, and its stop with it: an adapter that looks back only so far from a short
 * range may take a later order of the position for its opening.
 */
function merge(old: Row, row: Row): Insertable<DealsTable> & Row {
  const differ = old.opened_at !== null && row.opened_at !== null && old.opened_at !== row.opened_at;
  const opening = differ && (old.opened_at ?? "") < (row.opened_at ?? "") ? old : row;
  return {
    ...row,
    commission: row.commission ?? old.commission,
    swap: row.swap ?? old.swap,
    label: row.label ?? old.label,
    entry_price: row.entry_price ?? old.entry_price,
    initial_stop_loss: differ ? opening.initial_stop_loss : (row.initial_stop_loss ?? old.initial_stop_loss),
    opened_at: opening.opened_at ?? old.opened_at,
  };
}

function toDeal(row: Row): Deal {
  return {
    id: row.deal_id,
    positionId: row.position_id,
    symbol: row.symbol,
    side: row.side,
    volume: row.volume,
    price: row.price,
    pnl: row.pnl,
    ...(row.commission !== null ? { commission: row.commission } : {}),
    ...(row.swap !== null ? { swap: row.swap } : {}),
    ...(row.label !== null ? { label: row.label } : {}),
    time: row.time,
    ...(row.entry_price !== null ? { entryPrice: row.entry_price } : {}),
    ...(row.initial_stop_loss !== null ? { initialStopLoss: row.initial_stop_loss } : {}),
    ...(row.opened_at !== null ? { openedAt: row.opened_at } : {}),
  };
}

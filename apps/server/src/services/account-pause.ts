import { readLabels, type BrokerAdapter, type RuntimeAdapter } from "@wickwatch/core";

/**
 * How far back the deals kept at pausing reach: every trading day that may still be running then starts within it
 * (the UTC day, or a firm's own day in any time zone). Later days filter them out.
 */
const DEALS_BACK_MS = 2 * 24 * 60 * 60 * 1000;
import type { AccountEntry } from "../accounts";
import type { Db } from "../db";
import { auditOutcome, type AuditEntry } from "./audit";
import { mayTrade } from "./global-pause";

type Actor = Pick<AuditEntry, "userId" | "token">;

/** Why an account cannot be paused right now. */
export type AccountPauseRefusal = "bot_running" | "positions_open";

export interface AccountPauseOptions {
  db: Db;
  /** Not the cached one of idle accounts: pausing must see the positions as they are now. */
  broker: BrokerAdapter;
  runtime: RuntimeAdapter;
  labelPrefix: string;
  /** After an account was paused or resumed: the global pause reads the held accounts again, caches are dropped. */
  onChange: () => Promise<void>;
  now?: () => Date;
}

/**
 * Pauses single accounts while their bots are stopped for longer: wickwatch then does not ask the broker about them.
 * With the cTrader CLI every query after the session closed is a login, and the broker sends a mail for each.
 *
 * Only an account without a running bot and without open positions or pending orders can be paused: nothing watches it
 * meanwhile. Its balance and equity from then are kept and shown, with the day's deals until then, so its challenge
 * (inactivity, too) is still evaluated and the day's result stays right. A bot that runs on it ends the pause by itself (see `GlobalPauseService`).
 */
export class AccountPause {
  private readonly now: () => Date;

  constructor(private readonly options: AccountPauseOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Pauses the account; returns why not if it cannot be paused (not audited: nothing changed). Pausing one already
   * paused keeps its time.
   */
  async pause(entry: AccountEntry, actor: Actor): Promise<{ since: string } | { refused: AccountPauseRefusal }> {
    if (entry.paused) return { since: entry.paused.since };
    const { db, broker, runtime, labelPrefix } = this.options;
    // The same bots as those that end a pause: one that crashed and exited neither trades nor logs in.
    const instances = await runtime.list();
    if (instances.some((i) => mayTrade(i) && readLabels(labelPrefix, i.labels).account === entry.number)) {
      return { refused: "bot_running" };
    }
    const c = await entry.credentials();
    const now = this.now();
    const [stats, positions, orders, deals] = await Promise.all([
      broker.stats(c, entry.number),
      broker.positions(c, entry.number),
      broker.capabilities().pendingOrders ? broker.pendingOrders(c, entry.number) : [],
      broker.deals(c, entry.number, new Date(now.getTime() - DEALS_BACK_MS).toISOString(), now.toISOString()),
    ]);
    if (positions.length > 0 || orders.length > 0) return { refused: "positions_open" };
    const since = now.toISOString();
    await auditOutcome(db, { action: "account.pause", target: entry.number, ...actor }, async () => {
      await db
        .updateTable("accounts")
        .set({ paused_since: since, paused_stats: JSON.stringify({ stats, deals }), updated_at: since })
        .where("id", "=", entry.id)
        .execute();
    });
    await this.options.onChange();
    return { since };
  }

  /** Ends the account's pause; the next query asks the broker again. */
  async resume(entry: AccountEntry, actor: Actor): Promise<void> {
    const { db } = this.options;
    await auditOutcome(db, { action: "account.resume", target: entry.number, ...actor }, async () => {
      await db
        .updateTable("accounts")
        .set({ paused_since: null, paused_stats: null, updated_at: this.now().toISOString() })
        .where("id", "=", entry.id)
        .execute();
    });
    await this.options.onChange();
  }
}

import type { Markets, MarketsInput } from "@wickwatch/core";
import { marketKey, marketName } from "@wickwatch/core/rules";
import type { Db } from "../db";

/** The market of each symbol that has one. */
export async function readMarketOf(db: Db): Promise<Map<string, string>> {
  const rows = await db.selectFrom("market_symbols").selectAll().execute();
  return new Map(rows.map((r) => [r.symbol, r.market]));
}

/** The markets and the symbols to choose from; of `accountIds`, as other adapters' accounts are not shown either. */
export async function readMarkets(db: Db, accountIds: number[]): Promise<Markets> {
  const marketOf = await readMarketOf(db);
  const symbols = new Set(marketOf.keys());
  if (accountIds.length) {
    const traded = await db
      .selectFrom("deals")
      .select("symbol")
      .distinct()
      .where("account_id", "in", accountIds)
      .execute();
    const setUp = await db
      .selectFrom("instance_configs")
      .innerJoin("instances", "instances.id", "instance_configs.instance_id")
      .select("instance_configs.symbol")
      .distinct()
      .where("instances.account_id", "in", accountIds)
      .execute();
    for (const { symbol } of [...traded, ...setUp]) symbols.add(symbol);
  }
  return {
    assigned: [...marketOf]
      .map(([symbol, market]) => ({ symbol, market }))
      .sort((a, b) => a.market.localeCompare(b.market) || a.symbol.localeCompare(b.symbol)),
    symbols: [...symbols].sort((a, b) => a.localeCompare(b)),
  };
}

/** Replaces all of them; false when a name is empty or a symbol is there twice. */
export async function saveMarkets(db: Db, input: MarketsInput): Promise<boolean> {
  // A name in several spellings is one market, in its first one.
  const names = new Map<string, string>();
  const rows = input.map(({ symbol, market }) => {
    const key = marketKey(market);
    const name = names.get(key) ?? marketName(market);
    names.set(key, name);
    return { symbol, market: name };
  });
  if (rows.some((r) => !r.market) || new Set(rows.map((r) => r.symbol)).size < rows.length) return false;
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom("market_symbols").execute();
    if (rows.length) await trx.insertInto("market_symbols").values(rows).execute();
  });
  return true;
}

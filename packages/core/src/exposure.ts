import { createAttributor } from "./attribution";
import { groupBy } from "./group-by";
import { readLabels } from "./labels";
import { positionGross, round2 } from "./money";
import { positionItem, type AccountSnapshot, type OverviewInput } from "./overview";
import {
  toIsoTime,
  type Exposure,
  type ExposureAccount,
  type ExposurePosition,
  type ExposureSide,
  type Position,
} from "./schemas";

/** A P&L is reported in cents: from this one on, a price move is valued to within 5 %. */
const MIN_GROSS = 0.1;

/**
 * What one lot of each symbol gains or loses per price unit, in the account currency, from the P&L of the account's own
 * positions, so no contract sizes or exchange rates are needed. The largest P&L of a symbol is the most exact.
 */
function lotValues(positions: Position[]): Map<string, number> {
  const values = new Map<string, number>();
  for (const [symbol, own] of groupBy(positions, (p) => p.symbol)) {
    const [best] = own
      .map((p) => ({ gross: Math.abs(positionGross(p)), move: Math.abs((p.price ?? p.entry) - p.entry), p }))
      .filter(({ gross, move }) => gross >= MIN_GROSS && move > 0)
      .sort((a, b) => b.gross - a.gross);
    if (best) values.set(symbol, best.gross / best.move / best.p.volume);
  }
  return values;
}

/** What a position loses from its current price to its current stop; nothing if the price is beyond it already. */
function openRisk(
  position: Position,
  lotValue: number | undefined,
): Partial<Pick<ExposurePosition, "risk" | "unknown">> {
  const { price, sl, side, volume } = position;
  if (sl === undefined) return { unknown: "stop" };
  if (price === undefined || lotValue === undefined) return { unknown: "value" };
  return { risk: round2(Math.max(0, (price - sl) * (side === "buy" ? 1 : -1)) * lotValue * volume) };
}

const total = (positions: ExposurePosition[]) => round2(positions.reduce((sum, p) => sum + (p.risk ?? 0), 0));
const unknownIn = (positions: ExposurePosition[]) => positions.filter((p) => p.risk === undefined).length;

function accountExposure(
  { number, displayName, currency, challenge, asOf }: AccountSnapshot,
  { stats, pendingOrders }: NonNullable<AccountSnapshot["data"]>,
  positions: ExposurePosition[],
): ExposureAccount {
  const risk = total(positions);
  return {
    number,
    displayName,
    ...(currency ? { currency } : {}),
    equity: stats.equity,
    positions: positions.length,
    ...(pendingOrders ? { pendingOrders: pendingOrders.length } : {}),
    risk,
    ...(stats.equity > 0 ? { riskPct: round2((risk / stats.equity) * 100) } : {}),
    unknown: unknownIn(positions),
    limits: (challenge?.rules ?? []).flatMap(({ id, left, approximate }) =>
      left === undefined ? [] : [{ rule: id, left, exceeded: risk > left, ...(approximate ? { approximate } : {}) }],
    ),
    ...(asOf ? { asOf } : {}),
  };
}

/**
 * The open positions of all accounts and what they stand to lose at their stops. `marketOf`: the market of a symbol; one
 * without stands for itself. Pure: no I/O.
 */
export function buildExposure(input: OverviewInput, marketOf: ReadonlyMap<string, string> = new Map()): Exposure {
  const attributor = createAttributor(input.instances, input.labelPrefix, input.overrides, input.remembered);
  const refs = new Map(
    input.instances.map((i) => {
      const { account, instance } = readLabels(input.labelPrefix, i.labels);
      return [JSON.stringify([account, instance ?? i.ref]), i.ref];
    }),
  );
  const loaded = input.accounts.flatMap((account) => {
    const { data, number } = account;
    if (!data?.positions.length) return [];
    const values = lotValues(data.positions);
    const positions = data.positions.map((p): ExposurePosition => {
      const instance = attributor.owner(number, positionItem(p));
      const ref = refs.get(JSON.stringify([number, instance]));
      return {
        id: p.id,
        symbol: p.symbol,
        side: p.side,
        volume: p.volume,
        account: number,
        ...(instance === undefined ? {} : { instance }),
        ...(instance === undefined || ref === undefined ? {} : { ref }),
        ...openRisk(p, values.get(p.symbol)),
      };
    });
    return [{ summary: accountExposure(account, data, positions), positions }];
  });
  const positions = loaded.flatMap((account) => account.positions);
  const currencies = new Map(loaded.map(({ summary }) => [summary.number, summary.currency ?? ""]));

  const side = (own: ExposurePosition[]): ExposureSide => ({
    positions: own.length,
    accounts: new Set(own.map((p) => p.account)).size,
    unknown: unknownIn(own),
    risk: [...groupBy(own, (p) => currencies.get(p.account) ?? "")]
      .filter(([, list]) => unknownIn(list) < list.length)
      .map(([currency, list]) => ({ currency, amount: total(list) })),
  });
  // A symbol without a market can have the name of one, and is then still not in it.
  const groups = groupBy(positions, ({ symbol }) =>
    JSON.stringify([marketOf.get(symbol) ?? null, marketOf.has(symbol) || symbol]),
  );
  const markets = [...groups.values()]
    .map((own) => {
      const symbols = [...new Set(own.map((p) => p.symbol))].sort((a, b) => a.localeCompare(b));
      const [first = ""] = symbols;
      return { name: marketOf.get(first) ?? first, joined: marketOf.has(first), symbols, own };
    })
    .sort((a, b) => b.own.length - a.own.length || a.name.localeCompare(b.name))
    .map(({ name, joined, symbols, own }) => {
      const buys = own.filter((p) => p.side === "buy");
      const sells = own.filter((p) => p.side === "sell");
      return {
        name,
        joined,
        symbols,
        ...(buys.length ? { buy: side(buys) } : {}),
        ...(sells.length ? { sell: side(sells) } : {}),
      };
    });

  return {
    time: toIsoTime(input.time),
    accounts: loaded.map((account) => account.summary),
    markets,
    positions,
    missing: input.accounts.flatMap(({ number, displayName, error, pausedSince }) => {
      const reason = error ?? (pausedSince ? ("account_paused" as const) : undefined);
      return reason ? [{ number, displayName, reason }] : [];
    }),
  };
}

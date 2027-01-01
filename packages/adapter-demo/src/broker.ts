import {
  AdapterError,
  dealResult,
  marketOpenSince,
  marketState,
  toIsoTime,
  type AccountStats,
  type AlgoMetadata,
  type BrokerAccount,
  type BrokerAdapter,
  type Candle,
  type Capabilities,
  type Credentials,
  type Deal,
  type EmergencyStopResult,
  type Id,
  type IsoTime,
  type Launch,
  type LaunchInput,
  type MarketHours,
  type PendingOrder,
  type Position,
} from "@wickwatch/core";
import { numericId, random, round } from "./random";
import { DEMO_IMAGE, demoCommand, type DemoWorld } from "./world";
import { ACCOUNTS, ALGOS, algoPath, INSTANCES, SYMBOLS, type DemoAccount } from "./world-data";

/** Credentials with this secret are rejected, to exercise the login-failure path. */
export const DEMO_INVALID_SECRET = "invalid";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_DEAL_RANGE_MS = 400 * DAY_MS;
const HISTORY_DAYS = 30;
/** Index and metal CFD hours of a typical broker: Sun 22:00 – Fri 21:00 UTC with a daily break at 21:00. */
const MARKET_HOURS: MarketHours = {
  alwaysOpen: false,
  sessions: [0, 1, 2, 3, 4].map((day) => ({ start: (day * 24 + 22) * 3600, end: ((day + 1) * 24 + 21) * 3600 })),
};
const LEVERAGE = 100;
/** Commission of a round turn per lot, negative as a cost. */
const COMMISSION_PER_LOT = -3;
const PERIOD_SECONDS: Record<string, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14_400,
  D1: 86_400,
};
/** More bars than a broker would answer in one call. */
const MAX_CANDLES = 1000;
/** Prices sampled per bar for its high and low. */
const CANDLE_SAMPLES = 12;

export class DemoBrokerAdapter implements BrokerAdapter {
  readonly id = "demo";

  constructor(private readonly world: DemoWorld) {}

  capabilities(): Capabilities {
    return {
      backtest: false,
      optimize: false,
      partialClose: false,
      pendingOrders: true,
      emergencyStop: true,
      parameterExport: ["json"],
    };
  }

  async accounts(c: Credentials): Promise<BrokerAccount[]> {
    authenticate(c);
    return ACCOUNTS.map(({ number, broker, currency, live }) => ({ number, broker, currency, live }));
  }

  private currentImage = DEMO_IMAGE;

  image(): string {
    return this.currentImage;
  }

  useImage(image: string): void {
    this.currentImage = image;
  }

  /** Demo instances run nowhere; the command only carries what the demo runtime shows. */
  async launch(input: LaunchInput): Promise<Launch> {
    authenticate(input.credentials);
    this.world.account(input.account);
    const version = ALGOS[input.algo.name]?.version ?? "0";
    return {
      image: input.image ?? this.currentImage,
      command: demoCommand(algoPath(input.algo.name, version), input.account, input.symbol, input.period),
      files: [],
    };
  }

  periods(): string[] {
    return Object.keys(PERIOD_SECONDS);
  }

  periodSeconds(period: string): number | undefined {
    return PERIOD_SECONDS[period];
  }

  /** Bars of the demo price curve; the bar still open is left out, as some brokers do. */
  async candles(
    c: Credentials,
    account: string,
    symbol: string,
    period: string,
    from: IsoTime,
    to: IsoTime,
  ): Promise<Candle[]> {
    authenticate(c);
    this.world.account(account);
    // An unknown symbol fails as at a broker.
    this.world.symbol(symbol);
    const seconds = PERIOD_SECONDS[period];
    if (seconds === undefined) throw new AdapterError("invalid_input", `Unknown period ${period}`);
    const ms = seconds * 1000;
    const first = Math.ceil(Date.parse(from) / ms) * ms;
    const last = Math.min(Date.parse(to), this.world.now().getTime() - ms);
    if (Number.isNaN(first) || Number.isNaN(last) || (last - first) / ms > MAX_CANDLES) {
      throw new AdapterError("invalid_input", "Invalid or too large candle range");
    }
    const candles: Candle[] = [];
    for (let time = first; time <= last; time += ms) {
      const prices = Array.from({ length: CANDLE_SAMPLES + 1 }, (_, i) =>
        this.world.price(symbol, new Date(time + (ms * i) / CANDLE_SAMPLES)),
      );
      candles.push({
        time: toIsoTime(new Date(time)),
        open: prices[0] ?? 0,
        high: Math.max(...prices),
        low: Math.min(...prices),
        close: prices.at(-1) ?? 0,
      });
    }
    return candles;
  }

  readonly defaultPeriod = "M5";

  algoFormats(): string[] {
    return ["algo"];
  }

  async symbols(c: Credentials, account: string): Promise<string[]> {
    authenticate(c);
    this.world.account(account);
    return Object.keys(SYMBOLS);
  }

  async marketHours(c: Credentials, account: string, symbol: string): Promise<MarketHours> {
    authenticate(c);
    this.world.account(account);
    if (!Object.hasOwn(SYMBOLS, symbol)) throw new AdapterError("not_found", `Unknown symbol ${symbol}`);
    return structuredClone(MARKET_HOURS);
  }

  async stats(c: Credentials, account: string): Promise<AccountStats> {
    authenticate(c);
    const acc = this.world.account(account);
    const now = this.world.now();
    const historyStart = Math.floor(now.getTime() / DAY_MS) * DAY_MS - HISTORY_DAYS * DAY_MS;
    const realised = this.generateDeals(acc, historyStart, now.getTime()).reduce((sum, d) => sum + dealResult(d), 0);
    const positions = this.openPositions(acc.number);
    const balance = round(acc.startBalance + realised, 2);
    const equity = round(balance + positions.reduce((sum, p) => sum + p.pnl, 0), 2);
    const margin = round(
      positions.reduce((sum, p) => sum + (p.volume * p.entry * this.world.symbol(p.symbol).contractSize) / LEVERAGE, 0),
      2,
    );
    return { balance, equity, margin, freeMargin: round(equity - margin, 2), time: toIsoTime(now) };
  }

  async positions(c: Credentials, account: string): Promise<Position[]> {
    authenticate(c);
    return this.openPositions(this.world.account(account).number);
  }

  async pendingOrders(c: Credentials, account: string): Promise<PendingOrder[]> {
    authenticate(c);
    return this.openOrders(this.world.account(account).number);
  }

  async deals(c: Credentials, account: string, from: IsoTime, to: IsoTime): Promise<Deal[]> {
    authenticate(c);
    const acc = this.world.account(account);
    const start = Date.parse(from);
    const end = Math.min(Date.parse(to), this.world.now().getTime());
    if (Number.isNaN(start) || Number.isNaN(end) || end - start > MAX_DEAL_RANGE_MS) {
      throw new AdapterError("invalid_input", "Invalid or too large deal range");
    }
    return this.generateDeals(acc, start, end);
  }

  async closePosition(c: Credentials, account: string, positionId: Id): Promise<void> {
    authenticate(c);
    if (!this.openPositions(this.world.account(account).number).some((p) => p.id === positionId)) {
      throw new AdapterError("not_found", `Unknown demo position ${positionId}`);
    }
    this.world.closedPositions.add(positionId);
  }

  async cancelOrder(c: Credentials, account: string, orderId: Id): Promise<void> {
    authenticate(c);
    if (!this.openOrders(this.world.account(account).number).some((o) => o.id === orderId)) {
      throw new AdapterError("not_found", `Unknown demo order ${orderId}`);
    }
    this.world.cancelledOrders.add(orderId);
  }

  async emergencyStop(c: Credentials, account: string): Promise<EmergencyStopResult> {
    authenticate(c);
    const number = this.world.account(account).number;
    const positions = this.openPositions(number);
    const orders = this.openOrders(number);
    for (const p of positions) this.world.closedPositions.add(p.id);
    for (const o of orders) this.world.cancelledOrders.add(o.id);
    return { closed: positions.length, cancelled: orders.length };
  }

  /** 1: a label with a description. Bump when the demo algos' parameters change. */
  readonly algoMetadataVersion = 1;

  /** Knows the demo algos by file name (`alpha.algo`, `beta.algo`) in any folder, e.g. after an upload. */
  async algoMetadata(algoPath: string): Promise<AlgoMetadata> {
    const [, name] = /(?:^|\/)([^/]+)\.algo$/.exec(algoPath) ?? [];
    const algo = name ? ALGOS[name] : undefined;
    if (!name || !algo) throw new AdapterError("not_found", `Unknown demo algo ${algoPath}`);
    // Only the stored layout …/<name>/<version>/<name>.algo carries a version.
    const version = new RegExp(`(?:^|/)${name}/([^/]+)/${name}\\.algo$`).exec(algoPath)?.[1];
    return {
      name,
      version: version ?? algo.version,
      fullAccess: false,
      parameters: structuredClone(algo.parameters),
    };
  }

  private openPositions(account: string): Position[] {
    const now = this.world.now();
    return INSTANCES.filter((i) => i.account === account).flatMap((instance) =>
      instance.positions.flatMap((seed, index): Position[] => {
        const id = numericId(this.world.seed, instance.name, "position", index);
        if (this.world.closedPositions.has(id)) return [];
        let opened = (Math.floor(now.getTime() / HOUR_MS) - seed.hoursAgo) * HOUR_MS;
        // On a weekend or in the daily break, the position is from the last hour before the market closed.
        while (!isOpen(opened)) opened -= HOUR_MS;
        const openedAt = new Date(opened);
        const entry = this.world.price(instance.symbol, openedAt);
        const direction = seed.side === "buy" ? 1 : -1;
        const { contractSize } = this.world.symbol(instance.symbol);
        const price = this.world.price(instance.symbol, now);
        // Half the round turn, booked at the opening.
        const commission = round((COMMISSION_PER_LOT / 2) * instance.volume, 2);
        const pnl = (price - entry) * direction * instance.volume * contractSize + commission;
        return [
          {
            id,
            symbol: instance.symbol,
            side: seed.side,
            volume: instance.volume,
            entry,
            price,
            sl: round(entry - direction * seed.slDistance, 2),
            tp: round(entry + direction * seed.tpDistance, 2),
            pnl: round(pnl, 2),
            commission,
            swap: 0,
            label: instance.name,
            openedAt: toIsoTime(openedAt),
          },
        ];
      }),
    );
  }

  private openOrders(account: string): PendingOrder[] {
    const now = this.world.now();
    return INSTANCES.filter((i) => i.account === account).flatMap((instance) =>
      instance.orders.flatMap((seed, index): PendingOrder[] => {
        const id = numericId(this.world.seed, instance.name, "order", index);
        if (this.world.cancelledOrders.has(id)) return [];
        const direction = seed.side === "buy" ? -1 : 1;
        return [
          {
            id,
            symbol: instance.symbol,
            type: seed.type,
            side: seed.side,
            volume: instance.volume,
            price: round(this.world.price(instance.symbol, now) + direction * seed.distance, 2),
            label: instance.name,
            ...(seed.expiresInHours === undefined
              ? {}
              : {
                  expiresAt: toIsoTime(new Date((Math.floor(now.getTime() / HOUR_MS) + seed.expiresInHours) * HOUR_MS)),
                }),
          },
        ];
      }),
    );
  }

  /** One closing deal per trade; roughly one trade per instance every 16 hours the market is open. */
  private generateDeals(account: DemoAccount, from: number, to: number): Deal[] {
    const seed = this.world.seed;
    const deals: Deal[] = [];
    const instances = INSTANCES.filter((i) => i.account === account.number);
    const opened = Math.floor(this.world.now().getTime() / DAY_MS) * DAY_MS - account.openedDaysAgo * DAY_MS;
    const start = Math.max(from, opened);
    for (let slot = Math.floor(start / HOUR_MS); slot * HOUR_MS <= to; slot++) {
      for (const instance of instances) {
        if (random(seed, instance.name, "deal", slot) >= 0.06) continue;
        const time = slot * HOUR_MS + Math.floor(random(seed, instance.name, "time", slot) * HOUR_MS);
        if (time < start || time > to || !isOpen(time)) continue;
        const pnl = round((random(seed, instance.name, "pnl", slot) - 0.42) * account.startBalance * 0.006, 2);
        const side = random(seed, instance.name, "side", slot) < 0.5 ? "buy" : "sell";
        const price = this.world.price(instance.symbol, new Date(time));
        // Entry and initial stop that fit the result: 0.25 % of the start balance at risk, so R runs from -1 to +1.4.
        const perUnit = instance.volume * this.world.symbol(instance.symbol).contractSize;
        const direction = side === "buy" ? 1 : -1;
        const entryPrice = round(price - (pnl / perUnit) * direction, 2);
        const initialStopLoss = round(entryPrice - ((account.startBalance * 0.0025) / perUnit) * direction, 2);
        deals.push({
          id: numericId(seed, instance.name, "deal", slot),
          positionId: numericId(seed, instance.name, "closed-position", slot),
          symbol: instance.symbol,
          side,
          volume: instance.volume,
          price,
          pnl,
          commission: round(COMMISSION_PER_LOT * instance.volume, 2),
          swap: 0,
          label: instance.name,
          time: toIsoTime(new Date(time)),
          entryPrice,
          initialStopLoss,
          openedAt: toIsoTime(openingOf(time, random(seed, instance.name, "hold", slot))),
        });
      }
    }
    return deals.sort((a, b) => a.time.localeCompare(b.time));
  }
}

const isOpen = (time: number): boolean => marketState(MARKET_HOURS, new Date(time)).open;

/**
 * When a trade closed at `time` was opened: 1 to 20 hours before, so some run over a day change. If the market was
 * closed then, some time since it last opened.
 */
function openingOf(time: number, share: number): Date {
  const opened = time - Math.floor((1 + share * 19) * HOUR_MS);
  if (isOpen(opened)) return new Date(opened);
  const since = marketOpenSince(MARKET_HOURS, new Date(time))?.getTime() ?? time;
  return new Date(since + Math.floor(share * (time - since)));
}

function authenticate(c: Credentials): void {
  if (!c.login || c.secret === DEMO_INVALID_SECRET) {
    throw new AdapterError("auth_failed", "Demo login rejected");
  }
}

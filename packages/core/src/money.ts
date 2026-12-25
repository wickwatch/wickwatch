import type { Deal, Position } from "./schemas";

/** Commission and swap of a trade, negative as costs. */
export const tradeCosts = (trade: { commission?: number; swap?: number }) =>
  (trade.commission ?? 0) + (trade.swap ?? 0);

/**
 * Result of a deal in the account currency, including commission and swap (a deal's `pnl` is before them). Without the
 * noise of the sum: 0.3 - 0.1 - 0.2 is 0, not a loss.
 */
export const dealResult = (deal: Deal) => Math.round((deal.pnl + tradeCosts(deal)) * 1e8) / 1e8;

export const round2 = (value: number) => Math.round(value * 100) / 100;

/** P&L of an open position before costs; unlike a deal's, a position's `pnl` includes them. */
export const positionGross = (position: Position) => position.grossPnl ?? round2(position.pnl - tradeCosts(position));

/** What the costs took off an open position's P&L so far; undefined when the broker reports none of them. */
export const positionCosts = (position: Position) =>
  position.grossPnl === undefined && position.commission === undefined && position.swap === undefined
    ? undefined
    : round2(position.pnl - positionGross(position));

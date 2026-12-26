import Type from "typebox";
import { MARKETS } from "../rules";

/**
 * The market a symbol belongs to: brokers name the same market differently (`US30`, `US30.cash`), and one can also hold
 * what moves together. A symbol is in one market at most.
 */
export const MarketSymbol = Type.Object({
  symbol: Type.String({ minLength: 1, maxLength: 100 }),
  market: Type.String({ minLength: 1, maxLength: MARKETS.name }),
});
export type MarketSymbol = Type.Static<typeof MarketSymbol>;

/** All of them: a symbol left out stands for itself again. */
export const MarketsInput = Type.Array(MarketSymbol, { maxItems: MARKETS.symbols });
export type MarketsInput = Type.Static<typeof MarketsInput>;

export const Markets = Type.Object({
  /** By market and symbol. */
  assigned: Type.Array(MarketSymbol),
  /** To choose from: what the accounts have traded, the instances are set up for, and what is assigned. */
  symbols: Type.Array(Type.String()),
});
export type Markets = Type.Static<typeof Markets>;

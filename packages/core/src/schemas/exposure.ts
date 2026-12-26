import Type from "typebox";
import { AdapterErrorCode } from "../errors";
import { Position } from "./broker";
import { IsoTime } from "./common";
import { RuleId } from "./challenge";

/** What is lost from the current prices to the current stops, in one currency. */
export const RiskAmount = Type.Object({ currency: Type.String(), amount: Type.Number({ minimum: 0 }) });
export type RiskAmount = Type.Static<typeof RiskAmount>;

export const ExposurePosition = Type.Object({
  ...Type.Pick(Position, ["id", "symbol", "side", "volume"]).properties,
  /** The account's number. */
  account: Type.String(),
  /** Missing for a position of no instance; `ref` is its runtime ref. */
  instance: Type.Optional(Type.String()),
  ref: Type.Optional(Type.String()),
  /** In the account currency; missing when unknown. */
  risk: Type.Optional(Type.Number({ minimum: 0 })),
  /** Why it is unknown: the position has no stop loss, or no price move yet to value one by. */
  unknown: Type.Optional(Type.Union([Type.Literal("stop"), Type.Literal("value")])),
});
export type ExposurePosition = Type.Static<typeof ExposurePosition>;

export const ExposureAccount = Type.Object({
  number: Type.String(),
  displayName: Type.String(),
  currency: Type.Optional(Type.String()),
  equity: Type.Number(),
  positions: Type.Integer({ minimum: 1 }),
  /** Not in the risk, as many are cancelled; missing when the broker does not support them. */
  pendingOrders: Type.Optional(Type.Integer({ minimum: 0 })),
  /** The sum over the positions whose risk is known, in the account currency. */
  risk: Type.Number({ minimum: 0 }),
  /** In % of the equity. */
  riskPct: Type.Optional(Type.Number({ minimum: 0 })),
  /** Positions whose risk is unknown: `risk` is then too low. */
  unknown: Type.Integer({ minimum: 0 }),
  /** What the equity can still lose until each loss limit of the challenge, and whether the risk is higher. */
  limits: Type.Array(
    Type.Object({
      rule: RuleId,
      left: Type.Number({ minimum: 0 }),
      exceeded: Type.Boolean(),
      /** `left` is an estimate, e.g. as the day-start equity was not recorded at the reset, and with it `exceeded`. */
      approximate: Type.Optional(Type.Boolean()),
    }),
  ),
  /** Set when the broker did not answer in time and its last answer, from then, is used. */
  asOf: Type.Optional(IsoTime),
});
export type ExposureAccount = Type.Static<typeof ExposureAccount>;

const ExposureSide = Type.Object({
  positions: Type.Integer({ minimum: 1 }),
  accounts: Type.Integer({ minimum: 1 }),
  unknown: Type.Integer({ minimum: 0 }),
  /** One entry per account currency with a known risk. */
  risk: Type.Array(RiskAmount),
});
export type ExposureSide = Type.Static<typeof ExposureSide>;

/**
 * What the open positions of all accounts stand to lose if every stop loss is hit at its price. Buys and sells are
 * never offset against each other, as both stops can be hit.
 */
export const Exposure = Type.Object({
  time: IsoTime,
  /** Those with open positions. */
  accounts: Type.Array(ExposureAccount),
  /** Those with the most positions first. */
  markets: Type.Array(
    Type.Object({
      /** Of the market; that of the symbol for one without a market. */
      name: Type.String(),
      /** Whether it is a market the user set; else a symbol that stands for itself, which can have the same name. */
      joined: Type.Boolean(),
      /** Its symbols with open positions, as the brokers name them; each is in one entry only. */
      symbols: Type.Array(Type.String(), { minItems: 1 }),
      buy: Type.Optional(ExposureSide),
      sell: Type.Optional(ExposureSide),
    }),
  ),
  positions: Type.Array(ExposurePosition),
  /** Accounts whose positions are not known. */
  missing: Type.Array(
    Type.Object({
      number: Type.String(),
      displayName: Type.String(),
      reason: Type.Union([AdapterErrorCode, Type.Literal("account_paused")]),
    }),
  ),
});
export type Exposure = Type.Static<typeof Exposure>;

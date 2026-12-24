import Type from "typebox";
import { ATTRIBUTION_MODES } from "../attribution";
import { AccountSize, LossLimits } from "./account";
import { LogRule } from "./algo";
import { ParameterValues } from "./config";
import { InstanceStatus, RuntimeSettingDifference } from "./runtime";

// Instances the dashboard creates and deploys, with their versioned configurations.

export const Attribution = Type.Object({
  mode: Type.Enum(ATTRIBUTION_MODES),
  /** Expected order label (`label`, default: the instance name) or regular expression (`label-pattern`). */
  orderLabel: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
});
export type Attribution = Type.Static<typeof Attribution>;

/** A new configuration version, as sent by the client. */
export const InstanceConfigInput = Type.Object({
  algoId: Type.Integer(),
  symbol: Type.String({ minLength: 1, maxLength: 100 }),
  period: Type.String({ minLength: 1, maxLength: 50 }),
  /** Parameters left out are stored with the algo's default. */
  parameters: ParameterValues,
  attribution: Attribution,
  comment: Type.Optional(Type.String({ maxLength: 500 })),
  /** The parameter template the values were taken from; named in the audit log. */
  template: Type.Optional(Type.Integer()),
});
export type InstanceConfigInput = Type.Static<typeof InstanceConfigInput>;

export const InstanceConfig = Type.Object({
  version: Type.Integer(),
  /** `id` is null when this algo version was deleted since. */
  algo: Type.Object({ id: Type.Union([Type.Integer(), Type.Null()]), name: Type.String(), version: Type.String() }),
  symbol: Type.String(),
  period: Type.String(),
  parameters: ParameterValues,
  attribution: Attribution,
  comment: Type.Optional(Type.String()),
  createdAt: Type.String(),
  createdBy: Type.Optional(Type.String()),
});
export type InstanceConfig = Type.Static<typeof InstanceConfig>;

/** The runtime instance of the same name, if there is one. */
export const Deployment = Type.Object({
  status: InstanceStatus,
  /** Created by wickwatch; false for a container of the same name defined elsewhere. */
  managed: Type.Boolean(),
  /** Configuration version the instance runs with (from its labels). */
  configVersion: Type.Optional(Type.Integer()),
  /** Image it runs on; an update to another one is a deploy with `image`. */
  image: Type.Optional(Type.String()),
  /** Runtime settings (e.g. the memory limit) it runs without; a deploy applies them. */
  settingDifferences: Type.Optional(Type.Array(RuntimeSettingDifference, { minItems: 1 })),
});
export type Deployment = Type.Static<typeof Deployment>;

/**
 * What happens when the running instance gives no sign of life any more (InstanceSummary.silentSince): nothing, an
 * alert, or an alert and a restart. `withOpenPosition`: restart it also while it has an open position.
 */
export const SilenceSettings = Type.Object({
  reaction: Type.Union([Type.Literal("off"), Type.Literal("alert"), Type.Literal("restart")]),
  withOpenPosition: Type.Boolean(),
});
export type SilenceSettings = Type.Static<typeof SilenceSettings>;

export const ManagedInstance = Type.Object({
  id: Type.Integer(),
  name: Type.String(),
  account: Type.Object({ id: Type.Integer(), number: Type.String(), displayName: Type.String() }),
  createdAt: Type.String(),
  config: InstanceConfig,
  deployment: Type.Optional(Deployment),
  /** The schedules that pause it (weekends, holidays, news); paused while any of them pauses. */
  scheduleIds: Type.Array(Type.Integer()),
  /** Whether the log rules of its algo (AlgoSettings.logRules) apply to it. */
  logRules: Type.Boolean(),
  silence: SilenceSettings,
});
export type ManagedInstance = Type.Static<typeof ManagedInstance>;

/** The algo's account size parameter (AlgoSettings) and the account's size to check it against. */
export const AccountSizeCheck = Type.Object({ parameter: Type.String(), reference: AccountSize });
export type AccountSizeCheck = Type.Static<typeof AccountSizeCheck>;

/**
 * The algo's risk parameter (percent of its capital per trade, AlgoSettings) with what to value it: the account size
 * parameter if the algo names one, else the account's size, and the challenge's loss limits.
 */
export const RiskCheck = Type.Object({
  parameter: Type.String(),
  /** Currency of the account, for the amounts. */
  currency: Type.String(),
  sizeParameter: Type.Optional(Type.String()),
  reference: Type.Optional(AccountSize),
  limits: Type.Optional(LossLimits),
});
export type RiskCheck = Type.Static<typeof RiskCheck>;

export const ManagedInstanceDetail = Type.Intersect([
  ManagedInstance,
  Type.Object({
    history: Type.Array(InstanceConfig, { description: "All versions, newest first" }),
    /** Present when the algo names such a parameter and the account's size is known. */
    accountSizeCheck: Type.Optional(AccountSizeCheck),
    /** Present when the algo names a risk parameter. */
    riskCheck: Type.Optional(RiskCheck),
    /** The log rules of its algo, whether they apply to it or not (`logRules`). */
    algoLogRules: Type.Array(LogRule),
  }),
]);
export type ManagedInstanceDetail = Type.Static<typeof ManagedInstanceDetail>;

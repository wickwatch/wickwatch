import Type from "typebox";
import { IsoTime, Labels } from "./common";

export const InstanceStatus = Type.Union([
  Type.Literal("running"),
  Type.Literal("stopped"),
  Type.Literal("restarting"),
  Type.Literal("error"),
  Type.Literal("unknown"),
]);
export type InstanceStatus = Type.Static<typeof InstanceStatus>;

/** A runtime setting (not part of the configuration) an instance would get differently if it were created now. */
export const RuntimeSettingDifference = Type.Union([
  Type.Object({
    setting: Type.Literal("memory_limit"),
    /** Bytes; missing: no limit. */
    current: Type.Optional(Type.Integer({ minimum: 1 })),
    wanted: Type.Optional(Type.Integer({ minimum: 1 })),
  }),
  Type.Object({ setting: Type.Literal("restart_policy") }),
]);
export type RuntimeSettingDifference = Type.Static<typeof RuntimeSettingDifference>;

export const RuntimeInstance = Type.Object({
  /** Runtime id, e.g. a container name. */
  ref: Type.String({ minLength: 1 }),
  labels: Labels,
  status: InstanceStatus,
  startedAt: Type.Optional(IsoTime),
  restartCount: Type.Integer({ minimum: 0 }),
  /** Pinned runtime image version. */
  image: Type.Optional(Type.String()),
  /** Exit code of the last run, for an instance that ran and ended; missing while running or before its first start. */
  exitCode: Type.Optional(Type.Integer()),
  /** Settings `update` would change; missing when there are none, the runtime cannot tell, or wickwatch did not create it. */
  settingDifferences: Type.Optional(Type.Array(RuntimeSettingDifference, { minItems: 1 })),
});
export type RuntimeInstance = Type.Static<typeof RuntimeInstance>;

export const LogLevel = Type.Union([Type.Literal("info"), Type.Literal("warn"), Type.Literal("error")]);
export type LogLevel = Type.Static<typeof LogLevel>;

/** Platform events a broker adapter recognises in an instance's log. */
export const LogEvent = Type.Union([
  Type.Literal("connection_lost"),
  Type.Literal("connection_restored"),
  /** The algo threw an error but keeps running (e.g. an exception in an event handler). */
  Type.Literal("algo_crashed"),
  /** The algo ended itself (its own decision, e.g. a daily limit), as opposed to being stopped from outside. */
  Type.Literal("algo_stopped"),
]);
export type LogEvent = Type.Static<typeof LogEvent>;

export const LogLine = Type.Object({
  time: IsoTime,
  text: Type.String(),
  level: Type.Optional(LogLevel),
  event: Type.Optional(LogEvent),
  /** Parsed `WW-SETUP` payload, see docs/BOT-CONTRACT.md. */
  setup: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
export type LogLine = Type.Static<typeof LogLine>;

/** How far back a log download goes: the last 24 hours, the last 7 days, or all the runtime still has. */
export const LogPeriod = Type.Union([Type.Literal("24h"), Type.Literal("7d"), Type.Literal("all")], { default: "24h" });
export type LogPeriod = Type.Static<typeof LogPeriod>;

/** Which lines a log search keeps besides the text: all, warnings and errors, or setup lines. */
export const LogFilter = Type.Union([Type.Literal("all"), Type.Literal("problems"), Type.Literal("setups")], {
  default: "all",
});
export type LogFilter = Type.Static<typeof LogFilter>;

export const LogSearchResult = Type.Object({
  /** The newest matches, oldest first. */
  lines: Type.Array(LogLine),
  /** More lines matched than were kept. */
  truncated: Type.Boolean(),
});
export type LogSearchResult = Type.Static<typeof LogSearchResult>;

export const HostStatus = Type.Object({
  /** CPU load as a fraction, 0..1. */
  cpu: Type.Number({ minimum: 0, maximum: 1 }),
  memUsed: Type.Number({ minimum: 0 }),
  memTotal: Type.Number({ minimum: 0 }),
  diskUsed: Type.Number({ minimum: 0 }),
  diskTotal: Type.Number({ minimum: 0 }),
  /** Missing when the adapter cannot tell. */
  ntpSynced: Type.Optional(Type.Boolean()),
  /** Measured offset of the server clock from an external time source in ms, positive when it runs ahead. */
  clockOffsetMs: Type.Optional(Type.Number()),
  /** Set when the server measures the clock but had no usable answer lately; missing when it does not measure. */
  clockCheck: Type.Optional(Type.Literal("unavailable")),
});
export type HostStatus = Type.Static<typeof HostStatus>;

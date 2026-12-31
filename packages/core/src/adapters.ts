import type {
  AccountStats,
  AlgoMetadata,
  BrokerAccount,
  Candle,
  Capabilities,
  Deal,
  EmergencyStopResult,
  HostStatus,
  Id,
  IsoTime,
  Labels,
  LogEvent,
  LogLine,
  MarketHours,
  OptimizationRange,
  ParameterFile,
  ParameterSchema,
  ParameterValues,
  PendingOrder,
  Position,
  RuntimeInstance,
  ValidationResult,
} from "./schemas";
import type { ValidateOptions } from "./parameters";

/** Broker credentials. Decrypted only in memory; never logged, never serialised. */
export interface Credentials {
  login: string;
  secret: string;
}

export interface LogOptions {
  since?: IsoTime;
  /**
   * The last lines to send first; the adapter may cap a number (live views). `"all"` sends every line since `since`
   * (or since the instance began), for a download: the caller streams them on and never holds them all.
   */
  tail?: number | "all";
  /** Keep the iterator open and yield new lines until `signal` aborts. */
  follow?: boolean;
  signal?: AbortSignal;
}

export interface UpdateOptions {
  /**
   * Called when the old instance has stopped and is about to be removed with its log, e.g. to keep that log: meanwhile
   * `logs(ref)` still reads the old instance. A runtime that keeps the log across an update does not call it. Its failure
   * fails the update, so it should not throw.
   */
  beforeRemove?: () => Promise<void>;
}

/** A file placed into an instance before it starts. May hold secrets: never log or serialise it. */
export interface InstanceFile {
  /** Absolute path inside the instance, e.g. `/mnt/wickwatch/bot.algo`. */
  path: string;
  content: Uint8Array;
  /** Unix permissions, e.g. 0o400 for a password file. */
  mode: number;
}

/** How a broker platform runs an algo: the runtime needs nothing else. */
export interface Launch {
  /** Pinned image, never `latest`. */
  image: string;
  command: string[];
  files: InstanceFile[];
}

/** Everything a runtime needs to create an instance. The core adds the labels to a broker's Launch. */
export interface InstanceSpec extends Launch {
  /** Runtime ref, e.g. the container name. */
  name: string;
  labels: Labels;
}

export interface LaunchInput {
  credentials: Credentials;
  account: string;
  /** `parameters`: the algo's schema, e.g. to store enums the way the platform expects. */
  algo: { name: string; file: Uint8Array; fullAccess: boolean; parameters: ParameterSchema[] };
  symbol: string;
  period: string;
  parameters: ParameterValues;
  /** The image to run on instead of `BrokerAdapter.image()`, e.g. the one the instance ran on so far. */
  image?: string;
}

/** A helper program run on demand, e.g. a broker CLI in a throwaway container. */
export interface ToolSpec {
  /** Pinned image, never `latest`. */
  image: string;
  command: string[];
  /** Placed before the start; may hold secrets. */
  files: InstanceFile[];
  /** What the tool is for, e.g. `session-1234567`, never a secret; the runtime may build a unique name from it. */
  purpose?: string;
}

/** A running tool. stdout and stderr arrive together as text. */
export interface ToolProcess {
  write(text: string): void;
  onOutput(listener: (text: string) => void): void;
  /** Resolves with the exit code (null if unknown) once the tool has ended and was cleaned up. */
  readonly exit: Promise<number | null>;
  kill(): void;
}

/** Runs bot instances (e.g. Docker containers). */
export interface RuntimeAdapter {
  readonly id: string;
  /** Hands over where to report problems the operator should see, e.g. a tool that could not be ended. */
  useLog?(log: AdapterLog): void;
  list(): Promise<RuntimeInstance[]>;
  /** Creates a stopped instance. Only instances created this way may be updated or removed. */
  create(spec: InstanceSpec): Promise<RuntimeInstance>;
  /** Replaces an instance created by `create`; a running instance keeps running with the new spec. */
  update(ref: string, spec: InstanceSpec, opts?: UpdateOptions): Promise<RuntimeInstance>;
  /** Stops and removes an instance created by `create`. */
  remove(ref: string): Promise<void>;
  start(ref: string): Promise<void>;
  stop(ref: string): Promise<void>;
  restart(ref: string): Promise<void>;
  logs(ref: string, opts?: LogOptions): AsyncIterable<LogLine>;
  hostStatus(): Promise<HostStatus>;
  /** Runs a helper program next to the instances; missing when the runtime cannot. Tools are not instances. */
  runTool?(spec: ToolSpec): Promise<ToolProcess>;
  /**
   * Fetches a pinned image the runtime does not have yet (e.g. `docker pull`), so a later create or update does not
   * wait for the download; missing when the runtime has nothing to fetch.
   */
  prepareImage?(image: string): Promise<void>;
  /**
   * Replaces files in an instance created by `create`, running or not, without restarting it (e.g. a new password
   * file); missing when the runtime cannot. The instance reads them at its next start.
   */
  writeFiles?(ref: string, files: InstanceFile[]): Promise<void>;
}

/**
 * Accounts and trading data. `emergencyStop` only covers the broker side
 * (close positions, cancel orders); stopping the instances is done by the core.
 */
export interface BrokerAdapter {
  readonly id: string;
  capabilities(): Capabilities;
  accounts(c: Credentials): Promise<BrokerAccount[]>;
  symbols(c: Credentials, account: string): Promise<string[]>;
  stats(c: Credentials, account: string): Promise<AccountStats>;
  positions(c: Credentials, account: string): Promise<Position[]>;
  pendingOrders(c: Credentials, account: string): Promise<PendingOrder[]>;
  deals(c: Credentials, account: string, from: IsoTime, to: IsoTime): Promise<Deal[]>;
  closePosition(c: Credentials, account: string, positionId: Id): Promise<void>;
  cancelOrder(c: Credentials, account: string, orderId: Id): Promise<void>;
  emergencyStop(c: Credentials, account: string): Promise<EmergencyStopResult>;
  algoMetadata(algoPath: string): Promise<AlgoMetadata>;
  /** File extensions of the algos it reads, e.g. `algo`; the first one names stored algo files. */
  algoFormats(): string[];
  /**
   * Version of what `algoMetadata` reads. Bump it when the reader learns more (a new field, a fixed type): the server
   * then reads stored algos again once at start, instead of the user re-uploading them. Missing means 0.
   */
  readonly algoMetadataVersion?: number;
  /** How to run an algo on an account; missing when this broker cannot run bots itself. */
  launch?(input: LaunchInput): Promise<Launch>;
  /**
   * The files of `launch` that hold the login's secret (e.g. a password file). When a stored secret changes, the core
   * writes them into the existing instances, so their next start does not log in with the old one. Missing when
   * `launch` puts no secret in a file.
   */
  credentialFiles?(credentials: Credentials): InstanceFile[];
  /**
   * The pinned image new instances and the adapter's own tools run on, for a platform that ships as an image; missing
   * otherwise. Its repository is fixed by the adapter's settings; `useImage` switches the version.
   */
  image?(): string;
  /** Runs new instances (without `LaunchInput.image`) and the adapter's own tools on `image` from now on. */
  useImage?(image: string): void;
  /** Timeframes an instance can run on (e.g. `m5`, `h1`); without it the period is free text. */
  periods?(): string[];
  /** The period a new instance is set up with, one of `periods()`. */
  readonly defaultPeriod?: string;
  /** Recognises platform events in a line an instance logged, e.g. a lost broker connection. */
  logEvent?(text: string): LogEvent | undefined;
  /** Hides secrets the platform prints in an instance's log, e.g. a licence key among the parameters at start. */
  redactLog?(text: string): string;
  /**
   * When a symbol can be traded on an account, by the broker's weekly schedule. Missing when the broker cannot tell;
   * the server asks at most once a day per account and symbol.
   */
  marketHours?(c: Credentials, account: string, symbol: string): Promise<MarketHours>;
  /**
   * Bars of a symbol in a period, oldest first, those opening from `from` to `to`; the bar still open may be left
   * out. Missing when the broker cannot tell; then `periodSeconds` is missing too. A chart needs `periods()` as well: the periods it can use. Asked only when a chart is opened, never on a hot path.
   */
  candles?(
    c: Credentials,
    account: string,
    symbol: string,
    period: string,
    from: IsoTime,
    to: IsoTime,
  ): Promise<Candle[]>;
  /**
   * How long a bar of a period is, in seconds; undefined for one not based on time (ticks, renko, Heikin-Ashi). A
   * calendar month is 30 days (2,592,000).
   */
  periodSeconds?(period: string): number | undefined;
  /** Releases long-lived resources (sessions, processes) on shutdown. */
  dispose?(): Promise<void>;
  /** Hands over where to report the adapter's own work (logins, sessions) for debugging. */
  useLog?(log: AdapterLog): void;
}

/**
 * Details of an adapter's own work, e.g. why a session was replaced. Never credentials or secrets. `level` defaults to
 * debug; info and warn are for what an operator should see without debugging (sessions started and ended, timeouts).
 */
export type AdapterLog = (details: Record<string, unknown>, message: string, level?: AdapterLogLevel) => void;

export type AdapterLogLevel = "debug" | "info" | "warn";

/** Reads and writes the parameter files of a trading platform (e.g. `.cbotset`). */
export interface ConfigAdapter {
  readonly id: string;
  /** File extensions without dot, e.g. `cbotset`; the first one is used for downloads. */
  formats(): string[];
  /** A file uploaded for an algo. A file that is not in the format at all: `invalid_input`. */
  parse(content: Uint8Array, schema: ParameterSchema[]): ParameterFile;
  /** The file for a configuration, e.g. to open it in the platform or to back it up. */
  serialize(values: ParameterValues, schema: ParameterSchema[], chart: { symbol: string; period: string }): Uint8Array;
  validate(values: ParameterValues, schema: ParameterSchema[], options?: ValidateOptions): ValidationResult;
  exportOptimization?(values: ParameterValues, ranges: Record<string, OptimizationRange>): Promise<string>;
}

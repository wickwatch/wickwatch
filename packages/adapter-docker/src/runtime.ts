import { randomBytes } from "node:crypto";
import type { StatsFs } from "node:fs";
import { readFile, statfs } from "node:fs/promises";
import { dirname } from "node:path";
import { availableParallelism, freemem, loadavg, totalmem } from "node:os";
import {
  AdapterError,
  DEFAULT_LABEL_PREFIX,
  labelKey,
  type AdapterLog,
  type HostStatus,
  type InstanceFile,
  type InstanceSpec,
  type InstanceStatus,
  type LogLine,
  type LogOptions,
  type RuntimeAdapter,
  type RuntimeInstance,
  type RuntimeSettingDifference,
  type ToolProcess,
  type ToolSpec,
  type UpdateOptions,
  settle,
} from "@wickwatch/core";
import {
  createDockerClient,
  type ContainerDetails,
  type ContainerHandle,
  type CreateRequest,
  type DockerClient,
} from "./client";
import { demux, splitLines, toLogLine } from "./logs";
import { tarFiles } from "./tar";

export interface DockerRuntimeOptions {
  /** e.g. tcp://socket-proxy:2375; defaults to the local socket. */
  dockerHost?: string;
  labelPrefix?: string;
  /** Directory whose file system is reported as disk usage (the data directory). */
  diskPath?: string;
  client?: DockerClient;
  now?: () => Date;
  /** Restart policy of created containers; `on-failure` keeps a bot stopped that stopped itself. */
  restartPolicy?: CreateRequest["restartPolicy"];
  /** Seconds a bot gets to shut down cleanly on stop. */
  stopTimeoutSeconds?: number;
  /** Memory limit of created containers in bytes; the kernel ends a bot above it (shown as crashed). */
  memoryLimitBytes?: number;
}

/** Container names Docker accepts; the core's instance names are a subset. */
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

const slug = (text: string) => text.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** A valid hostname label: letters, digits and hyphens, at most 63 characters, no hyphen at either end. */
function hostname(text: string): string {
  return slug(text).slice(0, 63).replace(/-+$/, "").toLowerCase() || "wickwatch";
}

const MAX_TAIL = 1000;
/** How long the exit code of a tool may lag behind the end of its output, and the other way round. */
const TOOL_END_GRACE_MS = 1000;
/** Exit codes after SIGINT, SIGKILL, SIGTERM: a deliberate stop, not a crash. */
const STOP_EXIT_CODES = new Set([130, 137, 143]);

/**
 * Runtime adapter for Docker. Instances are containers carrying the label `<prefix>.instance`;
 * containers without it are invisible, so the API can never act on unrelated containers.
 */
export class DockerRuntimeAdapter implements RuntimeAdapter {
  readonly id = "docker";
  private readonly client: DockerClient;
  private readonly instanceLabel: string;
  private readonly managedLabel: string;
  private readonly toolLabel: string;
  private readonly labelPrefix: string;
  private orphansFound: Promise<void> | undefined;
  /** Ids of tools to end (orphans, failed kills); ended before the next tool starts. */
  private readonly unkilled = new Map<string, number>();
  /** Tools this run started and that still run: never orphans, also when the list is taken again. */
  private readonly ownTools = new Set<string>();
  private log: AdapterLog = () => undefined;
  private readonly diskPath: string;
  private readonly now: () => Date;
  private readonly restartPolicy: CreateRequest["restartPolicy"];
  private readonly stopTimeout: number;
  private readonly memoryLimit: number | undefined;

  constructor(options: DockerRuntimeOptions = {}) {
    this.client = options.client ?? createDockerClient(options.dockerHost);
    this.instanceLabel = labelKey(options.labelPrefix ?? DEFAULT_LABEL_PREFIX, "instance");
    this.managedLabel = labelKey(options.labelPrefix ?? DEFAULT_LABEL_PREFIX, "managed");
    this.toolLabel = labelKey(options.labelPrefix ?? DEFAULT_LABEL_PREFIX, "tool");
    this.labelPrefix = options.labelPrefix ?? DEFAULT_LABEL_PREFIX;
    this.restartPolicy = options.restartPolicy ?? "on-failure";
    this.stopTimeout = options.stopTimeoutSeconds ?? 30;
    this.memoryLimit = options.memoryLimitBytes;
    this.diskPath = options.diskPath ?? process.cwd();
    this.now = options.now ?? (() => new Date());
  }

  async list(): Promise<RuntimeInstance[]> {
    const summaries = await call(() => this.client.listByLabel(this.instanceLabel));
    const details = await Promise.all(
      summaries.map((s) => call(() => this.client.container(s.Id).inspect()).catch(() => undefined)),
    );
    return details
      .filter((d): d is ContainerDetails => d !== undefined)
      .map((d) => this.toInstance(d))
      .sort((a, b) => a.ref.localeCompare(b.ref));
  }

  async create(spec: InstanceSpec): Promise<RuntimeInstance> {
    this.check(spec);
    await this.ensureImage(spec.image);
    await this.build(spec, spec.name);
    return this.toInstance(await call(() => this.client.container(spec.name).inspect()));
  }

  /**
   * Builds the replacement under a temporary name first, so a failure leaves the old container alone;
   * then swaps them. A running instance is started again with the new spec.
   */
  async update(ref: string, spec: InstanceSpec, opts: UpdateOptions = {}): Promise<RuntimeInstance> {
    this.check(spec);
    if (spec.name !== ref) throw new AdapterError("invalid_input", "An instance cannot be renamed");
    const { handle, details } = await this.owned(ref);
    // Only a container that runs (or is being restarted) runs again; a crashed one ("error") stays down, so applying a
    // fixed configuration does not start the bot by itself.
    const wasRunning = details.State.Restarting || details.State.Status === "running";
    await this.ensureImage(spec.image);
    const next = `${ref}-next-${String(this.now().getTime())}`;
    await this.build(spec, next);
    const replacement = this.client.container(next);
    try {
      await callIdempotent(() => handle.stop());
      // The log goes with the container.
      await opts.beforeRemove?.();
      await call(() => handle.remove());
    } catch (error) {
      await replacement.remove().catch(() => undefined);
      throw mapError(error);
    }
    await call(() => replacement.rename(ref));
    const created = this.client.container(ref);
    if (wasRunning) await callIdempotent(() => created.start());
    return this.toInstance(await call(() => created.inspect()));
  }

  async remove(ref: string): Promise<void> {
    const { handle } = await this.owned(ref);
    await callIdempotent(() => handle.stop());
    await call(() => handle.remove());
  }

  async start(ref: string): Promise<void> {
    const { handle } = await this.managed(ref);
    await callIdempotent(() => handle.start());
  }

  async stop(ref: string): Promise<void> {
    const { handle } = await this.managed(ref);
    await callIdempotent(() => handle.stop());
  }

  async restart(ref: string): Promise<void> {
    const { handle } = await this.managed(ref);
    await call(() => handle.restart());
  }

  async *logs(ref: string, opts: LogOptions = {}): AsyncIterable<LogLine> {
    const { handle, details } = await this.managed(ref);
    const request = {
      ...(opts.tail === "all" ? {} : { tail: Math.min(opts.tail ?? 100, MAX_TAIL) }),
      follow: opts.follow ?? false,
      ...(opts.since ? { since: Math.floor(Date.parse(opts.since) / 1000) } : {}),
    };
    if (opts.signal?.aborted) return;

    const output = await call(() => handle.logs(request));
    if (Buffer.isBuffer(output)) {
      const chunks = toIterable([output]);
      for await (const raw of splitLines(details.Config.Tty ? chunks : demux(chunks))) {
        if (raw) yield toLogLine(raw, this.now);
      }
      return;
    }

    const stream = output as NodeJS.ReadableStream & { destroy?: () => void };
    const stop = () => stream.destroy?.();
    opts.signal?.addEventListener("abort", stop, { once: true });
    try {
      // Aborted while the logs request was on its way: the listener came too late to fire.
      if (opts.signal?.aborted) return;
      const chunks = stream as AsyncIterable<Buffer>;
      for await (const raw of splitLines(details.Config.Tty ? chunks : demux(chunks))) {
        if (raw) yield toLogLine(raw, this.now);
      }
    } catch (error) {
      // Destroying the stream on abort ends the iteration with a premature-close error.
      if (!opts.signal?.aborted) throw mapError(error);
    } finally {
      opts.signal?.removeEventListener("abort", stop);
      stop();
    }
  }

  /** Load, memory and disk of the machine wickwatch runs on; NTP state is not visible from here. */
  async hostStatus(): Promise<HostStatus> {
    const memTotal = totalmem();
    const fs = await statfsNearest(this.diskPath);
    const diskTotal = fs.blocks * fs.bsize;
    return {
      cpu: Math.min(1, Math.round(((loadavg()[0] ?? 0) / availableParallelism()) * 1000) / 1000),
      memUsed: memTotal - ((await memAvailable()) ?? freemem()),
      memTotal,
      diskUsed: diskTotal - fs.bfree * fs.bsize,
      diskTotal,
    };
  }

  /**
   * A throwaway container with open stdin that removes itself when the tool ends. It carries
   * `<prefix>.tool`, not `<prefix>.instance`, so it never shows up as an instance.
   */
  useLog(log: AdapterLog): void {
    this.log = log;
  }

  async runTool(spec: ToolSpec): Promise<ToolProcess> {
    checkPinned(spec.image);
    await this.ensureImage(spec.image);
    // Tools of an earlier run (e.g. shell sessions when wickwatch was killed) are ended once.
    // Listed once only, unless the list failed; tools this run started are left out.
    this.orphansFound ??= this.findOrphans();
    await this.orphansFound;
    // Bounded: a kill Docker never answers must not hold up every tool start.
    await settle(this.killUnkilled(), KILL_RETRY_MS);

    const id = await call(() =>
      this.client.createTool({
        name: this.toolName(spec.purpose),
        hostname: this.toolHostname(spec.purpose),
        image: spec.image,
        command: spec.command,
        labels: { [this.toolLabel]: "true" },
      }),
    );
    const handle = this.client.container(id);
    this.ownTools.add(id);
    let stream: NodeJS.ReadWriteStream;
    let exited: Promise<number>;
    try {
      if (spec.files.length) await handle.putArchive(tarFiles(spec.files), "/");
      stream = await handle.attach();
      exited = handle.wait();
      await handle.start();
    } catch (error) {
      this.ownTools.delete(id);
      await handle.remove().catch(() => undefined);
      throw mapError(error);
    }

    // Output that arrives before the first listener is kept for it.
    const listeners: ((text: string) => void)[] = [];
    const early: string[] = [];
    const drained = (async () => {
      for await (const chunk of demux(stream as AsyncIterable<Buffer>)) {
        const text = chunk.toString();
        if (listeners.length) for (const listener of listeners) listener(text);
        else early.push(text);
      }
    })().catch(() => undefined);
    // Either the exit code or the end of the output ends the tool: behind a proxy that drops idle
    // connections (docker-socket-proxy after 10 minutes) the wait for the exit is lost without an error.
    const exit = (async (): Promise<number | null> => {
      const exitedFirst = await Promise.race([
        exited.then(
          (code) => ({ code }),
          () => ({ code: undefined }),
        ),
        drained.then(() => undefined),
      ]);
      let code: number | undefined;
      if (exitedFirst) {
        await settle(drained, TOOL_END_GRACE_MS);
        code = exitedFirst.code;
      } else {
        code = await settle(exited, TOOL_END_GRACE_MS);
      }
      if (code !== undefined) return code;
      // Without an exit code the tool may still run (e.g. only the connection broke): it is ended to be sure.
      // If Docker cannot be reached (e.g. it is restarting with live-restore), the next tool start tries again;
      // otherwise the old shell session would stay logged in next to its replacement.
      await handle.kill().catch((error: unknown) => {
        this.queueKill(id, error);
      });
      return null;
    })().finally(() => this.ownTools.delete(id));
    return {
      write: (text) => void stream.write(text),
      onOutput: (listener) => {
        listeners.push(listener);
        for (const text of early.splice(0)) listener(text);
      },
      exit,
      kill: () =>
        void handle.kill().catch((error: unknown) => {
          this.queueKill(id, error);
        }),
    };
  }

  /** `<prefix>-<purpose>-<random>`: readable in `docker ps`, unique while a replaced tool is still being removed. */
  private toolName(purpose = "tool"): string {
    return `${this.toolBase(purpose).slice(0, 120)}-${randomBytes(3).toString("hex")}`;
  }

  /**
   * `<prefix>-<purpose>` without the random part: Docker would otherwise use the container id, and the cTrader
   * login lists every new hostname as another session.
   */
  private toolHostname(purpose = "tool"): string {
    return hostname(this.toolBase(purpose));
  }

  private toolBase(purpose: string): string {
    return `${slug(this.labelPrefix) || "tool"}-${slug(purpose) || "tool"}`;
  }

  /**
   * Queues a tool whose kill failed for killUnkilled, unless Docker reports it as gone or stopped (404/409).
   * Only refusals count (other 4xx, e.g. 403 from the proxy): after KILL_ATTEMPTS of them the tool is given up
   * and reported, so it is not sent before every tool start for the rest of the run. While Docker cannot be reached
   * (5xx, no connection) it is tried again without limit: a restart must not use the attempts up.
   */
  private queueKill(id: string, error?: unknown): void {
    const status = error === undefined ? undefined : statusCode(error);
    if (status === 404 || status === 409) {
      this.unkilled.delete(id);
      return;
    }
    const refused = status !== undefined && status >= 400 && status < 500;
    const attempts = (this.unkilled.get(id) ?? 0) + (refused ? 1 : 0);
    if (attempts < KILL_ATTEMPTS) {
      this.unkilled.set(id, attempts);
      return;
    }
    this.unkilled.delete(id);
    this.log({ container: id, status }, "Docker keeps refusing to end a tool; it may still run");
  }

  /** Ends tools whose kill failed earlier. */
  private async killUnkilled(): Promise<void> {
    await Promise.all(
      [...this.unkilled.keys()].map((id) =>
        this.client
          .container(id)
          .kill()
          .then(
            () => this.unkilled.delete(id),
            (error: unknown) => {
              this.queueKill(id, error);
            },
          ),
      ),
    );
  }

  /** Queues the tools of an earlier run for killUnkilled; a failed list is taken again at the next start. */
  private async findOrphans(): Promise<void> {
    let orphans: { Id: string }[];
    try {
      orphans = await call(() => this.client.listByLabel(this.toolLabel));
    } catch {
      this.orphansFound = undefined;
      return;
    }
    for (const o of orphans) if (!this.ownTools.has(o.Id)) this.queueKill(o.Id);
  }

  private check(spec: InstanceSpec): void {
    if (!CONTAINER_NAME.test(spec.name)) throw new AdapterError("invalid_input", `Invalid instance name ${spec.name}`);
    checkPinned(spec.image);
  }

  /** Copies the files into the container; a running one keeps running and reads them at its next start. */
  async writeFiles(ref: string, files: InstanceFile[]): Promise<void> {
    const { handle } = await this.owned(ref);
    if (files.length) await call(() => handle.putArchive(tarFiles(files), "/"));
  }

  async prepareImage(image: string): Promise<void> {
    checkPinned(image);
    await this.ensureImage(image);
  }

  private async ensureImage(image: string): Promise<void> {
    if (!(await call(() => this.client.hasImage(image)))) await call(() => this.client.pull(image));
  }

  /** Creates the container and copies the files in; removes it again if that fails. */
  private async build(spec: InstanceSpec, name: string): Promise<void> {
    const labels = { ...spec.labels, [this.instanceLabel]: spec.labels[this.instanceLabel] ?? spec.name };
    labels[this.managedLabel] = "true";
    await call(() =>
      this.client.create({
        name,
        image: spec.image,
        command: spec.command,
        labels,
        // The instance's name, not `name`: a replacement is built under a temporary one.
        hostname: hostname(spec.name),
        restartPolicy: this.restartPolicy,
        stopTimeout: this.stopTimeout,
        ...(this.memoryLimit ? { memoryBytes: this.memoryLimit } : {}),
      }),
    );
    if (!spec.files.length) return;
    const handle = this.client.container(name);
    try {
      await handle.putArchive(tarFiles(spec.files), "/");
    } catch (error) {
      await handle.remove().catch(() => undefined);
      throw mapError(error);
    }
  }

  private toInstance(d: ContainerDetails): RuntimeInstance {
    const instance = toRuntimeInstance(d);
    const settingDifferences = this.settingDifferences(d);
    return settingDifferences.length ? { ...instance, settingDifferences } : instance;
  }

  /** What `update` would change besides the spec; only for containers it may replace. */
  private settingDifferences(d: ContainerDetails): RuntimeSettingDifference[] {
    const host = d.HostConfig;
    if (!host || d.Config.Labels?.[this.managedLabel] !== "true") return [];
    const differences: RuntimeSettingDifference[] = [];
    const memory = host.Memory ?? 0;
    const swap = host.MemorySwap ?? 0;
    const wanted = this.memoryLimit ?? 0;
    // A host without memory cgroups (or without swap accounting) drops the limit (or its swap part) and leaves
    // MemorySwap at -1: creating it again would change nothing, so that is no difference.
    const dropped = memory === 0 && swap === -1;
    const swapDiffers = wanted > 0 && swap !== -1 && swap !== wanted;
    if (!dropped && (memory !== wanted || swapDiffers)) {
      differences.push({
        setting: "memory_limit",
        ...(memory ? { current: memory } : {}),
        ...(wanted ? { wanted } : {}),
      });
    }
    if (host.RestartPolicy && (host.RestartPolicy.Name || "no") !== this.restartPolicy) {
      differences.push({ setting: "restart_policy" });
    }
    return differences;
  }

  /** Only containers wickwatch created may be replaced or removed. */
  private async owned(ref: string): Promise<{ handle: ContainerHandle; details: ContainerDetails }> {
    const found = await this.managed(ref);
    if (found.details.Config.Labels?.[this.managedLabel] !== "true") {
      throw new AdapterError("invalid_input", `Container ${ref} is not managed by wickwatch`);
    }
    return found;
  }

  private async managed(ref: string): Promise<{ handle: ContainerHandle; details: ContainerDetails }> {
    const handle = this.client.container(ref);
    const details = await call(() => handle.inspect());
    if (details.Config.Labels?.[this.instanceLabel] === undefined) {
      throw new AdapterError("not_found", `Container ${ref} is not a wickwatch instance`);
    }
    return { handle, details };
  }
}

/** A tag or digest in the last path segment (a registry port is not a tag), and not `latest`. */
export function isPinnedImage(image: string): boolean {
  return /[:@]/.test(image.split("/").pop() ?? "") && !image.endsWith(":latest");
}

function checkPinned(image: string): void {
  if (!isPinnedImage(image)) {
    throw new AdapterError("invalid_input", `Image ${image} must be pinned to a version`);
  }
}

function toRuntimeInstance(d: ContainerDetails): RuntimeInstance {
  const status = toStatus(d.State);
  return {
    ref: d.Name.replace(/^\//, ""),
    labels: { ...d.Config.Labels },
    status,
    restartCount: d.RestartCount,
    image: d.Config.Image,
    ...(status === "running" && Date.parse(d.State.StartedAt) > 0
      ? { startedAt: new Date(d.State.StartedAt).toISOString() }
      : {}),
    // A dead container ended too (it did not exit cleanly): it has an exit code, so it does not count as running.
    ...(d.State.Status === "exited" || d.State.Status === "dead" ? { exitCode: d.State.ExitCode } : {}),
  };
}

export function toStatus(state: ContainerDetails["State"]): InstanceStatus {
  if (state.Restarting || state.Status === "restarting") return "restarting";
  switch (state.Status) {
    case "running":
      return state.Health?.Status === "unhealthy" ? "error" : "running";
    case "created":
    case "paused":
      return "stopped";
    case "exited":
      // 137 is also the exit code of a container the kernel killed for memory: that one crashed.
      if (state.OOMKilled) return "error";
      return state.ExitCode === 0 || STOP_EXIT_CODES.has(state.ExitCode) ? "stopped" : "error";
    case "dead":
      return "error";
    default:
      return "unknown";
  }
}

/** statfs of the path, or of its nearest existing parent (the data directory may not exist yet). */
async function statfsNearest(path: string): Promise<StatsFs> {
  try {
    return await statfs(path);
  } catch (error) {
    const parent = dirname(path);
    if (parent === path) throw error;
    return statfsNearest(parent);
  }
}

/** MemAvailable from /proc/meminfo (Linux); freemem() alone ignores reclaimable cache. */
async function memAvailable(): Promise<number | undefined> {
  try {
    const match = /^MemAvailable:\s+(\d+) kB/m.exec(await readFile("/proc/meminfo", "utf8"));
    return match?.[1] ? Number(match[1]) * 1024 : undefined;
  } catch {
    return undefined;
  }
}

async function* toIterable<T>(items: T[]): AsyncGenerator<T> {
  yield* items;
}

const KILL_RETRY_MS = 5_000;
/** Failed kills after which a tool is given up. */
const KILL_ATTEMPTS = 5;

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw mapError(error);
  }
}

/** Like call(), but a 304 ("already started/stopped") counts as success. */
async function callIdempotent(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    if (statusCode(error) !== 304) throw mapError(error);
  }
}

function statusCode(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "statusCode" in error ? Number(error.statusCode) : undefined;
}

export function mapError(error: unknown): AdapterError {
  if (error instanceof AdapterError) return error;
  const status = statusCode(error);
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  const message = error instanceof Error ? error.message : String(error);
  if (status === 404) return new AdapterError("not_found", message, { cause: error });
  if (status === 409) return new AdapterError("invalid_input", message, { cause: error });
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") return new AdapterError("timeout", message, { cause: error });
  // 403 comes from docker-socket-proxy when an endpoint is not enabled.
  return new AdapterError("unavailable", message, { cause: error });
}

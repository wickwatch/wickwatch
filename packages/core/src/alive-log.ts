import { isObject } from "./json";
import { marketOpenSince, marketState } from "./market-hours";
import type { Alert, InstanceSummary } from "./schemas";

/** Prefix of a bot's sign of life in its log, see docs/BOT-CONTRACT.md. */
export const ALIVE_LOG_PREFIX = "WW-ALIVE";
/** Longest `every` taken seriously: a week. */
const MAX_EVERY = 7 * 24 * 3600;
/** An instance is silent after two missed signs of life and this long on top. */
const SILENCE_GRACE_MS = 5 * 60_000;

/** The seconds until the next sign of life at the latest, from a `WW-ALIVE {...}` line; undefined for any other line. */
export function parseAliveLine(text: string): number | undefined {
  const start = text.indexOf(`${ALIVE_LOG_PREFIX} {`);
  if (start === -1) return undefined;
  try {
    const payload: unknown = JSON.parse(text.slice(start + ALIVE_LOG_PREFIX.length + 1));
    const every = isObject(payload) ? payload.every : undefined;
    return typeof every === "number" && every > 0 && every <= MAX_EVERY ? every : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Since when the bot of a running instance gives no sign of life although it should; undefined while all is well or
 * nothing can be said: it never gave one, its broker connection is lost (which has its own alert), or its market is
 * closed or its hours are unknown. While the market is closed or the connection is lost there are no signs of life,
 * so the time counts from its opening or return.
 */
export function silentSince(
  instance: Pick<InstanceSummary, "status" | "alive" | "connectionLostSince" | "connectionRestoredAt" | "marketHours">,
  now: Date,
): string | undefined {
  const { alive, marketHours } = instance;
  if (instance.status !== "running" || !alive || instance.connectionLostSince || !marketHours) return undefined;
  if (!marketState(marketHours, now).open) return undefined;
  const opened = marketOpenSince(marketHours, now)?.getTime() ?? 0;
  const reconnected = instance.connectionRestoredAt ? Date.parse(instance.connectionRestoredAt) : 0;
  const since = Math.max(Date.parse(alive.at), opened, reconnected);
  if (now.getTime() - since <= 2 * alive.every * 1000 + SILENCE_GRACE_MS) return undefined;
  return new Date(since).toISOString();
}

/**
 * The instances with `silentSince` where it applies; they need their market hours attached. `unwatched` are the runtime
 * refs of those whose silence is of no interest (SilenceSettings `off`).
 */
export function markSilent<T extends InstanceSummary>(instances: T[], now: Date, unwatched?: ReadonlySet<string>): T[] {
  return instances.map((instance) => {
    if (unwatched?.has(instance.ref)) return instance;
    const since = silentSince(instance, now);
    return since ? { ...instance, silentSince: since } : instance;
  });
}

export function silenceAlerts(instances: InstanceSummary[]): Alert[] {
  return instances.flatMap((i): Alert[] =>
    i.silentSince
      ? [{ level: "error", code: "instance_silent", subject: i.name, params: { since: i.silentSince } }]
      : [],
  );
}

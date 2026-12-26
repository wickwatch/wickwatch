// Input rules shared by the server and the dashboard. Dependency-free, so the SPA can import them at runtime
// (`@wickwatch/core/rules`) without pulling in the rest of the core.

import type { LogRule } from "./schemas/algo";
import type { RuleId } from "./schemas/challenge";
import type { Alert } from "./schemas/overview";
import type { InstanceStatus, LogFilter, LogLine } from "./schemas/runtime";
import type { InstancePause } from "./schemas/schedule";
import type { AdapterErrorCode } from "./errors";

export { ATTRIBUTION_MODES } from "./attribution";
export { DEFAULT_LABEL_PREFIX } from "./labels";

/** The broker failed for the account; `paused` means it was not asked on purpose (a pause), which is no failure. */
export const accountFailed = <T extends { error?: AdapterErrorCode | undefined }>(
  account: T,
): account is T & { error: AdapterErrorCode } => account.error !== undefined && account.error !== "paused";

/** Shortest password accepted for a login. */
export const MIN_PASSWORD_LENGTH = 12;

/** Lifetimes offered for a new API token, in days; the server accepts any number up to the last one. */
export const API_TOKEN_EXPIRY_DAYS = [1, 7, 30, 90, 365] as const;

/**
 * Instance names: lower case, digits and dashes, usable as a container name and host name. Also the default order
 * label. Use `.source` where a JSON Schema pattern is needed.
 */
export const INSTANCE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Algo names and versions end up in folder names and paths; keep them to safe characters. */
export const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * A version at the end of an algo or file name: a "v" with a number ("Bot-v4.11", "Bot v4") or a dotted number after a
 * separator ("Bot_2.0"). A plain trailing number ("NAS_100") belongs to the name.
 */
const VERSION_SUFFIX = /(?:[\s._-]*v(\d+(?:\.\d+)*)|[\s_-]+(\d+(?:\.\d+)+))$/i;

/**
 * The version an algo carries in its name, e.g. "v4.2" for "Sample-Bot-v4.2"; bots that name each release
 * differently would otherwise look like new algos.
 */
export function nameVersion(name: string): string | undefined {
  const match = VERSION_SUFFIX.exec(name.trim());
  return match ? `v${match[1] ?? match[2] ?? ""}` : undefined;
}

/**
 * What stays of an algo or file name without its version, extension, case and separators: "Sample Bot v4.2.algo"
 * and "Sample-Bot-v4.11" are the same algo.
 */
export function algoFamilyKey(name: string, extensions: readonly string[] = []): string {
  let base = name.trim();
  for (const ext of extensions)
    if (base.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) base = base.slice(0, -ext.length - 1);
  return base
    .replace(VERSION_SUFFIX, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** An algo name without its version, for display: "Sample-Bot" for "Sample-Bot-v4.2". */
export const algoBaseName = (name: string): string => name.trim().replace(VERSION_SUFFIX, "") || name;

/**
 * Challenge rules reported by an alert of their own (the days without a trade): they get no bar on the account and no
 * line in the daily summary, and do not make the challenge "near a limit". A breach still counts like any other.
 */
export const isAlertOnlyRule = (id: RuleId): boolean => id === "inactivity";

/** Running, or about to run again: counts as meant to run. */
export const isUp = (status: InstanceStatus | undefined): boolean => status === "running" || status === "restarting";

/** A schedule's pause shows only while the instance is not up: one started by hand during the pause just runs. */
export const shownPause = (status: InstanceStatus, pause: InstancePause | undefined): InstancePause | undefined =>
  isUp(status) ? undefined : pause;

/** Whether a log filter keeps a line: problems are warnings and errors, setups the lines with setup features. */
export const keepsLogLine = (line: Pick<LogLine, "level" | "setup">, filter: LogFilter): boolean =>
  filter === "problems" ? line.level === "warn" || line.level === "error" : filter === "setups" ? !!line.setup : true;

/**
 * Tests a log line against a log rule's pattern or its recovery pattern: contained text in any case, or a regular
 * expression (case-insensitive too). Throws for a regular expression that does not compile.
 */
export function logRuleMatchers(rule: Pick<LogRule, "pattern" | "regex" | "recoveryPattern">): {
  matches: (text: string) => boolean;
  recovers: (text: string) => boolean;
} {
  const matcher = (pattern: string | undefined): ((text: string) => boolean) => {
    if (pattern === undefined) return () => false;
    if (rule.regex) {
      const expression = new RegExp(pattern, "i");
      return (text) => expression.test(text);
    }
    const needle = pattern.toLowerCase();
    return (text) => text.toLowerCase().includes(needle);
  };
  return { matches: matcher(rule.pattern), recovers: matcher(rule.recoveryPattern) };
}

/**
 * An image reference split into repository and tag: `ghcr.io/org/app:1.2.3` → `ghcr.io/org/app` and `1.2.3`. A
 * reference by digest (`…@sha256:…`) or without a tag has no tag. A port in the registry host is no tag.
 */
export function splitImage(image: string): { repository: string; tag?: string } {
  const at = image.indexOf("@");
  if (at >= 0) return { repository: image.slice(0, at) };
  const colon = image.lastIndexOf(":");
  if (colon < 0 || colon < image.lastIndexOf("/")) return { repository: image };
  return { repository: image.slice(0, colon), tag: image.slice(colon + 1) };
}

/** A stable version tag as numbers: `5.10.6` or `v0.8.7`; undefined for others, e.g. `5.10.5-alpha` or `latest`. */
export function stableVersion(tag: string): number[] | undefined {
  const match = /^v?(\d+(?:\.\d+){0,3})$/.exec(tag);
  return match?.[1]?.split(".").map(Number);
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The stable version tags among `tags`, newest first. */
export function stableVersions(tags: readonly string[]): string[] {
  return tags
    .flatMap((tag) => {
      const version = stableVersion(tag);
      return version ? [{ tag, version }] : [];
    })
    .sort((a, b) => compareVersions(b.version, a.version))
    .map((v) => v.tag);
}

/** The newest stable tag among `tags` if it is newer than `current`; undefined when `current` is no stable version. */
export function newerVersion(current: string, tags: readonly string[]): string | undefined {
  const own = stableVersion(current);
  const [latest] = stableVersions(tags);
  const version = latest === undefined ? undefined : stableVersion(latest);
  return own && version && compareVersions(version, own) > 0 ? latest : undefined;
}

/**
 * wickwatch's container runs the saved configuration version, but with other runtime settings than it would get now:
 * deploying it again changes nothing but the settings ("apply to all").
 */
export const onlySettingsDiffer = (instance: {
  config: { version: number };
  deployment?: { managed: boolean; configVersion?: number; settingDifferences?: readonly unknown[] };
}): boolean =>
  instance.deployment?.managed === true &&
  instance.deployment.configVersion === instance.config.version &&
  (instance.deployment.settingDifferences?.length ?? 0) > 0;

/** wickwatch's container runs the saved configuration version with the settings it would get now: nothing to apply. */
export const isUpToDate = (instance: Parameters<typeof onlySettingsDiffer>[0]): boolean =>
  instance.deployment?.managed === true &&
  instance.deployment.configVersion === instance.config.version &&
  !instance.deployment.settingDifferences?.length;

/** A calendar month as the statistics name it, e.g. "2026-12". */
export const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A calendar day, e.g. "2026-12-03". */
export const DAY_KEY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Whether it is a day that exists: not 31 February. */
export function isDay(key: string): boolean {
  const [year = 0, month = 1, day = 1] = key.split("-").map(Number);
  return DAY_KEY.test(key) && new Date(Date.UTC(year, month - 1, day)).getUTCDate() === day;
}

/** The i18n key of an alert's text under `alert`: the open risk has another one when it is not known of all positions. */
export const alertMessageKey = ({ code, params }: Pick<Alert, "code" | "params">): string =>
  code === "account_open_risk" && params["unknown"] ? "account_open_risk_partial" : code;

/** Limits of the markets: the length of a name, and how many symbols can have one, over all markets together. */
export const MARKETS = { name: 60, symbols: 1000 } as const;

/** A market's name as it is stored; empty if nothing is left. */
export const marketName = (raw: string): string => raw.normalize("NFC").replace(/\s+/g, " ").trim();

/** Names with the same key are the same market: "US indices" and "us indices". */
export const marketKey = (name: string): string => marketName(name).toLowerCase();

/** Limits of a journal entry (the note and tags of a trade). */
export const JOURNAL = { note: 5000, tags: 20, tag: 40 } as const;

/** A journal tag as it is stored: no commas, as they separate tags where they are typed; empty if nothing is left. */
export const tagName = (raw: string): string =>
  raw
    .normalize("NFC")
    .replace(/[\s,]+/g, " ")
    .trim();

/** Tags with the same key are the same tag: "News" and "news". */
export const tagKey = (name: string): string => tagName(name).toLowerCase();

/** Stands for "without a tag" where trades are grouped and filtered by tag: no tag can be named so, as none has a comma. */
export const UNTAGGED = ",";

/** The tags of a text or list, cleaned, each once in its first spelling. */
export function uniqueTags(raw: readonly string[]): string[] {
  const tags = new Map<string, string>();
  for (const name of raw.map(tagName)) if (name && !tags.has(tagKey(name))) tags.set(tagKey(name), name);
  return [...tags.values()];
}

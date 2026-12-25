import type { StatisticsDimension, StatisticsOption } from "@wickwatch/core";
import { JOURNAL, MONTH_KEY, tagKey, tagName, UNTAGGED } from "@wickwatch/core/rules";
import { computed, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { isNavigationFailure, NavigationFailureType, useRoute, useRouter, type LocationQuery } from "vue-router";
import { ApiError } from "../api";
import { accountLabel, formatDateTime, monthName, weekdayName } from "../format";

export const RANGES = [30, 90, 365, "all"] as const;
export type Range = (typeof RANGES)[number];
const DEFAULT_RANGE = 90;

export const DIMENSIONS = [
  "bot",
  "instance",
  "symbol",
  "account",
  "side",
  "month",
  "weekday",
  "hour",
  "tag",
] as const satisfies readonly StatisticsDimension[];
/** What trades are filtered by: the dimensions of the statistics and, in the journal, whether they have a note. */
export type FilterKind = StatisticsDimension | "withNote";
export const JOURNAL_KINDS = [...DIMENSIONS, "withNote"] as const satisfies readonly FilterKind[];
export type Filters = Partial<Record<FilterKind, string[]>>;

/** From Monday on, as keys; trades without a known opening time are "unknown" in both. */
const WEEKDAYS = ["1", "2", "3", "4", "5", "6", "0", "unknown"];
const HOURS = [...Array.from({ length: 24 }, (_, hour) => String(hour)), "unknown"];
/** The kinds with fixed keys. */
export const FIXED: Partial<Record<FilterKind, string[]>> = {
  side: ["buy", "sell"],
  weekday: WEEKDAYS,
  hour: HOURS,
  withNote: ["true", "false"],
};
/** Whether an address may name this key; the server refuses a month, tag or fixed key that cannot exist. */
const isKey = (kind: FilterKind, key: string) => {
  if (kind === "month") return MONTH_KEY.test(key);
  if (kind === "tag") return key === UNTAGGED || (tagName(key) !== "" && key.length <= JOURNAL.tag);
  return key !== "" && (FIXED[kind]?.includes(key) ?? true);
};
export const isTime = (kind: FilterKind) => kind === "month" || kind === "weekday" || kind === "hour";

interface Selection {
  days: Range;
  /** What else the page keeps in the address, as it is there. */
  extra: Record<string, string | undefined>;
  filters: Filters;
}

/** The address of a page with this selection; the default range and empty filters are left out. */
export const filterQuery = ({ days, filters }: Pick<Selection, "days" | "filters">) => ({
  ...(days === DEFAULT_RANGE ? {} : { days: String(days) }),
  ...Object.fromEntries(Object.entries(filters).filter(([, keys]) => keys.length)),
});

/**
 * Time range and filters of the page `name`, and what else it keeps by the names in `extras`. They are kept in the address, so they survive a reload and coming back,
 * and can be bookmarked.
 */
export function useTradeFilters(name: string, kinds: readonly FilterKind[], extras: readonly string[]) {
  const route = useRoute();
  const router = useRouter();
  function read(query: LocationQuery): Selection {
    const values = (key: string) => [query[key] ?? []].flat().filter((v) => v !== null);
    const keysOf = (kind: FilterKind) => {
      const keys = [...new Set(values(kind))];
      if (kind !== "tag") return keys;
      // The same tag in another spelling.
      return keys.filter((key, i) => keys.findIndex((other) => tagKey(other) === tagKey(key)) === i);
    };
    return {
      days: RANGES.find((r) => String(r) === values("days")[0]) ?? DEFAULT_RANGE,
      extra: Object.fromEntries(extras.map((key) => [key, values(key)[0]])),
      filters: Object.fromEntries(kinds.map((kind) => [kind, keysOf(kind).filter((key) => isKey(kind, key))])),
    };
  }
  const selection = shallowRef(read(route.query));
  watch(
    () => route.query,
    (query) => {
      // Not when leaving for another page.
      if (route.name === name) selection.value = read(query);
    },
  );
  function select(change: Partial<Selection>) {
    // At once, not only when the address has changed: the next click builds on it.
    selection.value = { ...selection.value, ...change };
    const extra = Object.entries(selection.value.extra).filter(([, value]) => value !== undefined);
    const query = { ...filterQuery(selection.value), ...Object.fromEntries(extra) };
    void router.replace({ query }).then((failure) => {
      // Refused to keep a note that is being typed: then the choice does not count either.
      if (isNavigationFailure(failure, NavigationFailureType.aborted)) selection.value = read(route.query);
    });
  }

  /** For months, weekdays and hours; all other times on the page are the browser's, too. */
  let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** Asks the server in the browser's time zone, or in UTC if the server does not know it: the page names the one used. */
  async function inTimeZone<T>(ask: (timeZone: string) => Promise<T>): Promise<T> {
    // Of this request: another one may switch to UTC meanwhile.
    const asked = timeZone;
    try {
      return await ask(asked);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "invalid_timezone") || asked === "UTC") throw e;
      timeZone = "UTC";
      return ask(timeZone);
    }
  }
  return {
    days: computed(() => selection.value.days),
    extra: computed(() => selection.value.extra),
    filters: computed(() => selection.value.filters),
    select,
    /** For a reset. */
    noFilters: read({}).filters,
    inTimeZone,
  };
}

/** The names of groups and filter values. */
export function useTradeLabels() {
  const { t, locale } = useI18n();
  /** `list` is what the item is shown among. */
  function labelOf(kind: FilterKind, item: StatisticsOption, list: readonly StatisticsOption[]): string {
    const { key, name, account } = item;
    if (kind === "side") return t(`trade.${key}`);
    if (kind === "withNote") return t(key === "true" ? "journal.withNote" : "journal.withoutNote");
    if (kind === "month") return monthName(locale.value, key);
    if (kind === "tag") return key === UNTAGGED ? t("statistics.untagged") : (name ?? key);
    if (isTime(kind)) {
      if (key === "unknown") return t("statistics.noOpening");
      if (kind === "weekday") return weekdayName(locale.value, Number(key));
      const clock = (minute: number) =>
        formatDateTime(locale.value, new Date(2026, 0, 1, Number(key), minute).toISOString(), "clock");
      return `${clock(0)}–${clock(59)}`;
    }
    if (name === undefined) return t("statistics.noInstance");
    // Those of the same name, e.g. an instance name used on two accounts, are told apart by the account.
    const twin = list.some((other) => other.key !== key && other.name === name);
    return account && (kind === "account" || twin) ? accountLabel({ displayName: name, number: account }) : name;
  }
  return { labelOf };
}

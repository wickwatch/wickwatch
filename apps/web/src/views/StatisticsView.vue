<script setup lang="ts">
import type { Statistics, StatisticsDimension, StatisticsOption, TradeGroup, TradeGroupStats } from "@wickwatch/core";
import { MONTH_KEY } from "@wickwatch/core/rules";
import { tradingDayKey } from "@wickwatch/core/trading-day";
import { computed, nextTick, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter, type LocationQuery, type RouteLocationRaw } from "vue-router";
import { api, ApiError, errorKey, saveBlob } from "../api";
import AppBanner from "../components/AppBanner.vue";
import AppIcon from "../components/AppIcon.vue";
import AppSpinner from "../components/AppSpinner.vue";
import FilterSelect from "../components/FilterSelect.vue";
import IconButton from "../components/IconButton.vue";
import SignedValue from "../components/SignedValue.vue";
import StatisticsHeatmap from "../components/StatisticsHeatmap.vue";
import { useAsyncAction } from "../composables/useAsyncAction";
import {
  accountLabel,
  formatDateTime,
  formatNumber,
  formatPercent,
  monthName,
  usesDecimalComma,
  weekdayName,
} from "../format";

/** Closed trades compared by bot, instance, symbol, account, direction, the month they closed in, or the weekday or hour they were opened in. */
const { t, locale } = useI18n();

const RANGES = [30, 90, 365, "all"] as const;
type Range = (typeof RANGES)[number];
const DEFAULT_RANGE = 90;
const DIMENSIONS = [
  "bot",
  "instance",
  "symbol",
  "account",
  "side",
  "month",
  "weekday",
  "hour",
] as const satisfies readonly StatisticsDimension[];
/** From Monday on, as keys; trades without a known opening time are "unknown" in both. */
const WEEKDAYS = ["1", "2", "3", "4", "5", "6", "0", "unknown"];
const HOURS = [...Array.from({ length: 24 }, (_, hour) => String(hour)), "unknown"];
/** The dimensions with fixed keys. */
const FIXED: Partial<Record<StatisticsDimension, string[]>> = { side: ["buy", "sell"], weekday: WEEKDAYS, hour: HOURS };
/** Whether an address may name this key; the server refuses a month or fixed key that does not exist. */
const isKey = (d: StatisticsDimension, key: string) =>
  d === "month" ? MONTH_KEY.test(key) : key !== "" && (FIXED[d]?.includes(key) ?? true);
/** Below that, a good or bad result says little about the bot. */
const FEW_TRADES = 30;

/** Besides a table per dimension: weekday by hour. */
const VIEWS = [...DIMENSIONS, "heatmap"] as const;
type View = (typeof VIEWS)[number];

type Filters = Record<StatisticsDimension, string[]>;
interface Selection {
  days: Range;
  by: View;
  filters: Filters;
}

const route = useRoute();
const router = useRouter();

/** What is shown is kept in the address, so it survives a reload and coming back, and can be bookmarked. */
function readQuery(query: LocationQuery): Selection {
  const values = (name: string) => [query[name] ?? []].flat().filter((v) => v !== null);
  const filters = Object.fromEntries(
    DIMENSIONS.map((d) => [d, [...new Set(values(d))].filter((key) => isKey(d, key))]),
  ) as Filters;
  return {
    days: RANGES.find((r) => String(r) === values("days")[0]) ?? DEFAULT_RANGE,
    by: VIEWS.find((d) => d === values("by")[0]) ?? "bot",
    filters,
  };
}
const selection = shallowRef(readQuery(route.query));
watch(
  () => route.query,
  (query) => {
    // Not when leaving for another page.
    if (route.name === "statistics") selection.value = readQuery(query);
  },
);
function select(change: Partial<Selection>) {
  // At once, not only when the address has changed: the next click builds on it.
  selection.value = { ...selection.value, ...change };
  const { days, by, filters } = selection.value;
  const query = {
    ...(days === DEFAULT_RANGE ? {} : { days: String(days) }),
    ...(by === "bot" ? {} : { by }),
    ...Object.fromEntries(Object.entries(filters).filter(([, keys]) => keys.length)),
  };
  void router.replace({ query });
}
function setFilter(d: StatisticsDimension, keys: string[]) {
  for (const [kind, earlier] of before) if (d in earlier) before.delete(kind);
  select({ filters: { ...selection.value.filters, [d]: keys } });
}
/**
 * What was chosen before a click narrowed it down to one value, for the second click. Per kind of click (a row of a
 * dimension, a cell of the heatmap), as one can follow the other.
 */
const before = new Map<string, Partial<Filters>>();

const days = computed(() => selection.value.days);
const view = computed(() => selection.value.by);
/** What the table compares by; behind the heatmap, one of its two. */
const dimension = computed(() => (view.value === "heatmap" ? "weekday" : view.value));
const filters = computed(() => selection.value.filters);

/** For months, weekdays and hours; all other times on the page are the browser's, too. */
let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const data = shallowRef<Statistics>();
/** What the filters offer; unlike the figures it stays after a failed load. */
const offers = shallowRef<Pick<Statistics, "bots" | "instances" | "symbols" | "months">>();
const accounts = shallowRef<{ number: string; displayName: string }[]>([]);
const loading = ref(true);
const error = ref<string>();

const query = () => ({
  ...(days.value === "all" ? {} : { days: days.value }),
  filters: filters.value,
  timeZone,
});
const { busy: exporting, run } = useAsyncAction();
const exportCsv = () =>
  run(async () => saveBlob(await api.tradesCsv(query(), usesDecimalComma(locale.value) ? "comma" : "point")), {
    error,
  });

/** All bots and instances seen so far: a chosen one keeps its name without trades in a new range. */
const seen = new Map<string, StatisticsOption>();
const seenKey = (d: StatisticsDimension, key: string) => `${d} ${key}`;

let latest = 0;
async function load() {
  const asked = ++latest;
  loading.value = true;
  error.value = undefined;
  try {
    const loaded = await api.statistics(query());
    if (asked !== latest) return;
    for (const o of loaded.bots) seen.set(seenKey("bot", o.key), o);
    for (const o of loaded.instances) seen.set(seenKey("instance", o.key), o);
    data.value = loaded;
    offers.value = loaded;
  } catch (e) {
    if (asked !== latest) return;
    if (e instanceof ApiError && e.code === "invalid_timezone" && timeZone !== "UTC") {
      // A zone the browser knows and the server does not: the page names the one used.
      timeZone = "UTC";
      return await load();
    }
    // Not the figures of the filter before under the new one.
    const focused = card.value?.contains(document.activeElement);
    data.value = undefined;
    error.value = errorKey(e);
    // The table goes, and with it a row button that had the focus.
    if (focused) void nextTick(focusFilters);
  } finally {
    if (asked === latest) loading.value = false;
  }
}
watch(
  () => JSON.stringify([days.value, filters.value]),
  () => void load(),
);
onMounted(() => {
  void load();
  // Only for the filter; without them the page still shows all accounts.
  api.accounts().then(
    (list) => (accounts.value = list),
    () => undefined,
  );
});

type Column =
  | "trades"
  | "winRate"
  | "profitFactor"
  | "averageR"
  | "totalR"
  | "net"
  | "maxDrawdown"
  | "longestWinStreak"
  | "longestLossStreak";
const COLUMNS: { id: Column; label: string }[] = [
  { id: "trades", label: "kpi.trades" },
  { id: "winRate", label: "kpi.winRate" },
  { id: "profitFactor", label: "kpi.profitFactor" },
  { id: "averageR", label: "kpi.averageR" },
  { id: "totalR", label: "kpi.totalR" },
  { id: "net", label: "kpi.net" },
  { id: "maxDrawdown", label: "statistics.maxDrawdown" },
  { id: "longestWinStreak", label: "statistics.winStreak" },
  { id: "longestLossStreak", label: "statistics.lossStreak" },
];
const BY_NET = { column: "net", descending: true } as const;
const isTime = (d: StatisticsDimension) => d === "month" || d === "weekday" || d === "hour";
/** Undefined: as they come, for months, weekdays and hours in their order. */
const sort = ref<{ column: Column; descending: boolean } | undefined>(isTime(dimension.value) ? undefined : BY_NET);
watch(dimension, (now, before) => {
  if (isTime(now) !== isTime(before)) sort.value = isTime(now) ? undefined : BY_NET;
});
function sortBy(column: Column) {
  sort.value = { column, descending: sort.value?.column === column ? !sort.value.descending : true };
}
const isMoney = (column: Column): column is "profitFactor" | "net" | "maxDrawdown" =>
  column === "profitFactor" || column === "net" || column === "maxDrawdown";
const sortValue = ({ stats }: TradeGroup, column: Column) =>
  isMoney(column) ? stats.money[0]?.[column] : stats[column];

/**
 * Amounts compare within a currency only, so those rows stay together by it, the currency with the most trades first.
 * Rows without the value come last.
 */
const rows = computed(() => {
  if (!sort.value) return data.value?.groups[dimension.value] ?? [];
  const { column, descending } = sort.value;
  const currencies = data.value?.total.money.map((m) => m.currency) ?? [];
  const rank = ({ stats }: TradeGroup) => currencies.indexOf(stats.money[0]?.currency ?? "");
  const byCurrency = column === "net" || column === "maxDrawdown";
  return [...(data.value?.groups[dimension.value] ?? [])].sort((a, b) => {
    const currency = byCurrency ? rank(a) - rank(b) : 0;
    if (currency) return currency;
    const [x, y] = [sortValue(a, column), sortValue(b, column)];
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    return descending ? y - x : x - y;
  });
});
/** A last row over all of them; with a single row it would only repeat it. */
const lines = computed((): { key: string; group?: TradeGroup; stats: TradeGroupStats }[] => [
  ...rows.value.map((group) => ({ key: group.key, group, stats: group.stats })),
  ...(data.value && rows.value.length > 1 ? [{ key: "total", stats: data.value.total }] : []),
]);

/** The name of a group or filter value; `list` is what it is shown among. */
function labelOf(d: StatisticsDimension, item: StatisticsOption, list: readonly StatisticsOption[]): string {
  const { key, name, account } = item;
  if (d === "side") return t(`trade.${key}`);
  if (d === "month") return monthName(locale.value, key);
  if (isTime(d)) {
    if (key === "unknown") return t("statistics.noOpening");
    if (d === "weekday") return weekdayName(locale.value, Number(key));
    const clock = (minute: number) =>
      formatDateTime(locale.value, new Date(2026, 0, 1, Number(key), minute).toISOString(), "clock");
    return `${clock(0)}–${clock(59)}`;
  }
  if (name === undefined) return t("statistics.noInstance");
  // Those of the same name, e.g. an instance name used on two accounts, are told apart by the account.
  const twin = list.some((other) => other.key !== key && other.name === name);
  return account && (d === "account" || twin) ? accountLabel({ displayName: name, number: account }) : name;
}
const nameOf = (group: TradeGroup) => labelOf(dimension.value, group, rows.value);

/** A chosen value the server did not name, e.g. from a bookmark: bots and instances have their name in the key. */
function unlisted(d: StatisticsDimension, key: string): StatisticsOption {
  const known = seen.get(seenKey(d, key));
  if (known) return known;
  if (d !== "bot" && d !== "instance") return { key, name: key };
  try {
    const parts = JSON.parse(key) as unknown;
    if (Array.isArray(parts) && parts.length > 1) return { key, name: String(parts.at(-1)) };
    if (Array.isArray(parts)) return { key };
  } catch {
    // Not a key of wickwatch: shown as it is.
  }
  return { key, name: key };
}
/** What each filter offers: what has trades in the range and accounts, and what is chosen. */
const filterFields = computed(() =>
  DIMENSIONS.map((d) => {
    const offered: Partial<Record<StatisticsDimension, StatisticsOption[] | undefined>> = {
      bot: offers.value?.bots,
      instance: offers.value?.instances,
      symbol: offers.value?.symbols,
      month: offers.value?.months,
      account: accounts.value.map((a) => ({ key: a.number, name: a.displayName, account: a.number })),
    };
    const listed = offered[d] ?? FIXED[d]?.map((key) => ({ key })) ?? [];
    const chosen = filters.value[d];
    const missing = chosen.filter((key) => !listed.some((o) => o.key === key)).map((key) => unlisted(d, key));
    const all = [...listed, ...missing];
    const options = all.map((o) => ({ key: o.key, label: labelOf(d, o, all) }));
    // The newest month first: it is the one looked for most.
    if (d === "month") options.sort((a, b) => b.key.localeCompare(a.key));
    else if (!FIXED[d]) options.sort((a, b) => a.label.localeCompare(b.label, locale.value));
    return { dimension: d, options, chosen };
  }).filter((f) => f.dimension !== "account" || f.options.length > 1 || f.chosen.length),
);
const chips = computed(() =>
  filterFields.value.flatMap(({ dimension: d, options, chosen }) =>
    options.filter((o) => chosen.includes(o.key)).map((o) => ({ ...o, dimension: d })),
  ),
);
/** With its filter: weekday and time of day both have an unknown one, bot and instance both "No instance". */
const chipLabel = (chip: { dimension: StatisticsDimension; label: string }) =>
  `${t(`statistics.dimensions.${chip.dimension}`)}: ${chip.label}`;
const chipList = ref<HTMLElement>();
const fields = ref<HTMLElement>();
const card = ref<HTMLElement>();
const focusFilters = () => fields.value?.querySelector<HTMLElement>("button")?.focus();
/** The focus goes to the next chip, or to the filters: the button that had it is gone. */
async function refocus(index: number) {
  await nextTick();
  const left = chipList.value?.querySelectorAll<HTMLElement>(".chip") ?? [];
  const next = left[Math.min(index, left.length - 1)];
  if (next) next.focus();
  else focusFilters();
}
async function choose(d: StatisticsDimension, keys: string[]) {
  setFilter(d, keys);
  await nextTick();
  // With a single account its filter goes with the last value, and the focus with it.
  if (!filterFields.value.some((f) => f.dimension === d)) focusFilters();
}
function removeChip({ dimension: d, key }: { dimension: StatisticsDimension; key: string }, index: number) {
  setFilter(
    d,
    filters.value[d].filter((k) => k !== key),
  );
  void refocus(index);
}
function resetFilters() {
  before.clear();
  select({ filters: readQuery({}).filters });
  void refocus(0);
}

const isOnlyKey = (chosen: string[], key: string) => chosen.length === 1 && chosen[0] === key;
/** Whether a row is the only one chosen; a click on it then brings back what was chosen before. */
const isOnly = ({ key }: TradeGroup) => {
  return isOnlyKey(filters.value[dimension.value], key);
};
/** Leaves one value in each dimension given; when they are the only ones already, brings back what was chosen before. */
function narrowTo(target: Partial<Record<StatisticsDimension, string>>) {
  const entries = Object.entries(target) as [StatisticsDimension, string][];
  const again = entries.every(([d, key]) => isOnlyKey(filters.value[d], key));
  const kind = entries.map(([d]) => d).join();
  const earlier = before.get(kind);
  if (again) before.delete(kind);
  else before.set(kind, Object.fromEntries(entries.map(([d]) => [d, filters.value[d]])));
  const next = entries.map(([d, key]) => [d, again ? (earlier?.[d] ?? []) : [key]]);
  select({ filters: { ...filters.value, ...(Object.fromEntries(next) as Partial<Filters>) } });
}
const narrow = (group: TradeGroup) => narrowTo({ [dimension.value]: group.key });
/** The cell of the heatmap that is the only one chosen. */
const chosenCell = computed(() => {
  const [weekday, otherDay] = filters.value.weekday;
  const [hour, otherHour] = filters.value.hour;
  return weekday && hour && !otherDay && !otherHour ? { weekday, hour } : undefined;
});
/** Trades the heatmap has no place for. */
const withoutOpening = computed(() => data.value?.groups.hour.find((g) => g.key === "unknown")?.stats.trades ?? 0);
/** Whether the time range begins within or after a chosen month, so that some of its trades are not counted. */
const monthCutOff = computed(() => {
  const { range, timeZone: zone } = data.value ?? {};
  if (!range?.from || !zone) return false;
  const first = tradingDayKey(new Date(range.from), "00:00", zone).slice(0, 7);
  return filters.value.month.some((key) => key <= first);
});
/** A click anywhere on a row, except on its link and button or to mark text; the button is for the keyboard. */
function onRow(event: MouseEvent, group: TradeGroup | undefined) {
  if (!group || (event.target as Element).closest("a, button") || window.getSelection()?.toString()) return;
  narrow(group);
}
function linkOf(group: TradeGroup): RouteLocationRaw | undefined {
  if (dimension.value === "instance" && group.ref) return { name: "instance", params: { ref: group.ref } };
  if (dimension.value === "account" && group.account) return { name: "account", params: { number: group.account } };
  return undefined;
}
const older = computed(() =>
  data.value?.incomplete
    .filter((a) => a.older)
    .map(accountLabel)
    .join(", "),
);
const behind = computed(
  () =>
    data.value?.incomplete.flatMap((a) =>
      a.until ? [{ account: accountLabel(a), until: a.until, paused: a.paused }] : [],
    ) ?? [],
);
const fewShown = computed(() => lines.value.some(({ stats }) => stats.trades < FEW_TRADES));
</script>

<template>
  <div class="page">
    <div class="intro">
      <h1>{{ $t("statistics.title") }}</h1>
      <p class="muted">{{ $t("statistics.intro") }}</p>
    </div>

    <div class="filters">
      <div class="buttons" role="group" :aria-label="$t('instance.range')">
        <button
          v-for="r in RANGES"
          :key="r"
          type="button"
          class="btn btn--ghost btn--small"
          :aria-pressed="days === r"
          @click="select({ days: r })"
        >
          {{ r === "all" ? $t("instance.allTime") : $t("instance.days", { days: r }) }}
        </button>
      </div>
      <IconButton
        v-if="data?.total.trades"
        icon="download"
        :label="$t('statistics.export')"
        show-label
        :disabled="exporting"
        :aria-busy="exporting"
        @click="exportCsv()"
      />
    </div>
    <div ref="fields" class="fields">
      <FilterSelect
        v-for="f in filterFields"
        :key="f.dimension"
        :label="$t(`statistics.dimensions.${f.dimension}`)"
        :all-label="$t(`statistics.all.${f.dimension}`)"
        :options="f.options"
        :loaded="!!offers"
        :model-value="f.chosen"
        @update:model-value="choose(f.dimension, $event)"
      />
    </div>
    <div v-if="chips.length" ref="chipList" class="buttons" role="group" :aria-label="$t('statistics.filters')">
      <button
        v-for="(c, index) in chips"
        :key="`${c.dimension} ${c.key}`"
        type="button"
        class="btn btn--small chip"
        :aria-label="$t('statistics.removeFilter', { filter: chipLabel(c) })"
        @click="removeChip(c, index)"
      >
        {{ chipLabel(c) }}
        <AppIcon name="close" :size="14" />
      </button>
      <button type="button" class="btn btn--ghost btn--small" @click="resetFilters()">
        {{ $t("statistics.reset") }}
      </button>
    </div>

    <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
    <!-- Says that new figures have arrived and what they miss; what changes in the table is not announced. -->
    <div class="notices" role="status" aria-atomic="false">
      <p class="visually-hidden">
        {{ loading || !data ? "" : $t("statistics.loaded", { count: data.total.trades }, data.total.trades) }}
      </p>
      <template v-for="b in behind" :key="b.account">
        <AppBanner v-if="b.paused" tone="neutral">{{
          $t("statistics.behindPaused", { account: b.account, since: formatDateTime(locale, b.until) })
        }}</AppBanner>
        <AppBanner v-else tone="warning" :title="$t('alert.level.warning')">{{
          $t("statistics.behind", { account: b.account, since: formatDateTime(locale, b.until) })
        }}</AppBanner>
      </template>
      <AppBanner v-if="monthCutOff" tone="neutral">{{ $t("statistics.monthCutOff") }}</AppBanner>
      <AppBanner v-if="older" tone="neutral">{{ $t("statistics.older", { accounts: older }) }}</AppBanner>
    </div>
    <AppSpinner v-if="loading && !data" />
    <section v-else-if="data" ref="card" class="panel card" :aria-label="$t('statistics.title')" :aria-busy="loading">
      <div class="buttons" role="group" :aria-label="$t('statistics.groupBy')">
        <button
          v-for="d in VIEWS"
          :key="d"
          type="button"
          class="btn btn--ghost btn--small"
          :aria-pressed="view === d"
          @click="select({ by: d })"
        >
          {{ $t(`statistics.dimensions.${d}`) }}
        </button>
      </div>
      <p class="muted hint">
        {{ $t(`statistics.hints.${view}`, { timeZone: data.timeZone, min: FEW_TRADES }) }}
        <template v-if="view !== 'heatmap'">{{ $t("statistics.narrowHint") }}</template>
      </p>
      <p
        v-if="!isTime(dimension) && (filters.month.length || filters.weekday.length || filters.hour.length)"
        class="muted hint"
      >
        {{ $t("statistics.zoneHint", { timeZone: data.timeZone }) }}
      </p>
      <p v-if="view === 'heatmap' && withoutOpening" class="muted hint">
        {{ $t("statistics.withoutOpening", { count: withoutOpening }, withoutOpening) }}
      </p>
      <p v-if="view === 'heatmap' ? !data.total.trades : !rows.length" class="muted hint">
        {{ $t("statistics.none") }}
      </p>
      <template v-else-if="view === 'heatmap'">
        <StatisticsHeatmap
          v-if="data.heatmap.length"
          :cells="data.heatmap"
          :currencies="data.total.money.map((m) => m.currency)"
          :few-trades="FEW_TRADES"
          :chosen="chosenCell"
          @select="narrowTo"
        />
      </template>
      <div v-else class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th scope="col">{{ $t(`statistics.dimensions.${dimension}`) }}</th>
              <th
                v-for="c in COLUMNS"
                :key="c.id"
                scope="col"
                class="num"
                :aria-sort="sort?.column === c.id ? (sort.descending ? 'descending' : 'ascending') : undefined"
              >
                <button type="button" class="sort" @click="sortBy(c.id)">
                  <span aria-hidden="true" class="sort__mark">{{
                    sort?.column === c.id ? (sort.descending ? "↓" : "↑") : ""
                  }}</span>{{ $t(c.label) }}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="{ key, group, stats } in lines"
              :key="key"
              :class="group ? 'row' : 'total'"
              @click="onRow($event, group)"
            >
              <th scope="row">
                <IconButton
                  v-if="group"
                  icon="filter"
                  variant="ghost"
                  small
                  :label="$t('statistics.only', { name: nameOf(group) })"
                  :aria-pressed="isOnly(group)"
                  @click="narrow(group)"
                />
                <RouterLink v-if="group && linkOf(group)" :to="linkOf(group) ?? '/'">{{ nameOf(group) }}</RouterLink>
                <template v-else>{{ group ? nameOf(group) : $t("statistics.total") }}</template>
              </th>
              <td class="num">
                <span class="mono">{{ stats.trades }}</span>
                <span v-if="stats.trades < FEW_TRADES" class="note tone-warning">{{ $t("statistics.few") }}</span>
              </td>
              <td class="num mono">
                {{ stats.winRate === undefined ? $t("format.none") : formatPercent(locale, stats.winRate) }}
              </td>
              <td class="num mono">
                <span v-for="m in stats.money" :key="m.currency" class="amount"
                  >{{ m.profitFactor === undefined ? $t("format.none") : formatNumber(locale, m.profitFactor)
                  }}<template v-if="stats.money.length > 1">{{ ` ${m.currency}` }}</template></span
                >
              </td>
              <td class="num">
                <SignedValue :value="stats.averageR" :digits="2" :unit="stats.averageR === undefined ? '' : 'R'" />
                <span v-if="stats.rTrades && stats.rTrades < stats.trades" class="note muted">{{
                  $t("statistics.rCoverage", { count: stats.rTrades, total: stats.trades })
                }}</span>
              </td>
              <td class="num">
                <SignedValue :value="stats.totalR" :digits="1" :unit="stats.totalR === undefined ? '' : 'R'" />
              </td>
              <td class="num">
                <span v-for="m in stats.money" :key="m.currency" class="amount"
                  ><SignedValue :value="m.net" /> {{ m.currency }}</span
                >
              </td>
              <td class="num">
                <span v-for="m in stats.money" :key="m.currency" class="amount"
                  ><SignedValue :value="-m.maxDrawdown" /> {{ m.currency }}</span
                >
              </td>
              <td class="num mono">{{ stats.longestWinStreak }}</td>
              <td class="num mono">{{ stats.longestLossStreak }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="rows.length && view !== 'heatmap'" class="muted notes">
        <p v-if="fewShown">{{ $t("statistics.fewHint", { few: $t("statistics.few"), min: FEW_TRADES }) }}</p>
        <p>{{ $t("statistics.maxDrawdownHint") }}</p>
        <p>{{ $t("statistics.streakHint") }}</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.intro {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-2);
}

.intro > *,
.hint {
  margin: 0;
}

.filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-4);
  align-items: flex-end;
}

.fields {
  display: grid;
  /* At most four in a row, so the eight filters fill two; two in a row on a phone. */
  grid-template-columns: repeat(auto-fill, minmax(min(max(150px, 22%), 100%), 1fr));
  gap: var(--ww-space-3) var(--ww-space-4);
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-1);
}

.card {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-3);
  min-width: 0;
  padding: var(--ww-space-5);
}

.card[aria-busy="true"] {
  opacity: 0.6;
}

.table-wrap {
  position: relative;
  overflow-x: auto;
}

.table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--ww-size-sm);
}

th,
td {
  padding: var(--ww-space-2) var(--ww-space-3);
  border-bottom: 1px solid var(--ww-border);
  text-align: left;
  white-space: nowrap;
  vertical-align: top;
}

tbody tr:last-child > * {
  border-bottom: 0;
}

.num {
  text-align: right;
}

thead th {
  color: var(--ww-text-muted);
  font-size: var(--ww-size-xs);
  font-weight: 600;
  vertical-align: middle;
}

tbody th {
  font-weight: 400;
}

.row {
  cursor: pointer;
}

.row:hover {
  background: var(--ww-surface-raised);
}

/* Within the line, so rows stay as high as their text. */
.row .btn {
  margin: -6px var(--ww-space-1) -6px calc(-1 * var(--ww-space-2));
  vertical-align: middle;
}

tbody th,
tbody td {
  vertical-align: baseline;
}

.total > * {
  border-top: 1px solid var(--ww-border-strong);
  font-weight: 600;
}

.sort {
  min-height: var(--ww-control-sm);
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.sort:hover {
  color: var(--ww-text);
}

/* Keeps its place, so the columns do not move when another one is sorted by. */
.sort__mark {
  display: inline-block;
  width: 1em;
  text-align: left;
}

.notices {
  display: grid;
  gap: var(--ww-space-3);
}

.notices:not(:has(.banner)) {
  display: contents;
}

.notes {
  font-size: var(--ww-size-xs);
}

.notes > p {
  margin: 0;
}

/* One line per currency. */
.amount,
.note {
  display: block;
}

.note {
  font-size: var(--ww-size-xs);
  font-weight: 400;
}
</style>

<script setup lang="ts">
import type { HiddenTrades, Statistics, StatisticsDimension, TradeGroup, TradeGroupStats } from "@wickwatch/core";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { RouteLocationRaw } from "vue-router";
import { api, errorKey, saveBlob } from "../api";
import AppSpinner from "../components/AppSpinner.vue";
import ConfirmDialog from "../components/ConfirmDialog.vue";
import HiddenTradesList from "../components/HiddenTradesList.vue";
import IconButton from "../components/IconButton.vue";
import IncompleteTrades from "../components/IncompleteTrades.vue";
import SignedValue from "../components/SignedValue.vue";
import StatisticsHeatmap from "../components/StatisticsHeatmap.vue";
import TradeFilterBar from "../components/TradeFilterBar.vue";
import { useAsyncAction } from "../composables/useAsyncAction";
import {
  DIMENSIONS,
  filterQuery,
  isTime,
  useTradeFilters,
  useTradeLabels,
  type FilterKind,
  type Filters,
} from "../composables/useTradeFilters";
import { formatNumber, formatPercent, usesDecimalComma } from "../format";
import { isAdmin } from "../session";

/** Closed trades compared by bot, instance, symbol, account, direction, the month they closed in, or the weekday or hour they were opened in. */
const { t, locale } = useI18n();
const { labelOf } = useTradeLabels();

/** Below that, a good or bad result says little about the bot. */
const FEW_TRADES = 30;

/** Besides a table per dimension: weekday by hour. */
const VIEWS = [...DIMENSIONS, "heatmap"] as const;

const { days, extra, filters, select, noFilters, inTimeZone } = useTradeFilters("statistics", DIMENSIONS, ["by"]);
function setFilter(d: FilterKind, keys: string[]) {
  for (const [kind, earlier] of before) if (d in earlier) before.delete(kind);
  select({ filters: { ...filters.value, [d]: keys } });
}
/**
 * What was chosen before a click narrowed it down to one value, for the second click. Per kind of click (a row of a
 * dimension, a cell of the heatmap), as one can follow the other.
 */
const before = new Map<string, Partial<Filters>>();

const view = computed(() => VIEWS.find((d) => d === extra.value["by"]) ?? "bot");
/** What the table compares by; behind the heatmap, one of its two. */
const dimension = computed(() => (view.value === "heatmap" ? "weekday" : view.value));

const data = shallowRef<Statistics>();
/** What the filters offer; unlike the figures it stays after a failed load. */
const offers = shallowRef<Pick<Statistics, "bots" | "instances" | "symbols" | "months" | "tags">>();
const loading = ref(true);
const error = ref<string>();

const query = (timeZone: string) => ({
  ...(days.value === "all" ? {} : { days: days.value }),
  filters: filters.value,
  timeZone,
});
const { busy: exporting, run } = useAsyncAction();
const exportCsv = () =>
  run(
    async () => {
      const decimal = usesDecimalComma(locale.value) ? "comma" : "point";
      saveBlob(await inTimeZone((zone) => api.tradesCsv(query(zone), decimal)));
    },
    { error },
  );

/** What the offers depend on besides the trades themselves. */
const scope = () => JSON.stringify([days.value, filters.value.account ?? []]);
let offersScope: string | undefined;
/** Set when something was hidden, until the next figures: its key, and what the filters offered before. */
let justHidden:
  { kind: "bot" | "instance"; key: string; offered: typeof offers.value; scope: string | undefined } | undefined;
/** A filter on what was hidden would leave nothing: also on an instance of the bot, or the bot of its only instance. */
function dropHidden() {
  const hidden = justHidden;
  justHidden = undefined;
  if (!hidden) return;
  // With another range or other accounts, more can be missing than what was hidden.
  const comparable = hidden.scope === offersScope;
  const remaining = (kind: "bot" | "instance", list: "bots" | "instances") =>
    (filters.value[kind] ?? []).filter((key) => {
      if (kind === hidden.kind && key === hidden.key) return false;
      const isIn = (from: typeof offers.value) => from?.[list].some((o) => o.key === key);
      return !comparable || !isIn(hidden.offered) || isIn(offers.value);
    });
  const [bot, instance] = [remaining("bot", "bots"), remaining("instance", "instances")];
  const { bot: bots = [], instance: instances = [] } = filters.value;
  if (bot.length === bots.length && instance.length === instances.length) return;
  before.clear();
  select({ filters: { ...filters.value, bot, instance } });
}

/** The page was left: an answer must not change the address of the next one. */
let left = false;
onBeforeUnmount(() => {
  left = true;
});
let latest = 0;
let newest: Promise<void> | undefined;
/** Done when the newest figures are there, also when a change of the filters overtook this load. */
function load(): Promise<void> {
  newest = read();
  return newest;
}
async function read() {
  const asked = ++latest;
  const asOf = scope();
  loading.value = true;
  error.value = undefined;
  try {
    const loaded = await inTimeZone((zone) => api.statistics(query(zone)));
    if (left) return;
    if (asked !== latest) return await newest;
    data.value = loaded;
    offers.value = loaded;
    offersScope = asOf;
    dropHidden();
  } catch (e) {
    if (left) return;
    if (asked !== latest) return await newest;
    // Not the figures of the filter before under the new one.
    const active = document.activeElement;
    const focused = card.value?.contains(active) || (hiddenList.value?.$el as Node | undefined)?.contains(active);
    data.value = undefined;
    error.value = errorKey(e);
    // The table and the hidden ones go, and with them a button that had the focus.
    if (focused) void nextTick(() => bar.value?.focus());
  } finally {
    if (asked === latest) loading.value = false;
  }
}
watch(
  () => JSON.stringify([days.value, filters.value]),
  () => void load(),
);
onMounted(() => void load());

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
  ...rows.value.map((group) => ({ key: `group ${group.key}`, group, stats: group.stats })),
  ...(data.value && rows.value.length > 1 ? [{ key: "total", stats: data.value.total }] : []),
]);

const nameOf = (group: TradeGroup) => labelOf(dimension.value, group, rows.value);

const bar = ref<InstanceType<typeof TradeFilterBar>>();
const card = ref<HTMLElement>();
function resetFilters() {
  before.clear();
  select({ filters: noFilters });
}

const isOnlyKey = (chosen: string[] | undefined, key: string) => chosen?.length === 1 && chosen[0] === key;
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
  else before.set(kind, Object.fromEntries(entries.map(([d]) => [d, filters.value[d] ?? []])));
  const next = entries.map(([d, key]) => [d, again ? (earlier?.[d] ?? []) : [key]]);
  select({ filters: { ...filters.value, ...(Object.fromEntries(next) as Partial<Filters>) } });
}
const narrow = (group: TradeGroup) => narrowTo({ [dimension.value]: group.key });
/** The cell of the heatmap that is the only one chosen. */
const chosenCell = computed(() => {
  const [weekday, otherDay] = filters.value.weekday ?? [];
  const [hour, otherHour] = filters.value.hour ?? [];
  return weekday && hour && !otherDay && !otherHour ? { weekday, hour } : undefined;
});
/** Trades the heatmap has no place for. */
const withoutOpening = computed(() => data.value?.groups.hour.find((g) => g.key === "unknown")?.stats.trades ?? 0);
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
const hiddenList = ref<InstanceType<typeof HiddenTradesList>>();
const { busy: changing, running, notice, run: change } = useAsyncAction();
/** To the hidden ones, or the filters when there are none (any more, or after a failed load); not away from where one went meanwhile. */
async function focusHidden(from: Element | null) {
  await nextTick();
  const active = document.activeElement;
  if (left || (active && active !== document.body && active !== from)) return;
  if (data.value?.hidden.length) hiddenList.value?.focus();
  else bar.value?.focus();
}
/** A deleted bot or instance; can be brought back, so it does not ask. Its row goes, and the focus with it. */
function hide(group: TradeGroup) {
  // Read now: another view can be chosen while it runs.
  const [kind, name, from] = [dimension.value, nameOf(group), document.activeElement];
  if (kind !== "bot" && kind !== "instance") return;
  return change(
    async () => {
      const hidden = { kind, key: group.key, offered: offers.value, scope: offersScope };
      await api.hideFromStatistics(kind, group.key);
      justHidden = hidden;
      await load();
      await focusHidden(from);
    },
    { done: () => t("statistics.hiddenDone", { name }), error, as: `hide ${group.key}` },
  );
}
/** One that is in use again asks first, as it could not be hidden again. */
const asking = ref<{ entry: HiddenTrades; name: string }>();
function askShow(entry: HiddenTrades, name: string) {
  if (entry.inUse) asking.value = { entry, name };
  else void show(entry, name);
}
const showing = ref<number>();
async function show({ id }: HiddenTrades, name: string) {
  asking.value = undefined;
  const from = document.activeElement;
  showing.value = id;
  await change(
    async () => {
      await api.showInStatistics(id);
      await load();
      await focusHidden(from);
    },
    {
      done: () =>
        [t("statistics.shownDone", { name }), ...(data.value?.hidden.length ? [t("statistics.shownOthers")] : [])].join(
          " ",
        ),
      error,
    },
  );
  showing.value = undefined;
}
const fewShown = computed(() => lines.value.some(({ stats }) => stats.trades < FEW_TRADES));
</script>

<template>
  <div class="page">
    <div class="intro">
      <h1>{{ $t("statistics.title") }}</h1>
      <p class="muted">{{ $t("statistics.intro") }}</p>
    </div>

    <TradeFilterBar
      ref="bar"
      :days="days"
      :filters="filters"
      :kinds="DIMENSIONS"
      :offers="offers"
      @days="select({ days: $event })"
      @filter="setFilter"
      @reset="resetFilters()"
    >
      <template v-if="data?.total.trades">
        <IconButton
          icon="download"
          :label="$t('statistics.export')"
          show-label
          :disabled="exporting"
          :aria-busy="exporting"
          @click="exportCsv()"
        />
        <RouterLink :to="{ name: 'journal', query: filterQuery({ days, filters }) }" class="btn">{{
          $t("statistics.showTrades")
        }}</RouterLink>
      </template>
    </TradeFilterBar>

    <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
    <!-- Says that new figures have arrived and what they miss; what changes in the table is not announced. -->
    <div class="notices" role="status" aria-atomic="false">
      <p class="visually-hidden">
        {{ loading || !data ? "" : $t("statistics.loaded", { count: data.total.trades }, data.total.trades) }}
      </p>
      <p v-if="notice" class="muted hint">{{ notice }}</p>
      <IncompleteTrades :data="data" :months="filters.month ?? []" />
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
          @click="select({ extra: { by: d === 'bot' ? undefined : d } })"
        >
          {{ $t(`statistics.dimensions.${d}`) }}
        </button>
      </div>
      <p class="muted hint">
        {{ $t(`statistics.hints.${view}`, { timeZone: data.timeZone, min: FEW_TRADES }) }}
        <template v-if="view !== 'heatmap'">{{ $t("statistics.narrowHint") }}</template>
      </p>
      <p
        v-if="!isTime(dimension) && (filters.month?.length || filters.weekday?.length || filters.hour?.length)"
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
                <IconButton
                  v-if="group?.gone && isAdmin"
                  icon="exclude"
                  variant="ghost"
                  small
                  class="hide"
                  :label="$t('statistics.hide', { name: nameOf(group) })"
                  :disabled="changing"
                  :aria-busy="running === `hide ${group.key}`"
                  @click="hide(group)"
                />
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
    <HiddenTradesList
      v-if="data"
      ref="hiddenList"
      :hidden="data.hidden"
      :busy="changing"
      :showing="showing"
      @show="askShow"
    />
    <ConfirmDialog
      :open="asking !== undefined"
      :title="$t('statistics.show')"
      :message="asking ? $t('statistics.showInUse', { name: asking.name }) : ''"
      :confirm-label="$t('statistics.show')"
      @confirm="asking && show(asking.entry, asking.name)"
      @cancel="asking = undefined"
    />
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

.row .btn.hide {
  margin-left: var(--ww-space-1);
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

.notices:not(:has(.banner, .hint)) {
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

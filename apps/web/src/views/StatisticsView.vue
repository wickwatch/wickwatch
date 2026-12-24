<script setup lang="ts">
import type { Statistics, StatisticsDimension, TradeGroup, TradeGroupStats } from "@wickwatch/core";
import { computed, onMounted, ref, shallowRef } from "vue";
import { useI18n } from "vue-i18n";
import type { RouteLocationRaw } from "vue-router";
import { api, ApiError, errorKey, saveBlob } from "../api";
import AppBanner from "../components/AppBanner.vue";
import AppSpinner from "../components/AppSpinner.vue";
import IconButton from "../components/IconButton.vue";
import SignedValue from "../components/SignedValue.vue";
import { accountLabel, formatDateTime, formatNumber, formatPercent, usesDecimalComma, weekdayName } from "../format";

/** Closed trades compared by bot, instance, symbol, account, or the weekday or hour they were opened in. */
const { t, locale } = useI18n();

const RANGES = [30, 90, 365, "all"] as const;
const DIMENSIONS = [
  "bot",
  "instance",
  "symbol",
  "account",
  "weekday",
  "hour",
] as const satisfies readonly StatisticsDimension[];
/** Below that, a good or bad result says little about the bot. */
const FEW_TRADES = 30;

const days = ref<(typeof RANGES)[number]>(90);
const account = ref("");
/** Key of the only bot to show, or "". */
const bot = ref("");
/** For weekdays and hours; all other times on the page are the browser's, too. */
let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const dimension = ref<StatisticsDimension>("bot");
const data = shallowRef<Statistics>();
const accounts = shallowRef<{ number: string; displayName: string }[]>([]);
const bots = shallowRef<Statistics["bots"]>([]);
const loading = ref(true);
const error = ref<string>();

const query = () => ({
  ...(days.value === "all" ? {} : { days: days.value }),
  ...(account.value ? { account: account.value } : {}),
  ...(bot.value ? { bot: bot.value } : {}),
  timeZone,
});
const exporting = ref(false);
async function exportCsv() {
  exporting.value = true;
  error.value = undefined;
  try {
    saveBlob(await api.tradesCsv(query(), usesDecimalComma(locale.value) ? "comma" : "point"));
  } catch (e) {
    error.value = errorKey(e);
  } finally {
    exporting.value = false;
  }
}

let latest = 0;
async function load() {
  const asked = ++latest;
  loading.value = true;
  error.value = undefined;
  try {
    const loaded = await api.statistics(query());
    if (asked !== latest) return;
    data.value = loaded;
    // The chosen bot stays in the list, also without trades in the new range or account.
    const chosen = bots.value.find((b) => b.key === bot.value);
    bots.value = [...loaded.bots, ...(chosen && !loaded.bots.some((b) => b.key === chosen.key) ? [chosen] : [])].sort(
      (a, b) => botLabel(a).localeCompare(botLabel(b), locale.value),
    );
  } catch (e) {
    if (asked !== latest) return;
    if (e instanceof ApiError && e.code === "invalid_timezone" && timeZone !== "UTC") {
      // A zone the browser knows and the server does not: the page names the one used.
      timeZone = "UTC";
      return await load();
    }
    // Not the figures of the filter before under the new one.
    data.value = undefined;
    error.value = errorKey(e);
  } finally {
    if (asked === latest) loading.value = false;
  }
}
onMounted(() => {
  void load();
  // Only for the filter; without them the page still shows all accounts.
  api.accounts().then(
    (list) => (accounts.value = list),
    () => undefined,
  );
});
function setDays(value: (typeof RANGES)[number]) {
  days.value = value;
  void load();
}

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
/** Undefined: as they come, for weekdays and hours in their order. */
const sort = ref<{ column: Column; descending: boolean } | undefined>(BY_NET);
const isTime = (d: StatisticsDimension) => d === "weekday" || d === "hour";
function setDimension(value: StatisticsDimension) {
  if (isTime(value) !== isTime(dimension.value)) sort.value = isTime(value) ? undefined : BY_NET;
  dimension.value = value;
}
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

/** As accountLabel for a bot that counts by its instance: two of one name are told apart by the account. */
const botLabel = ({ key, name, account: number }: Statistics["bots"][number]) => {
  if (name === undefined) return t("statistics.noInstance");
  const twin = bots.value.some((b) => b.key !== key && b.name === name);
  return number && twin ? accountLabel({ displayName: name, number }) : name;
};
const nameOf = (group: TradeGroup) => {
  if (isTime(dimension.value)) {
    if (group.name === undefined) return t("statistics.noOpening");
    if (dimension.value === "weekday") return weekdayName(locale.value, Number(group.name));
    const clock = (minute: number) =>
      formatDateTime(locale.value, new Date(2026, 0, 1, Number(group.name), minute).toISOString(), "clock");
    return `${clock(0)}–${clock(59)}`;
  }
  if (group.name === undefined) return t("statistics.noInstance");
  // Rows of the same name, e.g. an instance name used on two accounts, are told apart by the account.
  const twin = rows.value.some((row) => row.key !== group.key && row.name === group.name);
  return group.account && (dimension.value === "account" || twin)
    ? accountLabel({ displayName: group.name, number: group.account })
    : group.name;
};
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
          @click="setDays(r)"
        >
          {{ r === "all" ? $t("instance.allTime") : $t("instance.days", { days: r }) }}
        </button>
      </div>
      <label v-if="accounts.length > 1" class="field">
        {{ $t("statistics.account") }}
        <select v-model="account" class="input" @change="load()">
          <option value="">{{ $t("statistics.allAccounts") }}</option>
          <option v-for="a in accounts" :key="a.number" :value="a.number">{{ accountLabel(a) }}</option>
        </select>
      </label>
      <label class="field">
        {{ $t("statistics.dimensions.bot") }}
        <select v-model="bot" class="input" @change="load()">
          <option value="">{{ $t("statistics.allBots") }}</option>
          <option v-for="b in bots" :key="b.key" :value="b.key">{{ botLabel(b) }}</option>
        </select>
      </label>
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
      <AppBanner v-if="older" tone="neutral">{{ $t("statistics.older", { accounts: older }) }}</AppBanner>
    </div>
    <AppSpinner v-if="loading && !data" />
    <section v-else-if="data" class="panel card" :aria-label="$t('statistics.title')" :aria-busy="loading">
      <div class="buttons" role="group" :aria-label="$t('statistics.groupBy')">
        <button
          v-for="d in DIMENSIONS"
          :key="d"
          type="button"
          class="btn btn--ghost btn--small"
          :aria-pressed="dimension === d"
          @click="setDimension(d)"
        >
          {{ $t(`statistics.dimensions.${d}`) }}
        </button>
      </div>
      <p class="muted hint">{{ $t(`statistics.hints.${dimension}`, { timeZone: data.timeZone }) }}</p>
      <p v-if="!rows.length" class="muted hint">{{ $t("statistics.none") }}</p>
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
            <tr v-for="{ key, group, stats } in lines" :key="key" :class="{ total: !group }">
              <th scope="row">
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
      <div v-if="rows.length" class="muted notes">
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

.filters .field {
  min-width: min(280px, 100%);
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

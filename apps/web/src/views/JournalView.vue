<script setup lang="ts">
import type { JournalCalendar as Calendar, JournalEntry, Trades } from "@wickwatch/core";
import { isDay, MONTH_KEY } from "@wickwatch/core/rules";
import { computed, nextTick, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { api, errorKey } from "../api";
import AppSpinner from "../components/AppSpinner.vue";
import IconButton from "../components/IconButton.vue";
import IncompleteTrades from "../components/IncompleteTrades.vue";
import InstanceName from "../components/InstanceName.vue";
import JournalCalendar from "../components/JournalCalendar.vue";
import SignedValue from "../components/SignedValue.vue";
import TradeDrawer, { type TradeRow } from "../components/TradeDrawer.vue";
import TradeFilterBar from "../components/TradeFilterBar.vue";
import { onJournalSaved } from "../composables/journal-saved";
import { useAsyncAction } from "../composables/useAsyncAction";
import { JOURNAL_KINDS, useTradeFilters } from "../composables/useTradeFilters";
import { accountLabel, dayName, formatDateTime, monthName, formatNumber, formatPercent } from "../format";
import { isAdmin } from "../session";

/** The closed trades of all accounts with their notes and tags, filtered like the statistics. */
const { locale } = useI18n();
const { days, extra, filters, select, noFilters, inTimeZone } = useTradeFilters("journal", JOURNAL_KINDS, [
  "calendar",
  "day",
]);
/** The month of the calendar; undefined for the plain list. */
const month = computed(() => {
  const value = extra.value["calendar"];
  return value !== undefined && MONTH_KEY.test(value) ? value : undefined;
});
/** The day picked in it. */
const day = computed(() => {
  const value = extra.value["day"];
  return month.value !== undefined && value?.startsWith(month.value) && isDay(value) ? value : undefined;
});
/** The calendar has a month of its own. */
const kinds = computed(() =>
  month.value === undefined ? JOURNAL_KINDS : JOURNAL_KINDS.filter((kind) => kind !== "month"),
);
/** Begins with the newest month filtered by, or the current one. */
function openCalendar() {
  const now = new Date();
  const current = `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  select({ extra: { calendar: [...(filters.value.month ?? [])].sort().at(-1) ?? current } });
}
const pickDay = (key: string) => select({ extra: { calendar: month.value, day: key === day.value ? undefined : key } });

/** The first page, with what is the same for all of them. */
const data = shallowRef<Trades>();
const trades = shallowRef<Trades["trades"]>([]);
const next = ref<string>();
/** What the filters offer; unlike the trades it stays after a failed load. */
const offers = shallowRef<Pick<Trades, "bots" | "instances" | "symbols" | "months" | "tags">>();
const loading = ref(true);
const error = ref<string>();

/** The notes saved on this page, in their order. */
const saves: { account: string; positionId: string; entry: JournalEntry }[] = [];
/** With what was saved since; partial closes of a position share note and tags. */
const withSaves = (list: Trades["trades"], since: number) =>
  saves.slice(since).reduce(
    (now, { account, positionId, entry }) =>
      now.map((trade) => {
        if (trade.account !== account || trade.positionId !== positionId) return trade;
        const { note: _, ...rest } = trade;
        return { ...rest, tags: entry.tags, ...(entry.note ? { note: entry.note } : {}) };
      }),
    list,
  );
/** In the calendar the whole month or the day picked, whatever the time range. */
async function ask(before?: string) {
  const since = saves.length;
  const page = await inTimeZone((timeZone) => {
    if (month.value !== undefined)
      return api.trades(
        { filters: { ...filters.value, month: day.value === undefined ? [month.value] : [] }, timeZone },
        { day: day.value, before },
      );
    const range = days.value === "all" ? {} : { days: days.value };
    return api.trades({ ...range, filters: filters.value, timeZone }, { before });
  });
  // The answer may be from before a note was saved.
  return { ...page, trades: withSaves(page.trades, since) };
}
/** `moreError` is shown next to the button: the top of the page may be out of view. */
const { busy: loadingMore, error: moreError, run } = useAsyncAction();
let latest = 0;
async function load() {
  const asked = ++latest;
  loading.value = true;
  error.value = undefined;
  moreError.value = undefined;
  try {
    const loaded = await ask();
    if (asked !== latest) return;
    data.value = loaded;
    offers.value = loaded;
    trades.value = loaded.trades;
    next.value = loaded.next;
  } catch (e) {
    if (asked !== latest) return;
    // Not the trades of the filter before under the new one.
    const focused = card.value?.contains(document.activeElement);
    data.value = undefined;
    trades.value = [];
    next.value = undefined;
    error.value = errorKey(e);
    if (focused) void nextTick(() => bar.value?.focus());
  } finally {
    if (asked === latest) loading.value = false;
  }
}
/** The button is not disabled meanwhile, as it would lose the focus. */
async function loadMore() {
  if (loading.value || loadingMore.value) return;
  await run(async () => {
    const asked = latest;
    const page = await ask(next.value).catch((e: unknown) => {
      if (asked === latest) throw e;
    });
    // Another filter was chosen meanwhile: neither its trades nor its failure belong here.
    if (!page || asked !== latest) return;
    const first = trades.value.length;
    trades.value = [...trades.value, ...page.trades];
    next.value = page.next;
    if (page.next !== undefined) return;
    // The button goes, and the focus with it: on to the first of the new rows, unless it was elsewhere by now.
    const focused = moreButton.value === document.activeElement;
    await nextTick();
    if (focused) body.value?.children[first]?.querySelector<HTMLElement>("button")?.focus();
  });
}
const moreButton = ref<HTMLButtonElement>();
const calendar = shallowRef<Calendar>();
/** A day in the calendar on which positions were opened, but none closed. */
const onlyCosts = computed(() => calendar.value?.days.some((d) => d.day === day.value && !d.trades));
const calendarLoading = ref(false);
const calendarError = ref<string>();
let latestCalendar = 0;
async function loadCalendar() {
  const asked = ++latestCalendar;
  const wanted = month.value;
  calendarError.value = undefined;
  if (wanted === undefined) {
    calendar.value = undefined;
    return;
  }
  calendarLoading.value = true;
  try {
    const loaded = await inTimeZone((timeZone) => api.journalCalendar(wanted, { filters: filters.value, timeZone }));
    if (asked === latestCalendar) calendar.value = loaded;
  } catch (e) {
    if (asked !== latestCalendar) return;
    // Not the results of the filter before under the new one.
    calendar.value = undefined;
    calendarError.value = errorKey(e);
  } finally {
    if (asked === latestCalendar) calendarLoading.value = false;
  }
}
watch(
  () => JSON.stringify([month.value === undefined ? days.value : "", filters.value, month.value, day.value]),
  () => void load(),
);
watch(
  () => JSON.stringify([filters.value, month.value]),
  () => void loadCalendar(),
);
onMounted(() => {
  void load();
  void loadCalendar();
});

/** Two fills of an order may have the same id; they differ by their place among each other. */
const rows = computed(() => {
  const fills = new Map<string, number>();
  return trades.value.map((trade): TradeRow & { trade: Trades["trades"][number] } => {
    const id = JSON.stringify([trade.account, trade.id, trade.time]);
    const fill = fills.get(id) ?? 0;
    fills.set(id, fill + 1);
    return {
      key: `${id} ${String(fill)}`,
      item: { kind: "deal", value: trade },
      account: trade.account,
      period: trade.period,
      trade,
    };
  });
});
onJournalSaved((account, positionId, entry) => {
  saves.push({ account, positionId, entry });
  trades.value = withSaves(trades.value, saves.length - 1);
  if (offers.value) {
    const known = new Set(offers.value.tags.map((tag) => tag.key));
    const added = entry.tags.filter((name) => !known.has(name)).map((name) => ({ key: name, name }));
    if (added.length) offers.value = { ...offers.value, tags: [...offers.value.tags, ...added] };
  }
  // For the marks on its days.
  void loadCalendar();
});

const bar = ref<InstanceType<typeof TradeFilterBar>>();
const card = ref<HTMLElement>();
const body = ref<HTMLElement>();
const drawer = ref<InstanceType<typeof TradeDrawer>>();
const shown = ref<string>();
</script>

<template>
  <div class="page">
    <div class="intro">
      <h1>{{ $t("journal.title") }}</h1>
      <p class="muted">{{ $t(isAdmin ? "journal.intro" : "journal.introViewer") }}</p>
    </div>

    <TradeFilterBar
      ref="bar"
      :days="month === undefined ? days : undefined"
      :filters="filters"
      :kinds="kinds"
      :offers="offers"
      @days="select({ days: $event })"
      @filter="(kind, keys) => select({ filters: { ...filters, [kind]: keys } })"
      @reset="select({ filters: noFilters })"
    >
      <div class="views" role="group" :aria-label="$t('journal.view')">
        <button
          type="button"
          class="btn btn--ghost btn--small"
          :aria-pressed="month === undefined"
          @click="select({ extra: {} })"
        >
          {{ $t("journal.list") }}
        </button>
        <button
          type="button"
          class="btn btn--ghost btn--small"
          :aria-pressed="month !== undefined"
          @click="month === undefined && openCalendar()"
        >
          {{ $t("journal.calendar") }}
        </button>
      </div>
    </TradeFilterBar>

    <p v-if="calendarError" class="tone-negative" role="alert">{{ $t(calendarError) }}</p>
    <JournalCalendar
      v-if="month !== undefined"
      :month="month"
      :data="calendar"
      :day="day"
      :loading="calendarLoading"
      @month="select({ extra: { calendar: $event } })"
      @day="pickDay"
    />

    <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
    <!-- Says that other trades have arrived and what they miss; the table itself is not announced. -->
    <div class="notices" role="status" aria-atomic="false">
      <p class="visually-hidden">
        {{ loading || !data ? "" : $t("journal.shown", { count: trades.length, total: data.total.trades }) }}
      </p>
      <IncompleteTrades :data="data" :months="month === undefined ? (filters.month ?? []) : []" />
    </div>
    <AppSpinner v-if="loading && !data" />
    <section
      v-else-if="data"
      ref="card"
      class="panel card"
      tabindex="-1"
      :aria-label="$t('journal.title')"
      :aria-busy="loading"
    >
      <h2 v-if="month !== undefined">{{ day === undefined ? monthName(locale, month) : dayName(locale, day) }}</h2>
      <p v-if="!trades.length" class="muted">{{ $t(onlyCosts ? "journal.onlyCosts" : "statistics.none") }}</p>
      <template v-else>
        <dl class="summary">
          <div>
            <dt>{{ $t("kpi.trades") }}</dt>
            <dd class="mono">{{ formatNumber(locale, data.total.trades, 0) }}</dd>
          </div>
          <div>
            <dt>{{ $t("kpi.winRate") }}</dt>
            <dd class="mono">
              {{ data.total.winRate === undefined ? $t("format.none") : formatPercent(locale, data.total.winRate) }}
            </dd>
          </div>
          <div>
            <dt>{{ $t("kpi.averageR") }}</dt>
            <dd>
              <SignedValue
                :value="data.total.averageR"
                :digits="2"
                :unit="data.total.averageR === undefined ? '' : 'R'"
              />
            </dd>
          </div>
          <div>
            <dt>{{ $t("kpi.net") }}</dt>
            <dd v-for="m in data.total.money" :key="m.currency"><SignedValue :value="m.net" /> {{ m.currency }}</dd>
          </div>
        </dl>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th scope="col">{{ $t("trade.closed") }}</th>
                <th scope="col">{{ $t("statistics.dimensions.account") }}</th>
                <th scope="col">{{ $t("table.instance") }}</th>
                <th scope="col">{{ $t("trade.symbol") }}</th>
                <th scope="col">{{ $t("trade.side") }}</th>
                <th scope="col" class="num">{{ $t("trade.net") }}</th>
                <th scope="col" class="num">{{ $t("trade.r") }}</th>
                <th scope="col">{{ $t("journal.tags") }}</th>
                <th scope="col">{{ $t("journal.note") }}</th>
                <th scope="col">
                  <span class="visually-hidden">{{ $t("table.actions") }}</span>
                </th>
              </tr>
            </thead>
            <tbody ref="body">
              <tr
                v-for="row in rows"
                :key="row.key"
                :class="{ selected: shown === row.key }"
                @click="drawer?.openFrom($event, row)"
              >
                <td class="mono">{{ formatDateTime(locale, row.trade.time) }}</td>
                <td>
                  <RouterLink
                    :to="{ name: 'account', params: { number: row.trade.account } }"
                    :data-tooltip="accountLabel({ displayName: row.trade.accountName, number: row.trade.account })"
                    >{{ row.trade.accountName }}</RouterLink
                  >
                </td>
                <td><InstanceName :name="row.trade.instance" :instance-ref="row.trade.ref" /></td>
                <td class="mono">{{ row.trade.symbol }}</td>
                <td>{{ $t(`trade.${row.trade.side}`) }}</td>
                <td class="num"><SignedValue :value="row.trade.net" /> {{ row.trade.currency }}</td>
                <td class="num"><SignedValue :value="row.trade.r" :digits="1" unit="R" /></td>
                <td>
                  <ul v-if="row.trade.tags.length" class="tags">
                    <li v-for="name in row.trade.tags" :key="name" class="pill tone-muted">{{ name }}</li>
                  </ul>
                </td>
                <td class="note">{{ row.trade.note }}</td>
                <td class="num">
                  <IconButton
                    icon="info"
                    :label="
                      $t('table.actionOn', {
                        action: $t('trade.details'),
                        name: `${row.trade.symbol}, ${formatDateTime(locale, row.trade.time)}, ${accountLabel({ displayName: row.trade.accountName, number: row.trade.account })}`,
                      })
                    "
                    :tooltip="$t('trade.details')"
                    variant="ghost"
                    small
                    @click="drawer?.open(row)"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="more">
          <span class="muted">{{ $t("journal.shown", { count: trades.length, total: data.total.trades }) }}</span>
          <button
            v-if="next !== undefined"
            ref="moreButton"
            type="button"
            class="btn btn--small"
            :aria-busy="loadingMore"
            :aria-disabled="loadingMore || loading"
            @click="loadMore()"
          >
            {{ $t("journal.more") }}
          </button>
          <span v-if="moreError" class="tone-negative" role="alert">{{ $t(moreError) }}</span>
        </div>
      </template>
    </section>
    <!-- Not in the card: a note being typed stays when a filter leaves no trades. -->
    <TradeDrawer ref="drawer" v-model:shown="shown" :rows="rows" :body="body" :fallback-focus="card" />
  </div>
</template>

<style scoped>
.intro {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-2);
}

.intro > *,
.card > p,
.card > h2 {
  margin: 0;
}

.views {
  display: flex;
  gap: var(--ww-space-1);
}

.notices {
  display: grid;
  gap: var(--ww-space-3);
}

.notices:not(:has(.banner)) {
  display: contents;
}

.card {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-4);
  min-width: 0;
  padding: var(--ww-space-5);
}

.card:focus {
  outline: none;
}

.card[aria-busy="true"] {
  opacity: 0.6;
}

.summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-3) var(--ww-space-6);
  margin: 0;
  font-size: var(--ww-size-sm);
}

.summary dt {
  color: var(--ww-text-muted);
  font-size: var(--ww-size-xs);
}

.summary dd {
  margin: 0;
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
}

tbody tr:last-child > * {
  border-bottom: 0;
}

thead th {
  color: var(--ww-text-muted);
  font-size: var(--ww-size-xs);
  font-weight: 600;
}

.num {
  text-align: right;
}

tbody tr {
  cursor: pointer;
}

tbody tr:hover,
tbody tr.selected {
  background: var(--ww-surface-raised);
}

tbody tr.selected > :first-child {
  box-shadow: inset 3px 0 0 var(--ww-accent);
}

.tags {
  display: flex;
  gap: var(--ww-space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

/* The beginning is enough here; the details have all of it. */
.note {
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.more {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-3);
  align-items: center;
  font-size: var(--ww-size-sm);
}
</style>

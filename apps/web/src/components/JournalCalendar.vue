<script setup lang="ts">
import type { JournalCalendar } from "@wickwatch/core";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { dayName, formatSigned, monthName, weekdayName } from "../format";
import AppIcon from "./AppIcon.vue";
import AppSpinner from "./AppSpinner.vue";
import IconButton from "./IconButton.vue";

/**
 * A month with the net result, number of trades and a mark for notes on each day trades closed on. A click on a day
 * emits it, to list its trades. The sign is always there as text, never the colour alone.
 */
const props = defineProps<{
  /** "2026-12" */
  month: string;
  /** Undefined until loaded; one of another month is not shown. */
  data: JournalCalendar | undefined;
  /** The day whose trades are listed. */
  day?: string | undefined;
  loading: boolean;
}>();
const emit = defineEmits<{ month: [month: string]; day: [day: string] }>();
const { t, locale } = useI18n();

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
const pad = (n: number) => String(n).padStart(2, "0");
const now = new Date();
/** Nothing has closed after it. */
const current = `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}`;
function move(by: number) {
  const [year = 0, month = 1] = props.month.split("-").map(Number);
  const to = new Date(Date.UTC(year, month - 1 + by));
  emit("month", `${String(to.getUTCFullYear()).padStart(4, "0")}-${pad(to.getUTCMonth() + 1)}`);
}

const loaded = computed(() => (props.data?.month === props.month ? props.data : undefined));
const byDay = computed(() => new Map(loaded.value?.days.map((d) => [d.day, d])));
/** The currency is named above the days when there is only one, else at each amount. */
const currencies = computed(() => [...new Set(loaded.value?.days.flatMap((d) => d.money.map((m) => m.currency)))]);
const weeks = computed(() => {
  const [year = 0, month = 1] = props.month.split("-").map(Number);
  const lead = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((lead + length) / 7) }, (_, week) =>
    WEEKDAYS.map((_day, column) => {
      const date = week * 7 + column - lead + 1;
      if (date < 1 || date > length) return undefined;
      const key = `${props.month}-${pad(date)}`;
      const found = byDay.value.get(key);
      if (!found) return { key, date };
      const nets = found.money.map((m) => m.net);
      const amounts = found.money.map(({ currency, net }) => {
        // Small amounts with decimals: rounded to 0 they would lose their sign.
        const text = formatSigned(locale.value, net, Math.abs(net) < 10 ? 2 : 0);
        return { currency, text, full: `${formatSigned(locale.value, net)} ${currency}` };
      });
      return {
        key,
        date,
        shown: {
          amounts,
          trades: found.trades,
          notes: found.notes,
          tone: nets.every((n) => n > 0) ? "day--positive" : nets.every((n) => n < 0) ? "day--negative" : "",
          label: [
            dayName(locale.value, key),
            ...amounts.map((a) => a.full),
            t("statistics.loaded", { count: found.trades }, found.trades),
            ...(found.notes ? [t("journal.notes", { count: found.notes }, found.notes)] : []),
          ].join(", "),
        },
      };
    }),
  );
});
</script>

<template>
  <section class="panel card" aria-labelledby="calendar-title" :aria-busy="loading">
    <div class="head">
      <IconButton icon="chevronLeft" :label="$t('journal.previousMonth')" variant="ghost" @click="move(-1)" />
      <h2 id="calendar-title" aria-live="polite">{{ monthName(locale, month) }}</h2>
      <IconButton
        icon="chevronRight"
        :label="$t('journal.nextMonth')"
        variant="ghost"
        :tooltip="month >= current ? $t('journal.noLaterMonth') : undefined"
        :aria-disabled="month >= current"
        :aria-describedby="month >= current ? 'no-later-month' : undefined"
        :data-tooltip-pin="month >= current ? '' : undefined"
        @click="month < current && move(1)"
      />
      <span v-if="month >= current" id="no-later-month" class="visually-hidden">{{ $t("journal.noLaterMonth") }}</span>
      <span v-if="currencies.length === 1" class="muted">{{
        $t("statistics.netIn", { currency: currencies[0] })
      }}</span>
    </div>
    <AppSpinner v-if="loading && !loaded" class="waiting" />
    <div v-if="loaded" class="scroll">
      <table>
        <thead>
          <tr>
            <th v-for="d in WEEKDAYS" :key="d" scope="col">
              <span aria-hidden="true">{{ weekdayName(locale, d, "short") }}</span>
              <span class="visually-hidden">{{ weekdayName(locale, d) }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(week, index) in weeks" :key="index">
            <td v-for="(d, column) in week" :key="column" :class="{ outside: !d }">
              <button
                v-if="d?.shown"
                type="button"
                class="day"
                :class="d.shown.tone"
                :aria-label="d.shown.label"
                :aria-pressed="day === d.key"
                @click="emit('day', d.key)"
              >
                <span class="day__date">
                  {{ d.date }}
                  <AppIcon v-if="d.shown.notes" name="edit" :size="12" />
                </span>
                <span v-for="a in d.shown.amounts" :key="a.currency" class="day__net mono"
                  >{{ a.text }}<template v-if="currencies.length > 1">{{ ` ${a.currency}` }}</template></span
                >
                <span class="day__trades">{{
                  $t("statistics.loaded", { count: d.shown.trades }, d.shown.trades)
                }}</span>
              </button>
              <span v-else-if="d" class="day day--none muted">{{ d.date }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="loaded" class="muted hint">{{ $t("journal.calendarHint", { timeZone: loaded.timeZone }) }}</p>
  </section>
</template>

<style scoped>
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

/* About as high as a month, so the page does not jump. */
.waiting {
  align-items: center;
  min-height: 460px;
}

.head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-2);
  align-items: center;
}

.head h2 {
  /* As wide as the longest month, so the arrow after it stays under the pointer. */
  min-width: 10em;
  margin: 0;
  text-align: center;
}

.hint {
  margin: 0;
  font-size: var(--ww-size-xs);
}

.scroll {
  position: relative;
  overflow-x: auto;
}

table {
  width: 100%;
  border-spacing: 2px;
  table-layout: fixed;
  font-size: var(--ww-size-xs);
}

th {
  padding: var(--ww-space-1);
  color: var(--ww-text-muted);
  font-weight: 600;
}

td {
  height: 76px;
  padding: 0;
  border-radius: var(--ww-radius-sm);
  background: var(--ww-inset);
  vertical-align: top;
}

.outside {
  background: none;
}

.day {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  width: 100%;
  height: 100%;
  padding: var(--ww-space-1) var(--ww-space-2);
  border: 1px solid transparent;
  border-radius: var(--ww-radius-sm);
  background: var(--ww-surface-raised);
  color: var(--ww-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.day--none {
  background: none;
  color: var(--ww-text-muted);
  cursor: default;
}

.day--positive {
  background: color-mix(in srgb, var(--ww-positive) 18%, var(--ww-surface));
}

.day--negative {
  background: color-mix(in srgb, var(--ww-negative) 18%, var(--ww-surface));
}

button.day:hover,
.day[aria-pressed="true"] {
  border-color: var(--ww-text);
}

.day__date {
  display: flex;
  justify-content: space-between;
  width: 100%;
}

.day__net {
  font-size: var(--ww-size-sm);
  font-weight: 600;
  white-space: nowrap;
}

.day__trades {
  margin-top: auto;
}

@media (max-width: 640px) {
  /* Room for amounts of four digits with their currency; the rest scrolls. */
  table {
    min-width: 630px;
  }

  .day {
    padding: var(--ww-space-1);
  }

  .day__net {
    font-size: var(--ww-size-xs);
  }
}
</style>

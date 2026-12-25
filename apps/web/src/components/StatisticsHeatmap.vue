<script setup lang="ts">
import type { HeatmapCell } from "@wickwatch/core";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { formatDateTime, formatSigned, weekdayName } from "../format";

/**
 * Weekdays by hours of the opening, coloured by the net result of one currency or the average R. A click on a cell
 * emits it, to filter by. The sign is always in it as text, never the colour alone, and so are the trades the value is
 * from: not all of the cell, when some are in another currency or without R.
 */
const props = defineProps<{
  cells: HeatmapCell[];
  /** Those of all trades shown, the one with the most trades first. */
  currencies: string[];
  /** Values from at least that many trades are bold: others may be chance. */
  fewTrades: number;
  /** The only weekday and hour chosen, if so. */
  chosen?: { weekday: string; hour: string } | undefined;
}>();
const emit = defineEmits<{ select: [cell: { weekday: string; hour: string }] }>();
const { t, locale } = useI18n();

/** "R" or a currency; the first currency when the one picked is not in the figures any more. */
const picked = ref<string>();
const metrics = computed(() => [
  ...props.currencies.map((currency) => ({ id: currency, label: t("statistics.netIn", { currency }) })),
  ...(props.cells.some((c) => c.averageR !== undefined) ? [{ id: "R", label: t("kpi.averageR") }] : []),
]);
const metric = computed(() => metrics.value.find((m) => m.id === picked.value)?.id ?? metrics.value[0]?.id);

function read(cell: HeatmapCell): { value?: number | undefined; trades: number } {
  if (metric.value === "R") return { value: cell.averageR, trades: cell.rTrades ?? 0 };
  const money = cell.money.find((m) => m.currency === metric.value);
  return { value: money?.net, trades: money?.trades ?? 0 };
}
const highest = computed(() => Math.max(...props.cells.map((c) => Math.abs(read(c).value ?? 0))));

const byPlace = computed(() => new Map(props.cells.map((c) => [`${c.weekday} ${c.hour}`, c])));
/** Monday to Friday, and the weekend when something was opened then. */
const weekdays = computed(() =>
  ["1", "2", "3", "4", "5", "6", "0"].filter(
    (day) => !["6", "0"].includes(day) || props.cells.some((c) => c.weekday === day),
  ),
);
/** From the first hour with trades to the last, so a quiet time shows as a gap. */
const hours = computed(() => {
  const used = props.cells.map((c) => Number(c.hour));
  const first = Math.min(...used);
  return Array.from({ length: Math.max(...used) - first + 1 }, (_, n) => String(first + n));
});

const clock = (hour: string) => formatDateTime(locale.value, new Date(2026, 0, 1, Number(hour)).toISOString(), "clock");
const rows = computed(() =>
  hours.value.map((hour) => ({
    hour,
    label: clock(hour),
    cells: weekdays.value.map((weekday) => {
      const cell = byPlace.value.get(`${weekday} ${hour}`);
      if (!cell) return { weekday };
      const { value, trades } = read(cell);
      const few = trades > 0 && trades < props.fewTrades;
      const partly = trades < cell.trades;
      // Small amounts with decimals: rounded to 0 they would lose their sign.
      const digits = metric.value === "R" || Math.abs(value ?? 0) < 10 ? 2 : 0;
      const strength = value === undefined || !highest.value ? 0 : Math.abs(value) / highest.value;
      const text = value === undefined ? t("format.none") : formatSigned(locale.value, value, digits);
      return {
        weekday,
        shown: {
          text,
          trades: partly ? `${String(trades)}/${String(cell.trades)}` : String(trades),
          sound: trades >= props.fewTrades,
          tone: (value ?? 0) < 0 ? "heat--negative" : "heat--positive",
          strength: `${String(Math.round(strength * 45))}%`,
          pressed: props.chosen?.weekday === weekday && props.chosen.hour === hour,
          label: [
            `${weekdayName(locale.value, Number(weekday))} ${clock(hour)}`,
            value === undefined ? text : `${text} ${metric.value ?? ""}`,
            partly
              ? t("statistics.coverage", { count: trades, total: cell.trades })
              : t("statistics.loaded", { count: trades }, trades),
            ...(few ? [t("statistics.few")] : []),
          ].join(", "),
        },
      };
    }),
  })),
);
</script>

<template>
  <div class="heatmap">
    <div v-if="metrics.length" class="metrics" role="group" :aria-label="$t('statistics.colourBy')">
      <button
        v-for="m in metrics"
        :key="m.id"
        type="button"
        class="btn btn--ghost btn--small"
        :aria-pressed="metric === m.id"
        @click="picked = m.id"
      >
        {{ m.label }}
      </button>
    </div>
    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">
              <span class="visually-hidden">{{ $t("statistics.dimensions.hour") }}</span>
            </th>
            <th v-for="day in weekdays" :key="day" scope="col">
              <span aria-hidden="true">{{ weekdayName(locale, Number(day), "short") }}</span>
              <span class="visually-hidden">{{ weekdayName(locale, Number(day)) }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.hour">
            <th scope="row" class="mono">{{ row.label }}</th>
            <td v-for="{ weekday, shown } in row.cells" :key="weekday">
              <button
                v-if="shown"
                type="button"
                class="heat mono"
                :class="[shown.tone, { 'heat--sound': shown.sound }]"
                :style="{ '--strength': shown.strength }"
                :aria-label="shown.label"
                :aria-pressed="shown.pressed"
                @click="emit('select', { weekday, hour: row.hour })"
              >
                {{ shown.text }}
                <span class="heat__trades">{{ shown.trades }}</span>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.heatmap,
.metrics {
  display: flex;
  gap: var(--ww-space-3);
}

.heatmap {
  flex-direction: column;
}

.metrics {
  flex-wrap: wrap;
  gap: var(--ww-space-1);
}

.scroll {
  position: relative;
  overflow-x: auto;
}

table {
  width: 100%;
  max-width: 900px;
  border-spacing: 2px;
  table-layout: fixed;
  font-size: var(--ww-size-xs);
}

th {
  padding: var(--ww-space-1);
  color: var(--ww-text-muted);
  font-weight: 600;
}

thead th:first-child {
  width: 72px;
}

tbody th {
  font-weight: 400;
  text-align: right;
  white-space: nowrap;
}

td {
  min-width: 52px;
  padding: 0;
  border-radius: var(--ww-radius-sm);
  background: var(--ww-inset);
}

/* Centred, unlike numbers in other tables: each cell is read on its own, not as a column of digits. */
.heat {
  display: block;
  width: 100%;
  min-height: var(--ww-touch-target);
  padding: var(--ww-space-1);
  border: 1px solid transparent;
  border-radius: var(--ww-radius-sm);
  background: color-mix(in srgb, var(--heat) var(--strength), var(--ww-surface));
  color: var(--ww-text);
  font-size: inherit;
  cursor: pointer;
}

.heat--positive {
  --heat: var(--ww-positive);
}

.heat--negative {
  --heat: var(--ww-negative);
}

.heat:hover,
.heat[aria-pressed="true"] {
  border-color: var(--ww-text);
}

.heat--sound {
  font-weight: 700;
}

.heat__trades {
  display: block;
}

@media (max-width: 640px) {
  /* Room for amounts of four digits; the rest scrolls. */
  table {
    min-width: 430px;
  }

  thead th:first-child {
    width: 44px;
  }

  .heat {
    padding: 2px 0;
  }
}
</style>

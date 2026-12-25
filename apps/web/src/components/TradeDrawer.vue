<script setup lang="ts">
import type { JournalEntry } from "@wickwatch/core";
import { computed, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import AppModal from "./AppModal.vue";
import TradeDetail, { type TradeItem } from "./TradeDetail.vue";

/** A row of the table next to the drawer. */
export interface TradeRow {
  /** Unique in the table, and the same after a refresh. */
  key: string;
  item: TradeItem;
  /** The account the trade is on; without it the details show no changes, chart and journal. */
  account?: string | undefined;
  /** The period of the trade's instance, for the chart. */
  period?: string | undefined;
}

/** The details of a row of a trade table, which stays usable next to them; Up and Down step through its rows. */
const props = defineProps<{
  /** In the order of the table. */
  rows: TradeRow[];
  /** The rows of the table: a click on another one keeps the drawer open, a click anywhere else closes it. */
  body?: HTMLElement | undefined;
  /** Gets the focus on closing when the button that opened the drawer is gone. */
  fallbackFocus?: HTMLElement | undefined;
}>();
const emit = defineEmits<{ saved: [row: TradeRow, entry: JournalEntry] }>();
/** The key of the row shown. */
const shown = defineModel<string | undefined>("shown");
const { t } = useI18n();

/** With the time it was opened, for the holding time of open positions. */
const selected = shallowRef<{ row: TradeRow; now: number }>();
const show = (row: TradeRow) => (selected.value = { row, now: Date.now() });
watch(selected, (now) => (shown.value = now?.row.key), { flush: "sync" });
/** By key: the lists are replaced on every refresh. -1 once the entry is gone (a closed position). */
const index = computed(() => {
  const key = selected.value?.row.key;
  return key === undefined ? -1 : props.rows.findIndex((row) => row.key === key);
});
const nav = computed(() => ({
  prev: index.value > 0,
  next: index.value >= 0 && index.value < props.rows.length - 1,
}));
const step = (by: number) => {
  const row = props.rows[index.value + by];
  if (index.value >= 0 && row) show(row);
};
const modal = ref<InstanceType<typeof AppModal>>();
/** The note or tags were changed and not saved. */
const dirty = ref(false);

/** Another trade, after asking when something typed would be lost; the one shown stays as it is. */
function open(row: TradeRow) {
  if (!selected.value || selected.value.row.key === row.key) show(row);
  else modal.value?.guard(() => show(row));
}
/** A click on a row (not on its buttons and links, nor when text was selected to copy). */
function openFrom(event: MouseEvent, row: TradeRow) {
  if (event.target instanceof Element && event.target.closest("button, a")) return;
  if (window.getSelection()?.isCollapsed === false) return;
  open(row);
}
defineExpose({ open, openFrom });

const title = computed(() => {
  const item = selected.value?.row.item;
  return item ? `${t(`trade.kind.${item.kind}`)} · ${item.value.symbol}` : "";
});
</script>

<template>
  <AppModal
    ref="modal"
    :open="selected !== undefined"
    :dirty="dirty"
    :title="title"
    drawer
    :nav="nav"
    :keep-open="body"
    :fallback-focus="fallbackFocus"
    @close="selected = undefined"
    @prev="step(-1)"
    @next="step(1)"
  >
    <TradeDetail
      v-if="selected"
      :item="selected.row.item"
      :now="selected.now"
      :account="selected.row.account"
      :period="selected.row.period"
      @dirty="dirty = $event"
      @saved="emit('saved', selected.row, $event)"
    />
  </AppModal>
</template>

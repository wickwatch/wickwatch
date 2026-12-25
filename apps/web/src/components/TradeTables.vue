<script setup lang="ts">
import type { AccountDeal, AccountOrder, AccountPosition, InstanceSummary } from "@wickwatch/core";
import { positionCosts, positionGross, tradeCosts } from "@wickwatch/core/money";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { TradeAction } from "../composables/useTradeActions";
import { formatDateTime, formatNumber, formatPercentValue, formatPrice } from "../format";
import AppModal from "./AppModal.vue";
import type { AttributedTrade } from "./AttributionDialog.vue";
import IconButton from "./IconButton.vue";
import InstanceName from "./InstanceName.vue";
import SignedValue from "./SignedValue.vue";
import TradeDetail, { type TradeItem } from "./TradeDetail.vue";

const props = defineProps<{
  kind: "positions" | "orders" | "deals";
  positions?: AccountPosition[];
  orders?: AccountOrder[];
  /** With `instance` and `manual` on the account page. */
  deals?: AccountDeal[];
  canClose?: boolean;
  /** Offer "cancel order" on pending orders. */
  canCancel?: boolean;
  /** Offer "not from this bot" (or "restore" when `excluded`). */
  canAttribute?: boolean;
  excluded?: boolean;
  /** Offer "assign instance" on positions and deals (account page). */
  canAssign?: boolean;
  busy?: ReadonlyMap<string, TradeAction>;
  /** Adds an "Instance" column (account page): each trade's `instance`, linked to its page. */
  instances?: InstanceSummary[] | undefined;
  /** The account the trades are on; with it the details show what changed on a position and its chart. */
  account?: string | undefined;
  /** Said when there are no trades; without it nothing is shown then. */
  empty?: string | undefined;
  /** The period of the instance the trades are from (instance page), for the chart; else from `instances`. */
  period?: string | undefined;
}>();
const emit = defineEmits<{
  /** Whether the details are open. */
  drawer: [open: boolean];
  close: [position: AccountPosition];
  cancel: [order: AccountOrder];
  attribution: [positionId: string];
  assign: [trade: AttributedTrade];
}>();
const { t, locale } = useI18n();

const price = (value: number | undefined) =>
  value === undefined ? t("format.none") : formatPrice(locale.value, value);
/** The expiry column only when an order has one. */
const expiring = computed(() => props.orders?.some((o) => o.expiresAt) ?? false);
const COLLAPSED_ROWS = 10;
const showAll = ref(false);
/** Newest first in the table; the chart shows the same deals oldest first. */
const allDeals = computed(() => [...(props.deals ?? [])].reverse());
const dealRows = computed(() => (showAll.value ? allDeals.value : allDeals.value.slice(0, COLLAPSED_ROWS)));
/** Risk and R columns only when at least one trade knows its initial stop. */
const withRisk = computed(() => props.deals?.some((d) => d.risk !== undefined) ?? false);
/** Costs of open positions only when the broker reports them, not as 0. */
const showPositionCosts = computed(() => props.positions?.some((p) => positionCosts(p) !== undefined) ?? false);
const showPositionR = computed(() => props.positions?.some((p) => p.r !== undefined) ?? false);
const byName = computed(() => new Map(props.instances?.map((i) => [i.name, i])));
const refOf = (name: string | undefined) => (name === undefined ? undefined : byName.value.get(name)?.ref);
/** The chart period of a trade: its instance's. */
const periodOf = (item: TradeItem) => {
  if (props.period !== undefined) return props.period;
  // Positions and deals name their instance on the account page.
  const name = "instance" in item.value ? item.value.instance : undefined;
  return name === undefined ? undefined : byName.value.get(name)?.period;
};

/** The row shown in the details drawer, with the time it was opened (for the holding time of open positions). */
const selected = ref<{ item: TradeItem; now: number }>();
const show = (item: TradeItem) => (selected.value = { item, now: Date.now() });
/** The rows of this table in its order, for stepping through them in the drawer. */
const rows = computed<TradeItem[]>(() => {
  if (props.kind === "positions") return (props.positions ?? []).map((value) => ({ kind: "position", value }));
  if (props.kind === "orders") return (props.orders ?? []).map((value) => ({ kind: "order", value }));
  return allDeals.value.map((value) => ({ kind: "deal", value }));
});
const selectedId = computed(() => selected.value?.item.value.id);
/** By id: the lists are replaced on every refresh. -1 once the entry is gone (a closed position). */
const index = computed(() => {
  const id = selectedId.value;
  return id === undefined ? -1 : rows.value.findIndex((row) => row.value.id === id);
});
const nav = computed(() => ({
  prev: index.value > 0,
  next: index.value >= 0 && index.value < rows.value.length - 1,
}));
const step = (by: number) => {
  const item = rows.value[index.value + by];
  if (index.value >= 0 && item) show(item);
};
/** A click on a row shows it in the drawer (not on its buttons and links, nor when text was selected to copy). */
function showRow(event: MouseEvent, item: TradeItem) {
  if (event.target instanceof Element && event.target.closest("button, a")) return;
  if (window.getSelection()?.isCollapsed === false) return;
  open(item);
}
/** Another trade in the drawer, after asking when something typed there would be lost; the one shown stays as it is. */
function open(item: TradeItem) {
  if (!selected.value || selectedId.value === item.value.id) show(item);
  else modal.value?.guard(() => show(item));
}
/** The focus goes back to the button that opened the drawer; when its row has gone meanwhile, to where the table is. */
async function close() {
  const inside = modal.value?.$el.contains(document.activeElement);
  selected.value = undefined;
  await nextTick();
  if (inside && document.activeElement === document.body) wrap.value?.focus();
}
const wrap = ref<HTMLElement>();
/** For a page that would take this component away with its last trade. */
watch(selected, (now, before) => {
  if (!now !== !before) emit("drawer", now !== undefined);
});
const modal = ref<InstanceType<typeof AppModal>>();
/** The note or tags in the drawer were changed and not saved. */
const dirty = ref(false);
/** The rows of the table shown: a click on another one keeps the drawer open, a click anywhere else closes it. */
const body = ref<HTMLElement>();
const detailTitle = computed(() => {
  const item = selected.value?.item;
  return item ? `${t(`trade.kind.${item.kind}`)} · ${item.value.symbol}` : "";
});
</script>

<template>
  <div ref="wrap" class="table-wrap" tabindex="-1">
    <!-- Here, not instead of this component: the drawer stays when the last row goes, e.g. a position that closed. -->
    <template v-if="!rows.length">
      <p v-if="empty" class="muted">{{ empty }}</p>
    </template>
    <table v-else-if="kind === 'positions'" class="table">
      <thead>
        <tr>
          <th v-if="instances" scope="col">{{ $t("table.instance") }}</th>
          <th scope="col">{{ $t("trade.opened") }}</th>
          <th scope="col">{{ $t("trade.side") }}</th>
          <th scope="col" class="num">{{ $t("trade.lots") }}</th>
          <th scope="col" class="num">{{ $t("trade.entry") }}</th>
          <th scope="col" class="num">{{ $t("trade.sl") }}</th>
          <th scope="col" class="num">{{ $t("trade.tp") }}</th>
          <th scope="col" class="num">{{ $t("trade.pnl") }}</th>
          <th v-if="showPositionCosts" scope="col" class="num">{{ $t("trade.costs") }}</th>
          <th v-if="showPositionR" scope="col" class="num">{{ $t("trade.r") }}</th>
          <th scope="col">
            <span class="visually-hidden">{{ $t("table.actions") }}</span>
          </th>
        </tr>
      </thead>
      <tbody ref="body">
        <tr
          v-for="p in positions"
          :key="p.id"
          :class="{ selected: selectedId === p.id }"
          @click="showRow($event, { kind: 'position', value: p })"
        >
          <td v-if="instances">
            <InstanceName :name="p.instance" :instance-ref="refOf(p.instance)" :manual="p.manual" />
          </td>
          <td class="mono">{{ formatDateTime(locale, p.openedAt) }}</td>
          <td>{{ $t(`trade.${p.side}`) }}</td>
          <td class="mono num">{{ formatNumber(locale, p.volume) }}</td>
          <td class="mono num">{{ price(p.entry) }}</td>
          <td class="mono num">{{ price(p.sl) }}</td>
          <td class="mono num">{{ price(p.tp) }}</td>
          <!-- As for closed trades: the P&L before costs, the costs next to it. -->
          <td class="num"><SignedValue :value="positionGross(p)" /></td>
          <td v-if="showPositionCosts" class="num"><SignedValue :value="positionCosts(p)" /></td>
          <td v-if="showPositionR" class="num"><SignedValue :value="p.r" :digits="1" unit="R" /></td>
          <td class="num">
            <div class="actions">
              <IconButton
                icon="info"
                :label="$t('trade.details')"
                variant="ghost"
                small
                @click="open({ kind: 'position', value: p })"
              />
              <IconButton
                v-if="canAttribute"
                :icon="excluded ? 'restore' : 'exclude'"
                :label="excluded ? $t('attribution.restore') : $t('attribution.exclude')"
                variant="ghost"
                small
                :disabled="busy?.has(p.id)"
                :aria-busy="busy?.get(p.id) === 'attribution'"
                @click="$emit('attribution', p.id)"
              />
              <IconButton
                v-if="canAssign"
                icon="assign"
                :label="$t('attribution.assign')"
                variant="ghost"
                small
                @click="$emit('assign', { ...p, positionId: p.id })"
              />
              <IconButton
                v-if="canClose && !excluded"
                icon="close"
                :label="$t('action.closePosition')"
                variant="danger"
                small
                :disabled="busy?.has(p.id)"
                :aria-busy="busy?.get(p.id) === 'close'"
                @click="$emit('close', p)"
              />
            </div>
          </td>
        </tr>
      </tbody>
    </table>

    <table v-else-if="kind === 'orders'" class="table">
      <thead>
        <tr>
          <th v-if="instances" scope="col">{{ $t("table.instance") }}</th>
          <th scope="col">{{ $t("trade.type") }}</th>
          <th scope="col">{{ $t("trade.side") }}</th>
          <th scope="col" class="num">{{ $t("trade.lots") }}</th>
          <th scope="col" class="num">{{ $t("trade.price") }}</th>
          <th scope="col" class="num">{{ $t("trade.sl") }}</th>
          <th scope="col" class="num">{{ $t("trade.tp") }}</th>
          <th v-if="expiring" scope="col">{{ $t("trade.expires") }}</th>
          <th scope="col">
            <span class="visually-hidden">{{ $t("table.actions") }}</span>
          </th>
        </tr>
      </thead>
      <tbody ref="body">
        <tr
          v-for="o in orders"
          :key="o.id"
          :class="{ selected: selectedId === o.id }"
          @click="showRow($event, { kind: 'order', value: o })"
        >
          <td v-if="instances"><InstanceName :name="o.instance" :instance-ref="refOf(o.instance)" /></td>
          <td>{{ $t(`trade.orderType.${o.type}`) }}</td>
          <td>{{ $t(`trade.${o.side}`) }}</td>
          <td class="mono num">{{ formatNumber(locale, o.volume) }}</td>
          <td class="mono num">{{ price(o.price) }}</td>
          <td class="mono num">{{ price(o.sl) }}</td>
          <td class="mono num">{{ price(o.tp) }}</td>
          <td v-if="expiring" class="mono">
            {{ o.expiresAt ? formatDateTime(locale, o.expiresAt) : $t("format.none") }}
          </td>
          <td class="num">
            <div class="actions">
              <IconButton
                icon="info"
                :label="$t('trade.details')"
                variant="ghost"
                small
                @click="open({ kind: 'order', value: o })"
              />
              <IconButton
                v-if="canCancel"
                icon="close"
                :label="$t('action.cancelOrder')"
                variant="danger"
                small
                :disabled="busy?.has(o.id)"
                :aria-busy="busy?.get(o.id) === 'cancel'"
                @click="$emit('cancel', o)"
              />
            </div>
          </td>
        </tr>
      </tbody>
    </table>

    <table v-else class="table">
      <thead>
        <tr>
          <th v-if="instances" scope="col">{{ $t("table.instance") }}</th>
          <th scope="col">{{ $t("trade.time") }}</th>
          <th scope="col">{{ $t("trade.side") }}</th>
          <th scope="col" class="num">{{ $t("trade.lots") }}</th>
          <th scope="col" class="num">{{ $t("trade.price") }}</th>
          <th scope="col" class="num">{{ $t("trade.pnl") }}</th>
          <th scope="col" class="num">{{ $t("trade.costs") }}</th>
          <th v-if="withRisk" scope="col" class="num">{{ $t("trade.risk") }}</th>
          <th v-if="withRisk" scope="col" class="num">{{ $t("trade.r") }}</th>
          <th scope="col">
            <span class="visually-hidden">{{ $t("table.actions") }}</span>
          </th>
        </tr>
      </thead>
      <tbody ref="body">
        <tr
          v-for="d in dealRows"
          :key="d.id"
          :class="{ selected: selectedId === d.id }"
          @click="showRow($event, { kind: 'deal', value: d })"
        >
          <td v-if="instances">
            <InstanceName :name="d.instance" :instance-ref="refOf(d.instance)" :manual="d.manual" />
          </td>
          <td class="mono">{{ formatDateTime(locale, d.time) }}</td>
          <td>{{ $t(`trade.${d.side}`) }}</td>
          <td class="mono num">{{ formatNumber(locale, d.volume) }}</td>
          <td class="mono num">{{ price(d.price) }}</td>
          <td class="num"><SignedValue :value="d.pnl" /></td>
          <td class="num"><SignedValue :value="tradeCosts(d)" /></td>
          <td v-if="withRisk" class="mono num">
            <span v-if="d.risk !== undefined" :data-tooltip="formatNumber(locale, d.risk)">{{
              d.riskPct === undefined ? formatNumber(locale, d.risk) : formatPercentValue(locale, d.riskPct)
            }}</span>
            <template v-else>{{ $t("format.none") }}</template>
          </td>
          <td v-if="withRisk" class="num"><SignedValue :value="d.r" :digits="1" unit="R" /></td>
          <td class="num">
            <div class="actions">
              <IconButton
                icon="info"
                :label="$t('trade.details')"
                variant="ghost"
                small
                @click="open({ kind: 'deal', value: d })"
              />
              <IconButton
                v-if="canAttribute"
                :icon="excluded ? 'restore' : 'exclude'"
                :label="excluded ? $t('attribution.restore') : $t('attribution.exclude')"
                variant="ghost"
                small
                :disabled="busy?.has(d.positionId)"
                :aria-busy="busy?.get(d.positionId) === 'attribution'"
                @click="$emit('attribution', d.positionId)"
              />
              <IconButton
                v-if="canAssign"
                icon="assign"
                :label="$t('attribution.assign')"
                variant="ghost"
                small
                @click="$emit('assign', d)"
              />
            </div>
          </td>
        </tr>
      </tbody>
    </table>
    <button
      v-if="kind === 'deals' && allDeals.length > COLLAPSED_ROWS"
      type="button"
      class="btn btn--ghost btn--small more"
      @click="showAll = !showAll"
    >
      {{ showAll ? $t("trade.showLess") : $t("trade.showAll", { count: allDeals.length }) }}
    </button>
    <AppModal
      ref="modal"
      :open="selected !== undefined"
      :dirty="dirty"
      :title="detailTitle"
      drawer
      :nav="nav"
      :keep-open="body"
      @close="close"
      @prev="step(-1)"
      @next="step(1)"
    >
      <TradeDetail
        v-if="selected"
        :item="selected.item"
        :now="selected.now"
        :account="account"
        :period="periodOf(selected.item)"
        @dirty="dirty = $event"
      />
    </AppModal>
  </div>
</template>

<style scoped>
.table-wrap:focus {
  outline: none;
}

.table-wrap {
  /* Positioned, so visually hidden headers stay inside the scroll box. */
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

/* The whole row opens its details; the shown one stays marked while the drawer is open. */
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

thead th {
  color: var(--ww-text-muted);
  font-size: var(--ww-size-xs);
  font-weight: 600;
}

.num {
  text-align: right;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--ww-space-2);
}

.more {
  margin-top: var(--ww-space-2);
}
</style>

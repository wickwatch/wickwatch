<script setup lang="ts">
import type { Exposure, ExposurePosition, ExposureSide } from "@wickwatch/core";
import { computed, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { api, errorKey } from "../api";
import { accountLabel, formatDateTime, formatDecimal, formatNumber, formatPercentValue } from "../format";
import { isAdmin } from "../session";
import AppIcon from "./AppIcon.vue";
import AppSpinner from "./AppSpinner.vue";

/**
 * What the open positions stand to lose at their stops: per account next to what is left until its loss limits, and per
 * market across accounts.
 */
const props = defineProps<{
  /** That of the overview: with a new one the risk is loaded again, from the same broker answers. */
  time: string;
}>();
const { t, locale } = useI18n();

const data = shallowRef<Exposure>();
const error = ref<string>();
let latest = 0;
watch(
  () => props.time,
  async () => {
    const asked = ++latest;
    try {
      const loaded = await api.exposure();
      if (asked !== latest) return;
      data.value = loaded;
      error.value = undefined;
    } catch (e) {
      if (asked !== latest) return;
      // A risk from before would look like the current one.
      data.value = undefined;
      error.value = errorKey(e);
    }
  },
  { immediate: true },
);

const nameOf = (number: string) => {
  const account = data.value?.accounts.find((a) => a.number === number);
  return account ? accountLabel(account) : number;
};
const currencyOf = (number: string) => data.value?.accounts.find((a) => a.number === number)?.currency ?? "";
const money = (amount: number, currency = "") => `${formatNumber(locale.value, amount)} ${currency}`.trim();
/** An account the user paused had no open position then; any other missing one may have some. */
const shown = computed(
  () =>
    !data.value ||
    data.value.positions.length > 0 ||
    data.value.missing.some(({ reason }) => reason !== "account_paused"),
);
const estimated = computed(() => data.value?.accounts.some((a) => a.limits.some((l) => l.approximate)));

const SIDES = ["buy", "sell"] as const;
const counts = (side: ExposureSide) =>
  [
    t("exposure.positions", { count: side.positions }, side.positions),
    t("exposure.accounts", { count: side.accounts }, side.accounts),
  ].join(", ");

const open = ref(new Set<string>());
function toggle(key: string) {
  const next = new Set(open.value);
  if (!next.delete(key)) next.add(key);
  open.value = next;
}
const byMarket = computed(() =>
  (data.value?.markets ?? []).map((m) => ({
    ...m,
    // A symbol can have the name of a market it is not in. Without the symbols, as they come and go with their positions.
    key: JSON.stringify([m.name, m.joined]),
    /** Whether the name does not say already which symbols they are. */
    named: m.symbols.join() !== m.name,
    own: (data.value?.positions ?? []).filter((p) => m.symbols.includes(p.symbol)),
  })),
);
const riskText = (p: ExposurePosition) =>
  p.risk === undefined ? t(`exposure.unknown.${p.unknown ?? "value"}`) : money(p.risk, currencyOf(p.account));
</script>

<template>
  <section v-if="shown" class="section" aria-labelledby="exposure-title">
    <h2 id="exposure-title">{{ $t("exposure.title") }}</h2>
    <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
    <AppSpinner v-else-if="!data" />
    <template v-else-if="data.positions.length">
      <p class="muted hint">{{ $t("exposure.hint") }}</p>
      <div class="panel table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th scope="col">{{ $t("exposure.account") }}</th>
              <th scope="col" class="num">{{ $t("exposure.title") }}</th>
              <th scope="col" class="num">{{ $t("exposure.ofEquity") }}</th>
              <th scope="col" class="num">{{ $t("exposure.left") }}</th>
              <th scope="col">{{ $t("exposure.openPositions") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in data.accounts" :key="a.number">
              <th scope="row">
                <RouterLink :to="{ name: 'account', params: { number: a.number } }">{{ accountLabel(a) }}</RouterLink>
                <span v-if="a.asOf" class="line muted">{{
                  $t("exposure.asOf", { time: formatDateTime(locale, a.asOf, "time") })
                }}</span>
              </th>
              <td class="num">
                <span class="mono">{{
                  a.unknown === a.positions ? $t("format.none") : money(a.risk, a.currency)
                }}</span>
              </td>
              <td class="num mono">
                {{
                  a.riskPct === undefined || a.unknown === a.positions
                    ? $t("format.none")
                    : formatPercentValue(locale, a.riskPct)
                }}
              </td>
              <td class="num">
                <template v-for="l in a.limits" :key="l.rule">
                  <span class="line">
                    {{ $t(`exposure.limits.${l.rule}`) }}:
                    <span class="mono">{{ l.approximate ? "≈ " : "" }}{{ money(l.left, a.currency) }}</span>
                  </span>
                  <span v-if="l.exceeded" class="line tone-negative">{{ $t("exposure.exceeded") }}</span>
                </template>
                <span v-if="!a.limits.length" class="muted">{{ $t("format.none") }}</span>
              </td>
              <td>
                {{ $t("exposure.positions", { count: a.positions }, a.positions) }}
                <span v-if="a.unknown" class="line tone-warning">{{
                  $t("exposure.unknownCount", { count: a.unknown }, a.unknown)
                }}</span>
                <span v-if="a.pendingOrders" class="line muted">{{
                  $t("exposure.pending", { count: a.pendingOrders }, a.pendingOrders)
                }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p v-if="estimated" class="muted hint">≈ {{ $t("challenge.approximate") }}</p>

      <div class="panel table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th scope="col">{{ $t("exposure.market") }}</th>
              <th v-for="s in SIDES" :key="s" scope="col" class="num">{{ $t(`trade.${s}`) }}</th>
            </tr>
          </thead>
          <tbody v-for="{ key, name, symbols, named, own, ...sides } in byMarket" :key="key">
            <tr>
              <th scope="row">
                <button type="button" class="toggle" :aria-expanded="open.has(key)" @click="toggle(key)">
                  <AppIcon name="chevronDown" class="toggle__chevron" :size="16" />
                  {{ name }}
                </button>
                <span v-if="named" class="line muted symbols">{{ symbols.join(", ") }}</span>
              </th>
              <td v-for="s in SIDES" :key="s" class="num">
                <template v-if="sides[s]">
                  <span v-for="r in sides[s].risk" :key="r.currency" class="line mono">{{
                    money(r.amount, r.currency)
                  }}</span>
                  <span class="line muted">{{ counts(sides[s]) }}</span>
                  <span v-if="sides[s].unknown" class="line tone-warning">{{
                    $t("exposure.unknownCount", { count: sides[s].unknown }, sides[s].unknown)
                  }}</span>
                </template>
                <span v-else class="muted">{{ $t("format.none") }}</span>
              </td>
            </tr>
            <template v-if="open.has(key)">
              <tr v-for="p in own" :key="`${p.account} ${p.id}`" class="position">
                <td>
                  <RouterLink v-if="p.ref" :to="{ name: 'instance', params: { ref: p.ref } }">{{
                    p.instance
                  }}</RouterLink>
                  <template v-else>{{ p.instance ?? $t("statistics.noInstance") }}</template>
                  <span class="line muted">{{ [...(named ? [p.symbol] : []), nameOf(p.account)].join(" · ") }}</span>
                </td>
                <td v-for="s in SIDES" :key="s" class="num">
                  <template v-if="p.side === s">
                    <span class="line" :class="p.risk === undefined ? 'tone-warning' : 'mono'">{{ riskText(p) }}</span>
                    <span class="line muted">{{ `${$t("trade.lots")}: ${formatDecimal(locale, p.volume, 2)}` }}</span>
                  </template>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <p v-if="isAdmin" class="hint">
        <RouterLink :to="{ name: 'accounts' }">{{ $t("exposure.editMarkets") }}</RouterLink>
      </p>
    </template>
    <p v-if="data?.missing.length" class="muted hint">
      {{ $t("exposure.missing", { accounts: data.missing.map(accountLabel).join(", ") }) }}
    </p>
  </section>
</template>

<style scoped>
.section {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-4);
  min-width: 0;
}

.section h2,
.section p {
  margin: 0;
}

.hint {
  font-size: var(--ww-size-sm);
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
  padding: var(--ww-space-3) var(--ww-space-4);
  border-bottom: 1px solid var(--ww-border);
  text-align: left;
  vertical-align: top;
  white-space: nowrap;
}

tbody:last-child tr:last-child > * {
  border-bottom: 0;
}

thead th {
  color: var(--ww-text-muted);
  font-size: var(--ww-size-xs);
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

tbody th {
  font-weight: 600;
}

.num {
  text-align: right;
}

.line {
  display: block;
}

.line.muted,
.line.tone-warning,
.line.tone-negative {
  font-size: var(--ww-size-xs);
  font-weight: 400;
}

.position td:first-child {
  padding-left: var(--ww-space-8);
}

.symbols {
  max-width: 16rem;
  padding-left: var(--ww-space-5);
  white-space: normal;
}

.toggle {
  display: inline-flex;
  gap: var(--ww-space-1);
  align-items: center;
  min-height: var(--ww-touch-target);
  /* Into the padding of the cell, so the row stays as high as the others. */
  margin: calc(-1 * var(--ww-space-3)) 0;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.toggle__chevron {
  flex: none;
  transform: rotate(-90deg);
  transition: transform 0.15s;
}

.toggle[aria-expanded="true"] .toggle__chevron {
  transform: none;
}

@media (prefers-reduced-motion: reduce) {
  .toggle__chevron {
    transition: none;
  }
}
</style>

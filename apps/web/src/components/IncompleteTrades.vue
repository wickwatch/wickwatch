<script setup lang="ts">
import type { Statistics } from "@wickwatch/core";
import { tradingDayKey } from "@wickwatch/core/trading-day";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { accountLabel, formatDateTime } from "../format";
import AppBanner from "./AppBanner.vue";

/** What a selection of closed trades misses: accounts that are not up to date, and months cut off by the time range. */
const props = defineProps<{
  data: Pick<Statistics, "range" | "timeZone" | "incomplete"> | undefined;
  /** The months filtered by. */
  months: readonly string[];
}>();
const { locale } = useI18n();
/** Whether the time range begins within or after a chosen month, so that some of its trades are not counted. */
const monthCutOff = computed(() => {
  const { range, timeZone: zone } = props.data ?? {};
  if (!range?.from || !zone) return false;
  const first = tradingDayKey(new Date(range.from), "00:00", zone).slice(0, 7);
  return props.months.some((key) => key <= first);
});
const older = computed(() =>
  props.data?.incomplete
    .filter((a) => a.older)
    .map(accountLabel)
    .join(", "),
);
const behind = computed(
  () =>
    props.data?.incomplete.flatMap((a) =>
      a.until ? [{ account: accountLabel(a), until: a.until, paused: a.paused }] : [],
    ) ?? [],
);
</script>

<template>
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
</template>

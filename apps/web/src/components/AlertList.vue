<script setup lang="ts">
import type { Alert } from "@wickwatch/core";
import { alertMessageKey } from "@wickwatch/core/rules";
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { formatDateTime, formatNumber } from "../format";
import AppBanner from "./AppBanner.vue";

const props = defineProps<{ alerts: Alert[] }>();
const { t, locale } = useI18n();
const TONES = { error: "negative", warning: "warning", info: "positive" } as const;

const amount = ({ params }: Alert, key: "risk" | "left") =>
  `${formatNumber(locale.value, Number(params[key]))} ${params["currency"] ?? ""}`.trim();
const message = (alert: Alert) =>
  t(`alert.${alertMessageKey(alert)}`, {
    ...alert.params,
    subject: alert.subject,
    ...(alert.code === "account_error" ? { reason: t(`error.adapter.${String(alert.params["reason"])}`) } : {}),
    ...(alert.params["rule"] !== undefined ? { rule: t(`challenge.rule.${String(alert.params["rule"])}`) } : {}),
    ...(alert.params["since"] !== undefined
      ? { since: formatDateTime(locale.value, String(alert.params["since"])) }
      : {}),
    ...(alert.params["last"] !== undefined ? { last: formatDateTime(locale.value, String(alert.params["last"])) } : {}),
    ...(alert.code === "account_open_risk"
      ? {
          risk: amount(alert, "risk"),
          left: `${alert.params["approximate"] ? "≈ " : ""}${amount(alert, "left")}`,
        }
      : {}),
  });

/**
 * For screen readers: the alerts that came while the page was open. Only those, as the figures in one that stands
 * change with every poll.
 */
const news = ref("");
const keyOf = (alert: Alert) => `${alert.code}:${alert.subject}`;
watch(
  () => props.alerts,
  (now, before) => {
    const known = new Set(before.map(keyOf));
    const added = now.filter((a) => !known.has(keyOf(a)));
    if (added.length) news.value = added.map((a) => `${t(`alert.level.${a.level}`)}: ${message(a)}`).join(" ");
    // Emptied, so the same alert is announced again when it comes back.
    else if (now.length < before.length) news.value = "";
  },
);
</script>

<template>
  <!-- Always there: a live region that comes with its text is not announced. -->
  <p class="visually-hidden" role="status">{{ news }}</p>
  <section v-if="alerts.length" class="alerts" :aria-label="$t('overview.alerts')">
    <AppBanner
      v-for="alert in alerts"
      :key="keyOf(alert)"
      :tone="TONES[alert.level]"
      :title="$t(`alert.level.${alert.level}`)"
    >
      <span>{{ message(alert) }}</span>
      <!-- Bot output stays untranslated. -->
      <span v-if="alert.params['detail']" class="alert__detail mono">{{ alert.params["detail"] }}</span>
    </AppBanner>
  </section>
</template>

<style scoped>
.alerts {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-2);
}

.alert__detail {
  color: var(--ww-text-muted);
  font-size: var(--ww-size-xs);
}
</style>

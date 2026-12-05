<script setup lang="ts">
import type { GlobalPause } from "@wickwatch/core";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { api } from "../api";
import type { Notice } from "../composables/notice";
import { useAsyncAction } from "../composables/useAsyncAction";
import { formatWhen } from "../format";
import AppBanner from "./AppBanner.vue";
import IconButton from "./IconButton.vue";

/** Says that wickwatch is paused, since when, by whom and until when; admins resume it here. */
const props = defineProps<{ pause: GlobalPause; canAct: boolean }>();
const emit = defineEmits<{ notice: [notice: Notice] }>();
const { t, locale } = useI18n();
const { busy, run, error } = useAsyncAction();

const text = computed(() => {
  const since = formatWhen(locale.value, props.pause.since);
  const { by, until } = props.pause;
  return [
    by ? t("pause.bannerBy", { since, by }) : t("pause.banner", { since }),
    until ? t("pause.bannerUntil", { until: formatWhen(locale.value, until) }) : t("pause.bannerOpen"),
  ].join(" ");
});

async function resume() {
  let failed: string[] = [];
  let leftStopped: string[] = [];
  let notStopped: string[] = [];
  await run(async () => {
    ({ failed, leftStopped, notStopped } = await api.resume());
  });
  // Bots that stay stopped, or run on an emergency-stopped account, need the user: named, and no plain success.
  const stillStopped = [
    ...(failed.length ? [t("pause.notStarted", { names: failed.join(", ") })] : []),
    ...(leftStopped.length ? [t("pause.leftStopped", { names: leftStopped.join(", ") })] : []),
    ...(notStopped.length ? [t("pause.notStoppedAgain", { names: notStopped.join(", ") })] : []),
  ];
  emit(
    "notice",
    error.value
      ? { tone: "negative", text: t("pause.resumeFailed", { reason: t(error.value) }) }
      : { tone: stillStopped.length ? "negative" : "positive", text: [t("pause.resumed"), ...stillStopped].join(" ") },
  );
}
</script>

<template>
  <AppBanner tone="warning" :title="$t('pause.bannerTitle')" role="status">
    <span>{{ text }}</span>
    <template v-if="canAct" #actions>
      <IconButton
        icon="play"
        :label="$t('pause.resume')"
        show-label
        variant="primary"
        :aria-busy="busy"
        :disabled="busy"
        @click="resume"
      />
    </template>
  </AppBanner>
</template>

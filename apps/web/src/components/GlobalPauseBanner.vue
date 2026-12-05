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
  await run(async () => {
    ({ failed } = await api.resume());
  });
  emit(
    "notice",
    error.value
      ? { tone: "negative", text: t("pause.resumeFailed", { reason: t(error.value) }) }
      : failed.length
        ? { tone: "negative", text: `${t("pause.resumed")} ${t("pause.notStarted", { names: failed.join(", ") })}` }
        : { tone: "positive", text: t("pause.resumed") },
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

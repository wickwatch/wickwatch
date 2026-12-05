<script setup lang="ts">
import type { GlobalPause } from "@wickwatch/core";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { api } from "../api";
import { useAsyncAction } from "../composables/useAsyncAction";
import { formatWhen } from "../format";
import AppBanner from "./AppBanner.vue";
import IconButton from "./IconButton.vue";

/** Says that wickwatch is paused, since when, by whom and until when; admins resume it here. */
const props = defineProps<{ pause: GlobalPause; canAct: boolean }>();
const emit = defineEmits<{ resumed: [message: string]; failed: [message: string] }>();
const { t, locale } = useI18n();
const { busy, run, error } = useAsyncAction();

const text = computed(() => {
  const since = formatWhen(locale.value, props.pause.since);
  const parts = [
    props.pause.by ? t("pause.bannerBy", { since, by: props.pause.by }) : t("pause.banner", { since }),
    t("pause.bannerInstances", { count: props.pause.instances.length }, props.pause.instances.length),
    props.pause.until
      ? t("pause.bannerUntil", { until: formatWhen(locale.value, props.pause.until) })
      : t("pause.bannerOpen"),
  ];
  return parts.join(" ");
});

function resume() {
  void run(async () => {
    await api.resume();
    emit("resumed", t("pause.resumed"));
  }).then(() => {
    if (error.value) emit("failed", t("pause.resumeFailed", { reason: t(error.value) }));
  });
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

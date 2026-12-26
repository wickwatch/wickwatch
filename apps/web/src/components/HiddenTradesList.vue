<script setup lang="ts">
import type { HiddenTrades } from "@wickwatch/core";
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { formatDateTime } from "../format";
import { isAdmin } from "../session";
import IconButton from "./IconButton.vue";

/** The deleted bots and instances left out of the statistics, folded; admins bring them back here. */
const props = defineProps<{
  hidden: HiddenTrades[];
  busy: boolean;
  /** The entry being brought back. */
  showing: number | undefined;
}>();
const emit = defineEmits<{ show: [entry: HiddenTrades, name: string] }>();
const { t, locale } = useI18n();
const sinceOf = (h: HiddenTrades) => t("statistics.hiddenSince", { time: formatDateTime(locale.value, h.since) });
/** Tells apart instances of the same name on different accounts, and a bot from its instance. */
const nameOf = (h: HiddenTrades) =>
  t("statistics.hiddenName", {
    kind: t(`statistics.dimensions.${h.dimension}`),
    name: h.account ? `${h.name} · ${h.account}` : h.name,
  });
/** Two hidden bots have one name when they were filed under it since: then with the time. */
const fullName = (h: HiddenTrades) =>
  props.hidden.some((o) => o.id !== h.id && nameOf(o) === nameOf(h)) ? `${nameOf(h)} (${sinceOf(h)})` : nameOf(h);
const summary = ref<HTMLElement>();
defineExpose({ focus: () => summary.value?.focus() });
</script>

<template>
  <details v-if="hidden.length" class="panel hidden">
    <summary ref="summary">{{ $t("statistics.hiddenCount", { count: hidden.length }) }}</summary>
    <p class="muted">{{ $t("statistics.hiddenHint") }}</p>
    <ul>
      <li v-for="h in hidden" :key="h.id">
        <span class="hidden__name">
          {{ nameOf(h) }}
          <span class="muted">{{ sinceOf(h) }}</span>
        </span>
        <IconButton
          v-if="isAdmin"
          icon="restore"
          :label="$t('table.actionOn', { action: $t('statistics.show'), name: fullName(h) })"
          small
          :disabled="busy"
          :aria-busy="showing === h.id"
          @click="emit('show', h, fullName(h))"
        />
      </li>
    </ul>
  </details>
</template>

<style scoped>
.hidden {
  padding: var(--ww-space-2) var(--ww-space-5);
  font-size: var(--ww-size-sm);
}

summary {
  padding: var(--ww-space-3) 0;
  cursor: pointer;
}

p,
ul {
  margin: var(--ww-space-1) 0 0;
  padding: 0;
}

li {
  display: flex;
  gap: var(--ww-space-3);
  justify-content: space-between;
  align-items: center;
  padding: var(--ww-space-2) 0;
}

.hidden__name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.hidden__name > .muted {
  display: block;
  font-size: var(--ww-size-xs);
}
</style>

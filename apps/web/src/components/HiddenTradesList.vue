<script setup lang="ts">
import type { HiddenTrades } from "@wickwatch/core";
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { formatDateTime } from "../format";
import { isAdmin } from "../session";
import IconButton from "./IconButton.vue";

/** The deleted bots and instances left out of the statistics, folded; admins bring them back here. */
defineProps<{ hidden: HiddenTrades[]; busy: boolean }>();
const emit = defineEmits<{ show: [entry: HiddenTrades] }>();
const { locale } = useI18n();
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
          {{ h.account ? `${h.name} · ${h.account}` : h.name }}
          <span class="muted">{{ $t("statistics.hiddenSince", { time: formatDateTime(locale, h.since) }) }}</span>
        </span>
        <IconButton
          v-if="isAdmin"
          icon="restore"
          :label="$t('table.actionOn', { action: $t('statistics.show'), name: h.name })"
          small
          :disabled="busy"
          @click="emit('show', h)"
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

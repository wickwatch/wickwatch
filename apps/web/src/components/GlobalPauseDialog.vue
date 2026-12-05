<script setup lang="ts">
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { api } from "../api";
import type { Notice } from "../composables/notice";
import { useAsyncAction } from "../composables/useAsyncAction";
import AppModal from "./AppModal.vue";

/**
 * Asks before pausing wickwatch: it stops every bot, and positions stay open. An end time is optional (local time of
 * the browser, sent as UTC); without it the pause lasts until it is resumed.
 */
const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; paused: [notice: Notice] }>();
const { t } = useI18n();
const { busy, error, run } = useAsyncAction();
const until = ref("");
/** The earliest end it accepts: now, as a local datetime-local value. */
const min = ref("");

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    until.value = "";
    error.value = undefined;
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    min.value = now.toISOString().slice(0, 16);
  },
);

function pause() {
  void run(async () => {
    const { stopped, failed } = await api.pause(until.value ? new Date(until.value).toISOString() : undefined);
    const done = t("pause.done", { count: stopped.length }, stopped.length);
    emit(
      "paused",
      failed.length
        ? { tone: "negative", text: `${done} ${t("pause.notStopped", { names: failed.join(", ") })}` }
        : { tone: "positive", text: done },
    );
  });
}
</script>

<template>
  <AppModal :open="open" :title="$t('pause.title')" @close="emit('close')">
    <template #default="{ close }">
      <form class="form" novalidate @submit.prevent="pause">
        <p>{{ $t("pause.message") }}</p>
        <label class="field">
          {{ $t("pause.until") }}
          <input v-model="until" type="datetime-local" class="input" :min="min" />
          <span class="field__hint">{{ $t("pause.untilHint") }}</span>
        </label>
        <div class="buttons">
          <button type="submit" class="btn btn--danger" :disabled="busy" :aria-busy="busy">
            {{ $t("pause.confirmAction") }}
          </button>
          <button type="button" class="btn btn--ghost" @click="close()">{{ $t("action.cancel") }}</button>
        </div>
        <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
      </form>
    </template>
  </AppModal>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-4);
  min-width: 0;
}

.form p {
  margin: 0;
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-2);
}
</style>

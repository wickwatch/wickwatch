<script setup lang="ts">
import type { Markets } from "@wickwatch/core";
import { MARKETS, marketName } from "@wickwatch/core/rules";
import { computed, onMounted, ref, shallowRef } from "vue";
import { useI18n } from "vue-i18n";
import { api, errorKey } from "../api";
import { useAsyncAction } from "../composables/useAsyncAction";
import { isAdmin } from "../session";
import AppModal from "./AppModal.vue";
import AppSpinner from "./AppSpinner.vue";
import IconButton from "./IconButton.vue";

/** Which symbols are the same market, for the open risk. Edited by symbol, so none can be in two of them. */
const { t } = useI18n();
const data = shallowRef<Markets>();
const loadError = ref<string>();
const load = async () => {
  try {
    data.value = await api.markets();
    loadError.value = undefined;
  } catch (e) {
    loadError.value = errorKey(e);
  }
};
onMounted(() => void load());

const markets = computed(() => {
  const symbols = new Map<string, string[]>();
  for (const { market, symbol } of data.value?.assigned ?? [])
    symbols.set(market, [...(symbols.get(market) ?? []), symbol]);
  return [...symbols].map(([name, own]) => ({ name, symbols: own.join(", ") }));
});

/** Shown in the form, or on the card when a save fails after the form was closed. */
const { busy, error, notice, run } = useAsyncAction();
/** The market typed for each symbol, while the form is open; empty for none. */
const drafts = ref<{ symbol: string; market: string }[]>();
const savedMarket = (symbol: string) => data.value?.assigned.find((a) => a.symbol === symbol)?.market ?? "";
const dirty = computed(() => drafts.value?.some((d) => marketName(d.market) !== savedMarket(d.symbol)) ?? false);
const names = computed(() => [
  ...new Set((drafts.value ?? []).map((d) => marketName(d.market)).filter((name) => name !== "")),
]);

function edit() {
  if (busy.value) return;
  void run(async () => {
    // Anew: with an older list, saving would undo what was changed elsewhere meanwhile.
    data.value = await api.markets();
    drafts.value = data.value.symbols.map((symbol) => ({ symbol, market: savedMarket(symbol) }));
  });
}
function close() {
  drafts.value = undefined;
  error.value = undefined;
}
const save = () =>
  run(
    async () => {
      data.value = await api.saveMarkets((drafts.value ?? []).filter((d) => marketName(d.market)));
      close();
    },
    { done: () => t("markets.saved") },
  );
</script>

<template>
  <section class="panel card" aria-labelledby="markets-title">
    <div class="card__head">
      <h2 id="markets-title">{{ $t("markets.title") }}</h2>
      <!-- Not disabled while it loads: it would lose the focus, which the dialog gives back to it. -->
      <IconButton
        v-if="isAdmin && data"
        icon="edit"
        :label="$t('markets.edit')"
        show-label
        :aria-disabled="busy"
        :aria-busy="busy && !drafts"
        @click="edit"
      />
    </div>
    <p class="muted hint">{{ $t("markets.hint") }}</p>
    <p v-if="loadError" class="tone-negative" role="alert">{{ $t(loadError) }}</p>
    <AppSpinner v-else-if="!data" />
    <p v-if="error && !drafts" class="tone-negative" role="alert">{{ $t(error) }}</p>
    <p v-if="data && !markets.length" class="muted">{{ $t("markets.none") }}</p>
    <dl v-else-if="markets.length" class="markets">
      <div v-for="m in markets" :key="m.name">
        <dt>{{ m.name }}</dt>
        <dd class="muted">{{ m.symbols }}</dd>
      </div>
    </dl>
    <p role="status" class="muted status">{{ notice }}</p>

    <AppModal :open="drafts !== undefined" :title="$t('markets.edit')" :dirty="dirty" @close="close">
      <template #default="{ close: cancel }">
        <form v-if="drafts" class="form" @submit.prevent="save">
          <p class="muted hint">{{ $t(drafts.length ? "markets.formHint" : "markets.noSymbols") }}</p>
          <div v-if="drafts.length" class="rows">
            <span class="rows__head">{{ $t("markets.symbol") }}</span>
            <span class="rows__head">{{ $t("markets.market") }}</span>
            <template v-for="d in drafts" :key="d.symbol">
              <span class="rows__symbol">{{ d.symbol }}</span>
              <input
                v-model="d.market"
                class="input"
                type="text"
                list="market-names"
                autocomplete="off"
                :maxlength="MARKETS.name"
                :readonly="busy"
                :aria-label="$t('markets.marketOf', { symbol: d.symbol })"
              />
            </template>
          </div>
          <datalist id="market-names">
            <option v-for="name in names" :key="name" :value="name"></option>
          </datalist>
          <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
          <div class="buttons">
            <button type="submit" class="btn btn--primary" :disabled="busy || !dirty" :aria-busy="busy">
              {{ $t("action.save") }}
            </button>
            <button type="button" class="btn btn--ghost" @click="cancel()">{{ $t("action.cancel") }}</button>
          </div>
        </form>
      </template>
    </AppModal>
  </section>
</template>

<style scoped>
.card,
.form {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-4);
  min-width: 0;
}

.card {
  padding: var(--ww-space-5);
}

.card__head,
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-3);
  align-items: center;
}

.card__head {
  justify-content: space-between;
}

p,
dl,
dd {
  margin: 0;
}

.hint,
.markets,
.status {
  font-size: var(--ww-size-sm);
}

.status:empty {
  display: none;
}

.markets {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-2);
}

dt {
  font-weight: 600;
}

dd,
.rows__symbol {
  overflow-wrap: anywhere;
}

.rows {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: var(--ww-space-2) var(--ww-space-3);
  align-items: center;
  font-size: var(--ww-size-sm);
}

.rows__head {
  color: var(--ww-text-muted);
  font-size: var(--ww-size-xs);
  font-weight: 600;
}

@media (max-width: 640px) {
  .card__head > .btn {
    width: 100%;
  }
}
</style>

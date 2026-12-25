<script setup lang="ts">
import type { Statistics, StatisticsOption } from "@wickwatch/core";
import { tagKey } from "@wickwatch/core/rules";
import { computed, nextTick, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { api } from "../api";
import {
  FIXED,
  RANGES,
  useTradeLabels,
  type FilterKind,
  type Filters,
  type Range,
} from "../composables/useTradeFilters";
import AppIcon from "./AppIcon.vue";
import FilterSelect from "./FilterSelect.vue";

/** Time range and filters of closed trades, with a chip per chosen value. The slot is for buttons next to the range. */
const props = defineProps<{
  days: Range;
  filters: Filters;
  /** The filters shown, in this order. */
  kinds: readonly FilterKind[];
  /** What bots, instances, symbols, months and tags there are; undefined until known. */
  offers: (Pick<Statistics, "bots" | "instances" | "symbols" | "months"> & { tags?: string[] }) | undefined;
}>();
const emit = defineEmits<{
  days: [days: Range];
  filter: [kind: FilterKind, keys: string[]];
  reset: [];
}>();
const { t, locale } = useI18n();
const { labelOf } = useTradeLabels();

const accounts = shallowRef<{ number: string; displayName: string }[]>([]);
onMounted(() => {
  // Only for the filter; without them the page still shows all accounts.
  api.accounts().then(
    (list) => (accounts.value = list),
    () => undefined,
  );
});

/** All bots and instances seen so far: a chosen one keeps its name without trades in a new range. */
const seen = new Map<string, StatisticsOption>();
const seenKey = (d: FilterKind, key: string) => `${d} ${key}`;
watch(
  () => props.offers,
  (now) => {
    for (const o of now?.bots ?? []) seen.set(seenKey("bot", o.key), o);
    for (const o of now?.instances ?? []) seen.set(seenKey("instance", o.key), o);
  },
  { immediate: true, flush: "sync" },
);
/** A chosen value the server did not name, e.g. from a bookmark: bots and instances have their name in the key. */
function unlisted(d: FilterKind, key: string): StatisticsOption {
  const known = seen.get(seenKey(d, key));
  if (known) return known;
  if (d !== "bot" && d !== "instance") return { key, name: key };
  try {
    const parts = JSON.parse(key) as unknown;
    if (Array.isArray(parts) && parts.length > 1) return { key, name: String(parts.at(-1)) };
    if (Array.isArray(parts)) return { key };
  } catch {
    // Not a key of wickwatch: shown as it is.
  }
  return { key, name: key };
}
/** What each filter offers: what has trades in the range and accounts, and what is chosen. */
const filterFields = computed(() =>
  props.kinds
    .map((d) => {
      const offered: Partial<Record<FilterKind, StatisticsOption[] | undefined>> = {
        bot: props.offers?.bots,
        instance: props.offers?.instances,
        symbol: props.offers?.symbols,
        month: props.offers?.months,
        tag: props.offers?.tags?.map((name) => ({ key: name, name })),
        account: accounts.value.map((a) => ({ key: a.number, name: a.displayName, account: a.number })),
      };
      const listed = offered[d] ?? FIXED[d]?.map((key) => ({ key })) ?? [];
      // A tag is the same in every spelling; the address may have another one than the journal.
      const chosen = (props.filters[d] ?? []).map((key) =>
        d === "tag" ? (listed.find((o) => tagKey(o.key) === tagKey(key))?.key ?? key) : key,
      );
      const missing = chosen.filter((key) => !listed.some((o) => o.key === key)).map((key) => unlisted(d, key));
      const all = [...listed, ...missing];
      const options = all.map((o) => ({ key: o.key, label: labelOf(d, o, all) }));
      // The newest month first: it is the one looked for most.
      if (d === "month") options.sort((a, b) => b.key.localeCompare(a.key));
      else if (!FIXED[d]) options.sort((a, b) => a.label.localeCompare(b.label, locale.value));
      return { kind: d, options, chosen };
    })
    .filter((f) => f.kind !== "account" || f.options.length > 1 || f.chosen.length),
);
const chips = computed(() =>
  filterFields.value.flatMap(({ kind, options, chosen }) =>
    options.filter((o) => chosen.includes(o.key)).map((o) => ({ ...o, kind })),
  ),
);
/** With its filter: weekday and time of day both have an unknown one, bot and instance both "No instance". */
const chipLabel = (chip: { kind: FilterKind; label: string }) =>
  `${t(`statistics.dimensions.${chip.kind}`)}: ${chip.label}`;
const chipList = ref<HTMLElement>();
const fields = ref<HTMLElement>();
const focusFilters = () => fields.value?.querySelector<HTMLElement>("button")?.focus();
defineExpose({ focus: focusFilters });
/** The focus goes to the next chip, or to the filters: the button that had it is gone. */
async function refocus(index: number) {
  await nextTick();
  const left = chipList.value?.querySelectorAll<HTMLElement>(".chip") ?? [];
  const next = left[Math.min(index, left.length - 1)];
  if (next) next.focus();
  else focusFilters();
}
async function choose(kind: FilterKind, keys: string[]) {
  emit("filter", kind, keys);
  await nextTick();
  // With a single account its filter goes with the last value, and the focus with it.
  if (!filterFields.value.some((f) => f.kind === kind)) focusFilters();
}
function removeChip({ kind, key }: { kind: FilterKind; key: string }, index: number) {
  const chosen = filterFields.value.find((f) => f.kind === kind)?.chosen ?? [];
  emit(
    "filter",
    kind,
    chosen.filter((k) => k !== key),
  );
  void refocus(index);
}
function reset() {
  emit("reset");
  void refocus(0);
}
</script>

<template>
  <div class="filters">
    <div class="buttons" role="group" :aria-label="$t('instance.range')">
      <button
        v-for="r in RANGES"
        :key="r"
        type="button"
        class="btn btn--ghost btn--small"
        :aria-pressed="days === r"
        @click="$emit('days', r)"
      >
        {{ r === "all" ? $t("instance.allTime") : $t("instance.days", { days: r }) }}
      </button>
    </div>
    <slot></slot>
  </div>
  <div ref="fields" class="fields">
    <FilterSelect
      v-for="f in filterFields"
      :key="f.kind"
      :label="$t(`statistics.dimensions.${f.kind}`)"
      :all-label="$t(`statistics.all.${f.kind}`)"
      :options="f.options"
      :loaded="f.kind === 'tag' ? !!offers?.tags : !!offers"
      :model-value="f.chosen"
      @update:model-value="choose(f.kind, $event)"
    />
  </div>
  <div v-if="chips.length" ref="chipList" class="buttons" role="group" :aria-label="$t('statistics.filters')">
    <button
      v-for="(c, index) in chips"
      :key="`${c.kind} ${c.key}`"
      type="button"
      class="btn btn--small chip"
      :aria-label="$t('statistics.removeFilter', { filter: chipLabel(c) })"
      @click="removeChip(c, index)"
    >
      {{ chipLabel(c) }}
      <AppIcon name="close" :size="14" />
    </button>
    <button type="button" class="btn btn--ghost btn--small" @click="reset()">
      {{ $t("statistics.reset") }}
    </button>
  </div>
</template>

<style scoped>
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-4);
  align-items: flex-end;
}

.fields {
  display: grid;
  /* At most four in a row, so the eight filters of the statistics fill two; two in a row on a phone. */
  grid-template-columns: repeat(auto-fill, minmax(min(max(150px, 22%), 100%), 1fr));
  gap: var(--ww-space-3) var(--ww-space-4);
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-1);
}
</style>

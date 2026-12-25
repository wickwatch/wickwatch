<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";

interface Option {
  key: string;
  label: string;
}

/**
 * A field to choose any number of values, looking like a select: a button that opens a list of checkboxes. None chosen
 * means all (`allLabel`). Each change applies at once and the list stays open; Escape, a click outside or tabbing on
 * closes it.
 */
const props = defineProps<{
  label: string;
  allLabel: string;
  options: Option[];
  /** Whether the options are known; before that an empty list says nothing about the trades. */
  loaded: boolean;
}>();
const chosen = defineModel<string[]>({ required: true });

const open = ref(false);
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const id = useId();
/** Anchored to the right edge where the list would leave the window. */
const atEnd = ref(false);

/** Those there when the list was opened stay in place: one could go once unticked, and the focus with it. */
const kept = ref<Option[]>([]);
const shown = computed(() => {
  const now = new Map(props.options.map((o) => [o.key, o]));
  const old = kept.value.map((o) => now.get(o.key) ?? o);
  return [...old, ...props.options.filter((o) => !old.some((k) => k.key === o.key))];
});

const single = computed(() =>
  chosen.value.length === 1 ? props.options.find((o) => o.key === chosen.value[0])?.label : undefined,
);

async function show() {
  atEnd.value = false;
  kept.value = props.options;
  open.value = true;
  await nextTick();
  if ((list.value?.getBoundingClientRect().right ?? 0) > document.documentElement.clientWidth) atEnd.value = true;
}
function toggle(key: string) {
  chosen.value = chosen.value.includes(key) ? chosen.value.filter((k) => k !== key) : [...chosen.value, key];
}
function onEscape() {
  if (!open.value) return;
  open.value = false;
  trigger.value?.focus();
}
function onFocusOut(event: FocusEvent) {
  // Without a target the focus went nowhere (a click on the list's edge, another window).
  if (event.relatedTarget && !root.value?.contains(event.relatedTarget as Node)) open.value = false;
}
function onOutside(event: PointerEvent) {
  if (!root.value?.contains(event.target as Node)) open.value = false;
}
watch(open, (isOpen) =>
  isOpen ? document.addEventListener("pointerdown", onOutside) : document.removeEventListener("pointerdown", onOutside),
);
onBeforeUnmount(() => document.removeEventListener("pointerdown", onOutside));
</script>

<template>
  <div ref="root" class="field filter" @keydown.esc="onEscape" @focusout="onFocusOut">
    <span :id="`${id}-label`">{{ label }}</span>
    <button
      :id="`${id}-value`"
      ref="trigger"
      type="button"
      class="input filter__button"
      :aria-labelledby="`${id}-label ${id}-value`"
      :aria-expanded="open"
      :aria-controls="open ? `${id}-list` : undefined"
      @click="open ? (open = false) : show()"
    >
      {{ !chosen.length ? allLabel : (single ?? $t("statistics.chosen", { count: chosen.length })) }}
    </button>
    <div
      v-if="open"
      :id="`${id}-list`"
      ref="list"
      class="filter__list panel"
      :class="{ 'filter__list--end': atEnd }"
      role="group"
      :aria-labelledby="`${id}-label`"
    >
      <label v-for="o in shown" :key="o.key" class="filter__option">
        <input type="checkbox" :checked="chosen.includes(o.key)" @change="toggle(o.key)" />
        {{ o.label }}
      </label>
      <span v-if="!shown.length" class="filter__option muted">{{
        $t(loaded ? "statistics.noOptions" : "statistics.notLoaded")
      }}</span>
    </div>
  </div>
</template>

<style scoped>
.filter {
  position: relative;
}

/* The chevron of a select (base.css), which only selects get there. */
.filter__button {
  overflow: hidden;
  padding-right: calc(var(--ww-space-3) + 20px);
  background-image:
    linear-gradient(45deg, transparent 50%, currentColor 50%),
    linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position:
    calc(100% - var(--ww-space-3) - 9px) 55%,
    calc(100% - var(--ww-space-3) - 4px) 55%;
  background-size: 5px 5px;
  background-repeat: no-repeat;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.filter__list {
  position: absolute;
  top: calc(100% + var(--ww-space-1));
  left: 0;
  z-index: 10;
  overflow-y: auto;
  min-width: 100%;
  max-width: min(360px, 90vw);
  max-height: min(360px, 60vh);
  padding: var(--ww-space-1);
  border-color: var(--ww-border-strong);
  border-radius: var(--ww-radius-lg);
  box-shadow: 0 8px 24px color-mix(in srgb, var(--ww-bg) 70%, transparent);
}

.filter__list--end {
  right: 0;
  left: auto;
}

.filter__option {
  display: flex;
  align-items: center;
  gap: var(--ww-space-2);
  min-height: var(--ww-control);
  padding: var(--ww-space-1) var(--ww-space-3);
  border-radius: var(--ww-radius-md);
  overflow-wrap: anywhere;
}

label.filter__option {
  cursor: pointer;
}

label.filter__option:hover {
  background: var(--ww-surface-raised);
}

@media (pointer: coarse) {
  .filter__option {
    min-height: var(--ww-touch-target);
  }
}
</style>

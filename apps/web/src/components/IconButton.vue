<script setup lang="ts">
import { computed } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";
import type { IconName } from "../icons";
import AppIcon from "./AppIcon.vue";

/**
 * A button with an icon (BRAND.md, "Buttons and icons"). Icon only by default, with the label as tooltip and accessible
 * name; `showLabel` adds the text for primary page actions and destructive ones outside table rows. `tooltip` shows
 * other text than the label, e.g. the description an info button reveals; `false` none, where the icon is clear
 * (a dialog's head). On phones, page and section heads put their
 * buttons below the heading with their text (see BRAND.md, "Consistency").
 * With `to` it is a link that looks the same, for actions that open a page (edit).
 */
const props = withDefaults(
  defineProps<{
    icon: IconName;
    label: string;
    showLabel?: boolean;
    variant?: "default" | "ghost" | "primary" | "danger";
    small?: boolean;
    type?: "button" | "submit";
    to?: RouteLocationRaw | undefined;
    tooltip?: string | false | undefined;
  }>(),
  {
    showLabel: false,
    variant: "default",
    small: false,
    type: "button",
    to: undefined,
    tooltip: undefined,
  },
);
/** A tooltip only where the visible text does not already say it all. */
const tip = computed(() => {
  if (props.tooltip === false) return undefined;
  return props.tooltip ?? (props.showLabel ? undefined : props.label);
});
/** Shared by the link and the button, so both look and read the same. */
const attrs = computed(() => ({
  class: [
    "btn",
    {
      "btn--icon": !props.showLabel,
      "btn--small": props.small,
      "btn--ghost": props.variant === "ghost",
      "btn--primary": props.variant === "primary",
      "btn--danger": props.variant === "danger",
    },
  ],
  "aria-label": props.showLabel ? undefined : props.label,
  "data-tooltip": tip.value,
}));
</script>

<template>
  <RouterLink v-if="to" :to="to" v-bind="attrs">
    <AppIcon :name="icon" :size="small ? 16 : 18" />
    <span v-if="showLabel" class="btn__text">{{ label }}</span>
  </RouterLink>
  <button v-else :type="type" v-bind="attrs">
    <AppIcon :name="icon" :size="small ? 16 : 18" />
    <span v-if="showLabel" class="btn__text">{{ label }}</span>
  </button>
</template>

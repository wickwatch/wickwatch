<script setup lang="ts">
import type { AccountState, InstanceStatus } from "@wickwatch/core";
import { computed } from "vue";

/**
 * `stopFailed`: the instance was to be stopped but still runs, which matters more than anything else.
 * `connectionLost`: the instance runs but has no broker connection, which matters more than "running".
 * `silent`: the instance runs but its bot gives no sign of life although its market is open.
 * `notCreated`: wickwatch has a configuration for the instance but no container yet.
 * `paused`: its schedule holds it stopped (weekend, holiday, news); a stop on purpose, not a problem. The server sets
 * it only while the instance is not up.
 */
const props = defineProps<{
  instance?: InstanceStatus | undefined;
  account?: AccountState;
  stopFailed?: boolean;
  connectionLost?: boolean;
  silent?: boolean;
  notCreated?: boolean;
  paused?: boolean;
}>();

const TONES: Record<string, string> = {
  running: "tone-positive",
  stopped: "tone-negative",
  error: "tone-negative",
  restarting: "tone-warning",
  attention: "tone-warning",
  unknown: "tone-muted",
  idle: "tone-muted",
  stopFailed: "tone-negative",
  connectionLost: "tone-warning",
  silent: "tone-negative",
  notCreated: "tone-muted",
  paused: "tone-muted",
};

const status = computed(() =>
  props.notCreated
    ? "notCreated"
    : props.stopFailed
      ? "stopFailed"
      : props.paused
        ? "paused"
        : props.instance === "running" && props.connectionLost
          ? "connectionLost"
          : props.instance === "running" && props.silent
            ? "silent"
            : (props.instance ?? props.account ?? "unknown"),
);
const tone = computed(() => TONES[status.value] ?? "tone-muted");
</script>

<template>
  <!-- Colour plus text: the status never depends on colour alone. -->
  <span class="pill" :class="tone">{{ account ? $t(`account.state.${account}`) : $t(`status.${status}`) }}</span>
</template>

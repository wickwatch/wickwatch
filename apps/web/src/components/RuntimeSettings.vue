<script setup lang="ts">
import type { ManagedInstance, SettingsRollout } from "@wickwatch/core";
import { onlySettingsDiffer } from "@wickwatch/core/rules";
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { api, codeKey, errorKey } from "../api";
import { useAsyncAction } from "../composables/useAsyncAction";
import { settingsText } from "../instance-state";
import { currentUser, isAdmin } from "../session";
import ConfirmDialog from "./ConfirmDialog.vue";

/**
 * The instances that differ from what they would get now only in runtime settings (e.g. the memory limit), to apply
 * them all at once, like "update all" for the platform version. Hidden while there is nothing to apply or report.
 */
/** How often the card asks again while "apply to all" runs. */
const POLL_MS = 2000;
/**
 * The rollout (its start) whose result this browser still has to show, also after the page was left or reloaded; per
 * user, so on a shared browser nobody gets the result of someone else's.
 */
const storageKey = () => `ww-settings-result:${currentUser.value?.username ?? ""}`;
const { t, locale } = useI18n();
const { busy, error, notice, run } = useAsyncAction();
const instances = ref<ManagedInstance[]>([]);
const rollout = ref<SettingsRollout>();
const confirming = ref(false);

const affected = computed(() => instances.value.filter(onlySettingsDiffer));
const names = computed(() => affected.value.map((i) => i.name).join(", "));
const applying = computed(() => rollout.value?.running === true);
const progress = computed(() => {
  const r = rollout.value;
  if (!r?.running) return "";
  const done = r.updated.length + r.skipped.length;
  const total = done + r.pending.length + (r.current ? 1 : 0);
  return r.current
    ? t("runtimeSettings.applying", { done, total, name: r.current })
    : t("runtimeSettings.applyingStart", { total }, total);
});

function resultText(r: SettingsRollout): string {
  const parts = [
    r.updated.length
      ? t("runtimeSettings.applied", { names: r.updated.join(", ") })
      : t("runtimeSettings.nothingApplied"),
  ];
  for (const s of r.skipped) {
    parts.push(t(`platform.skipped.${s.reason}`, { name: s.name, error: s.error ? t(codeKey(s.error)) : "" }));
  }
  return parts.join(" ");
}

function awaited(): string | null {
  try {
    return localStorage.getItem(storageKey());
  } catch {
    // Storage not available.
    return null;
  }
}
function setAwaited(startedAt: string | undefined) {
  try {
    if (startedAt) localStorage.setItem(storageKey(), startedAt);
    else localStorage.removeItem(storageKey());
  } catch {
    // Storage not available: the result shows only if the page stays open.
  }
}

/** The rollout (its start) this page watches; the stored one may be unavailable. */
let watched: string | undefined;
function watch(startedAt: string | undefined) {
  watched = startedAt;
  setAwaited(startedAt);
}

let timer: ReturnType<typeof setTimeout> | undefined;
let left = false;
onUnmounted(() => {
  left = true;
  clearTimeout(timer);
});

async function load() {
  const [list, progressed] = await Promise.all([api.managedInstances(), api.settingsRollout()]);
  instances.value = list;
  rollout.value = progressed.rollout;
}
/** Loads, and says what the rollout did once it is done: once, and only while somebody looks. */
async function update() {
  const wasApplying = applying.value;
  await load();
  if (left) return;
  error.value = undefined;
  const r = rollout.value;
  const mine = watched ?? awaited() ?? undefined;
  if (r && !r.running && r.startedAt === mine) notice.value = resultText(r);
  // Only on the open page: on a later visit the restart may be long past, and the rollout somebody else's.
  else if (!r && wasApplying) error.value = "runtimeSettings.resultLost";
  // Another rollout followed the watched one between two polls: its result is not this one's.
  else if (r && wasApplying && r.startedAt !== mine) error.value = "runtimeSettings.resultReplaced";
  // Keeps the watched rollout while another one runs, so that one's result is never shown as its own. On opening the
  // page, a stored one that no longer runs is over: the running one is watched from here on.
  if (!r?.running) watch(undefined);
  else if (!mine || (!watched && !wasApplying)) watch(r.startedAt);
}
/** Asks again while it runs. */
function poll() {
  clearTimeout(timer);
  if (!applying.value || left) return;
  timer = setTimeout(() => {
    void (async () => {
      try {
        await update();
      } catch (e) {
        // Shown until the next round, which tries again, succeeds.
        error.value = errorKey(e);
      }
      poll();
    })();
  }, POLL_MS);
}
onMounted(() => void run(update).then(poll));

function applyAll() {
  confirming.value = false;
  // The ones the dialog named.
  const confirmed = affected.value.map((i) => i.name);
  void run(async () => {
    rollout.value = await api.applySettings(confirmed);
    watch(rollout.value.startedAt);
  }).then(poll);
}
</script>

<template>
  <section v-if="affected.length || applying || notice || error" class="panel card" aria-labelledby="settings-title">
    <h2 id="settings-title">{{ $t("runtimeSettings.title") }}</h2>
    <p v-if="applying" role="status" aria-live="polite">{{ progress }}</p>
    <template v-else-if="affected.length">
      <p>{{ $t("runtimeSettings.intro") }}</p>
      <ul>
        <li v-for="i in affected" :key="i.name">
          <RouterLink :to="{ name: 'instance-config', params: { ref: i.name } }" class="mono">{{ i.name }}</RouterLink>
          <span class="muted"> · {{ settingsText($t, locale, i) }}</span>
        </li>
      </ul>
      <div v-if="isAdmin">
        <button type="button" class="btn btn--primary" :disabled="busy" :aria-busy="busy" @click="confirming = true">
          {{ $t("runtimeSettings.applyAll") }}
        </button>
      </div>
    </template>
    <p v-if="notice" class="tone-positive" role="status">{{ notice }}</p>
    <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
    <ConfirmDialog
      v-if="isAdmin"
      :open="confirming"
      :title="$t('runtimeSettings.applyAll')"
      :message="$t('runtimeSettings.confirm', { names })"
      :confirm-label="$t('runtimeSettings.applyAll')"
      @confirm="applyAll"
      @cancel="confirming = false"
    />
  </section>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-2);
}

.card p,
.card ul {
  margin: 0;
}

.mono {
  overflow-wrap: anywhere;
}
</style>

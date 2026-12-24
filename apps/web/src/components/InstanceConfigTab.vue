<script setup lang="ts">
import type {
  Algo,
  InstanceConfig,
  ParameterSchema,
  ParameterTemplate,
  Schedule,
  SilenceSettings,
} from "@wickwatch/core";
import { validateParameters } from "@wickwatch/core/parameters";
import { isUp, splitImage } from "@wickwatch/core/rules";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import { api, errorKey, type ManagedInstanceDetail } from "../api";
import { useAccountSizeWarning } from "../composables/useAccountSizeWarning";
import { useAsyncAction } from "../composables/useAsyncAction";
import { formatDateTime } from "../format";
import { isOtherVersion, isOutdated, outdatedText } from "../instance-state";
import { parameterTitle } from "../parameter-label";
import { isAdmin } from "../session";
import { system } from "../system";
import AppBanner from "./AppBanner.vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import IconButton from "./IconButton.vue";
import LogRuleList from "./LogRuleList.vue";
import ParameterList from "./ParameterList.vue";
import RiskNote from "./RiskNote.vue";
import TemplateApplyDialog from "./TemplateApplyDialog.vue";
import TemplateSaveDialog from "./TemplateSaveDialog.vue";

/**
 * The "Configuration" tab of an instance. `managed` is set when wickwatch keeps the configuration; otherwise only the
 * runtime's `labels` are known.
 */
const props = defineProps<{
  managed?: ManagedInstanceDetail | undefined;
  labels?: Record<string, string> | undefined;
  /** It was to be stopped but still runs: without a start, wickwatch stops it after a deploy, too. */
  stopFailed?: boolean;
}>();
const emit = defineEmits<{ changed: [] }>();
const { t, locale } = useI18n();
const route = useRoute();

const { busy, running: deploying, error, notice, run } = useAsyncAction();
/** Deploy action waiting for confirmation. */
const pending = ref<{ start: boolean }>();
const algos = ref<Algo[]>([]);
/** Parameter files come in the config adapter's first format, e.g. .cbotset. */
const format = computed(() => (system.value?.parameterFormats ?? [])[0]);
const saved = computed(() => (typeof route.query["saved"] === "string" ? route.query["saved"] : undefined));

/** The schedules to choose from; the instance's own are `managed.scheduleIds`. */
const schedules = ref<Schedule[]>([]);
const chosen = ref<number[]>([]);
const own = () => props.managed?.scheduleIds ?? [];
// By value: every reload brings new objects, and saving one setting must not discard an unsaved change to another.
watch([() => props.managed?.name, () => own().join()], () => (chosen.value = [...own()]), { immediate: true });
const sameSchedules = computed(
  () => chosen.value.length === own().length && chosen.value.every((id) => own().includes(id)),
);
const scheduleNames = computed(
  () =>
    schedules.value
      .filter((s) => own().includes(s.id))
      .map((s) => s.name)
      .join(", ") || t("schedules.noneChosen"),
);

/** The edited settings for a silent instance; `managed.silence` are the saved ones. */
const silence = ref<SilenceSettings>({ reaction: "alert", withOpenPosition: false });
watch(
  [() => props.managed?.name, () => props.managed?.silence.reaction, () => props.managed?.silence.withOpenPosition],
  () => {
    const saved = props.managed?.silence;
    if (saved) silence.value = { ...saved };
  },
  { immediate: true },
);
const sameSilence = computed(() => {
  const saved = props.managed?.silence;
  return saved?.reaction === silence.value.reaction && saved.withOpenPosition === silence.value.withOpenPosition;
});

const logRules = computed(() => props.managed?.algoLogRules ?? []);

onMounted(async () => {
  try {
    [algos.value, schedules.value] = await Promise.all([api.algos(), api.schedules()]);
  } catch (e) {
    error.value = errorKey(e);
  }
  // Only a hint: without it the banner stays away.
  const platform = (await api.platform().catch(() => undefined))?.platform;
  platformImage.value = platform?.image;
  downloading.value = platform?.download === "running";
});

function setLogRules(enabled: boolean) {
  const name = props.managed?.name;
  if (name === undefined) return;
  void run(
    async () => {
      await api.setInstanceLogRules(name, enabled);
      emit("changed");
    },
    { as: "logRules", done: () => t(enabled ? "logRules.instanceOn" : "logRules.instanceOff", { name }) },
  );
}

function saveSilence() {
  const name = props.managed?.name;
  if (name === undefined) return;
  const settings = { ...silence.value };
  void run(
    async () => {
      await api.setInstanceSilence(name, settings);
      emit("changed");
    },
    { as: "silence", done: () => t("silence.saved", { name }) },
  );
}

function saveSchedules() {
  const name = props.managed?.name;
  if (name === undefined) return;
  const ids = [...chosen.value];
  void run(
    async () => {
      await api.setInstanceSchedules(name, ids);
      emit("changed");
    },
    { as: "schedule", done: () => t(ids.length ? "schedules.instanceSet" : "schedules.instanceCleared") },
  );
}

/** The parameter templates of the instance's algo; admins only, viewers get no values to apply. */
const templates = ref<ParameterTemplate[]>([]);
const algoName = computed(() => props.managed?.config.algo.name);
async function loadTemplates() {
  if (!isAdmin.value || algoName.value === undefined) return;
  try {
    templates.value = await api.parameterTemplates(algoName.value);
  } catch (e) {
    error.value = errorKey(e);
  }
}
watch(algoName, loadTemplates, { immediate: true });
const applying = ref(false);
/** The version being saved as a template. */
const templateFrom = ref<InstanceConfig>();

function applied(savedVersion: number) {
  applying.value = false;
  notice.value = t("templates.applied", { version: savedVersion });
  emit("changed");
}
function templateSaved(message: string) {
  templateFrom.value = undefined;
  notice.value = message;
  void loadTemplates();
}

const deployment = computed(() => props.managed?.deployment);

/** The image new instances get; an instance on another one can be updated to it (it keeps its own otherwise). */
const platformImage = ref<string>();
/** The runtime is still fetching it: an update would wait for the download (and could run into a proxy timeout). */
const downloading = ref(false);
const tagOf = (image: string) => splitImage(image).tag ?? image;
const otherImage = computed(() => {
  const own = deployment.value?.managed ? deployment.value.image : undefined;
  return own && platformImage.value && own !== platformImage.value
    ? { own: tagOf(own), platform: tagOf(platformImage.value) }
    : undefined;
});
const updatingImage = ref(false);
async function updateImage() {
  const name = props.managed?.name;
  const image = platformImage.value;
  updatingImage.value = false;
  if (!name || !image) return;
  await run(() => api.deployInstance(name, false, image), {
    done: (result) => t("deploy.imageUpdated", { version: tagOf(image), status: t(`status.${result.status}`) }),
    as: "image",
  });
  emit("changed");
}
const version = computed(() => props.managed?.config.version ?? 0);
/** The container runs another configuration or other runtime settings than it would get now. */
const outdated = computed(() => isOutdated(props.managed));
const running = computed(() => isUp(deployment.value?.status));

const confirmTitle = computed(() => {
  if (!deployment.value) return pending.value?.start ? t("deploy.createAndStart") : t("deploy.create");
  if (running.value && !pending.value?.start) return t("deploy.applyRestart", { version: version.value });
  return pending.value?.start
    ? t("deploy.applyAndStart", { version: version.value })
    : t("deploy.apply", { version: version.value });
});
const confirmMessage = computed(() => {
  const v = { version: version.value };
  const what = !deployment.value
    ? t(pending.value?.start ? "deploy.confirmCreateStart" : "deploy.confirmCreate", v)
    : props.stopFailed && !pending.value?.start
      ? t("deploy.confirmApplyStopFailed", v)
      : running.value
        ? t("deploy.confirmApplyRunning", v)
        : t(pending.value?.start ? "deploy.confirmApplyStart" : "deploy.confirmApply", v);
  return `${what} ${pending.value?.start || running.value ? t("deploy.elsewhere") : ""}`.trim();
});

async function deploy() {
  const name = props.managed?.name;
  const start = pending.value?.start ?? false;
  pending.value = undefined;
  if (!name) return;
  await run(() => api.deployInstance(name, start), {
    done: (result) => t("deploy.done", { version: result.configVersion, status: t(`status.${result.status}`) }),
    as: start ? "start" : "deploy",
  });
  emit("changed");
}

const schemaOf = (config: InstanceConfig): ParameterSchema[] =>
  algos.value.find((a) => a.id === config.algo.id)?.parameters ?? [];
const show = (value: unknown) => (value === undefined ? t("format.none") : String(value));

/** The algo's parameters; empty if the algo version was deleted, then the values show as "not in the algo". */
const schema = computed<ParameterSchema[]>(() => (props.managed ? schemaOf(props.managed.config) : []));

/**
 * Parameters the runtime needs a value for but the saved version leaves empty; it cannot start like this. Viewers get
 * no parameter values (they may hold licence keys), so there is nothing to check for them.
 */
const incomplete = computed(() => {
  if (!props.managed || !isAdmin.value || system.value?.capabilities?.requiresTextValues !== true) return [];
  return validateParameters(props.managed.config.parameters, schema.value, { requireText: true })
    .errors.filter((i) => i.code === "required")
    .map((i) => parameterTitle(schema.value, i.parameter));
});

/** The saved version's account size far off the account's; viewers get no values, so it stays quiet for them. */
const { text: accountSizeWarning } = useAccountSizeWarning({
  check: () => props.managed?.accountSizeCheck,
  values: () => props.managed?.config.parameters ?? {},
  schema: () => schema.value,
});

const attributionText = (c: InstanceConfig) =>
  [t(`instanceForm.modes.${c.attribution.mode}`), c.attribution.orderLabel].filter(Boolean).join(" · ");

/** What changed from the previous version, as "field: old → new". */
function changes(index: number): string[] {
  const history = props.managed?.history ?? [];
  const current = history[index];
  const previous = history[index + 1];
  if (!current) return [];
  if (!previous) return [t("instanceConfig.created")];
  const out: string[] = [];
  const diff = (label: string, a: string, b: string) => {
    if (a !== b) out.push(`${label}: ${a} → ${b}`);
  };
  diff(
    t("instanceForm.algo"),
    `${previous.algo.name} ${previous.algo.version}`,
    `${current.algo.name} ${current.algo.version}`,
  );
  diff(t("instanceForm.symbol"), previous.symbol, current.symbol);
  diff(t("instanceForm.period"), previous.period, current.period);
  diff(t("instanceForm.attribution"), attributionText(previous), attributionText(current));
  const keys = new Set([...Object.keys(previous.parameters), ...Object.keys(current.parameters)]);
  for (const k of keys) diff(k, show(previous.parameters[k]), show(current.parameters[k]));
  return out;
}
</script>

<template>
  <div class="tab">
    <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
    <p v-if="saved && !notice" class="tone-positive status" role="status">
      {{ $t("instanceConfig.saved", { version: saved }) }}
    </p>
    <p v-if="notice" class="tone-positive status" role="status">{{ notice }}</p>

    <template v-if="managed">
      <!-- Admins only: viewers get no parameter values to check. -->
      <AppBanner v-if="incomplete.length" tone="warning" :title="$t('alert.level.warning')">
        <span>{{ $t("instanceConfig.incomplete", { version, names: incomplete.join(", ") }) }}</span>
        <template #actions>
          <RouterLink :to="{ name: 'instance-edit', params: { ref: managed.name } }" class="btn">
            {{ $t("instanceConfig.edit") }}
          </RouterLink>
        </template>
      </AppBanner>
      <AppBanner v-if="accountSizeWarning" tone="warning" :title="$t('alert.level.warning')">
        <span>{{ accountSizeWarning }}</span>
        <template v-if="isAdmin" #actions>
          <RouterLink :to="{ name: 'instance-edit', params: { ref: managed.name } }" class="btn">
            {{ $t("instanceConfig.edit") }}
          </RouterLink>
        </template>
      </AppBanner>
      <!-- The saved version's risk per trade; viewers get no values, so it stays quiet for them. -->
      <RiskNote :check="managed.riskCheck" :values="managed.config.parameters" :schema="schema" />
      <!-- Only when the container and the saved configuration differ; start and stop live in the page head. -->
      <AppBanner v-if="!deployment" tone="neutral">
        <span>{{ $t("deploy.none") }}</span>
        <template v-if="isAdmin" #actions>
          <button
            type="button"
            class="btn btn--primary"
            :disabled="busy || incomplete.length > 0"
            :aria-busy="deploying === 'start'"
            @click="pending = { start: true }"
          >
            {{ $t("deploy.createAndStart") }}
          </button>
          <button
            type="button"
            class="btn"
            :disabled="busy || incomplete.length > 0"
            :aria-busy="deploying === 'deploy'"
            @click="pending = { start: false }"
          >
            {{ $t("deploy.create") }}
          </button>
        </template>
      </AppBanner>
      <AppBanner v-else-if="!deployment.managed" tone="warning" :title="$t('alert.level.warning')">
        <span>{{ $t("deploy.foreign") }}</span>
      </AppBanner>
      <AppBanner v-else-if="outdated" tone="warning" :title="$t('alert.level.warning')">
        <span>{{ outdatedText($t, locale, managed) }}</span>
        <span class="muted">{{
          $t(isOtherVersion(managed) ? "instanceConfig.notDeployed" : "deploy.settings.hint")
        }}</span>
        <template v-if="isAdmin" #actions>
          <button
            type="button"
            class="btn btn--primary"
            :disabled="busy || incomplete.length > 0"
            :aria-busy="deploying === 'deploy'"
            @click="pending = { start: false }"
          >
            {{ running ? $t("deploy.applyRestart", { version }) : $t("deploy.apply", { version }) }}
          </button>
          <button
            v-if="!running || stopFailed"
            type="button"
            class="btn"
            :disabled="busy || incomplete.length > 0"
            :aria-busy="deploying === 'start'"
            @click="pending = { start: true }"
          >
            {{ $t("deploy.applyAndStart", { version }) }}
          </button>
        </template>
      </AppBanner>

      <AppBanner v-if="otherImage" tone="neutral">
        <span>{{ $t("deploy.otherImage", otherImage) }}</span>
        <span v-if="downloading" class="muted">{{ $t("platform.downloading", { version: otherImage.platform }) }}</span>
        <template v-if="isAdmin" #actions>
          <button
            type="button"
            class="btn"
            :disabled="busy || downloading || incomplete.length > 0"
            :aria-busy="deploying === 'image'"
            @click="updatingImage = true"
          >
            {{ $t("deploy.updateImage", { version: otherImage.platform }) }}
          </button>
        </template>
      </AppBanner>

      <!-- Its own panel: between the algo's settings a schedule would be overlooked. -->
      <section class="panel card" aria-labelledby="schedules-title">
        <div class="card__head">
          <h2 id="schedules-title">{{ $t("schedules.schedules") }}</h2>
          <RouterLink :to="{ name: 'schedules' }" class="muted">{{ $t("schedules.manage") }}</RouterLink>
        </div>
        <p class="muted card__hint">{{ $t("schedules.instanceHint") }}</p>
        <template v-if="isAdmin">
          <p v-if="!schedules.length" class="muted">{{ $t("schedules.none") }}</p>
          <div v-else class="schedules">
            <label v-for="s in schedules" :key="s.id" class="check">
              <input v-model="chosen" type="checkbox" :value="s.id" /> {{ s.name }}
            </label>
            <button
              id="schedules-save"
              type="button"
              class="btn btn--small"
              aria-labelledby="schedules-save schedules-title"
              :disabled="busy || sameSchedules"
              :aria-busy="deploying === 'schedule'"
              @click="saveSchedules"
            >
              {{ $t("action.save") }}
            </button>
          </div>
        </template>
        <p v-else>{{ scheduleNames }}</p>
      </section>

      <section class="panel card" aria-labelledby="log-rules-title">
        <div class="card__head">
          <h2 id="log-rules-title">{{ $t("logRules.title") }}</h2>
          <RouterLink :to="{ name: 'algos' }" class="muted">{{ $t("logRules.manage") }}</RouterLink>
        </div>
        <p class="muted card__hint">{{ $t("logRules.instanceHint") }}</p>
        <p v-if="!logRules.length" class="muted">{{ $t("logRules.noRules", { algo: managed.config.algo.name }) }}</p>
        <template v-else>
          <LogRuleList :rules="logRules" />
          <label class="check">
            <input
              type="checkbox"
              :checked="managed.logRules"
              :disabled="!isAdmin || busy"
              :aria-busy="deploying === 'logRules'"
              @change="setLogRules(($event.target as HTMLInputElement).checked)"
            />
            {{ $t("logRules.apply", { algo: managed.config.algo.name }) }}
          </label>
        </template>
      </section>

      <section class="panel card" aria-labelledby="silence-title">
        <h2 id="silence-title">{{ $t("silence.title") }}</h2>
        <p class="muted card__hint">{{ $t("silence.hint") }}</p>
        <form class="silence" @submit.prevent="saveSilence">
          <label class="field">
            {{ $t("silence.reaction") }}
            <select v-model="silence.reaction" class="input" :disabled="!isAdmin || busy">
              <option value="off">{{ $t("silence.reactions.off") }}</option>
              <option value="alert">{{ $t("silence.reactions.alert") }}</option>
              <option value="restart">{{ $t("silence.reactions.restart") }}</option>
            </select>
          </label>
          <template v-if="silence.reaction === 'restart'">
            <label class="check">
              <input v-model="silence.withOpenPosition" type="checkbox" :disabled="!isAdmin || busy" />
              {{ $t("silence.withOpenPosition") }}
            </label>
            <p class="muted card__hint">{{ $t("silence.restartHint") }}</p>
          </template>
          <button
            v-if="isAdmin"
            id="silence-save"
            type="submit"
            aria-labelledby="silence-save silence-title"
            class="btn btn--small"
            :disabled="busy || sameSilence"
            :aria-busy="deploying === 'silence'"
          >
            {{ $t("action.save") }}
          </button>
        </form>
      </section>

      <section class="panel card" aria-labelledby="current-title">
        <div class="card__head">
          <h2 id="current-title">{{ $t("instanceConfig.current") }}</h2>
          <IconButton
            v-if="isAdmin && managed.config.algo.id !== null"
            icon="template"
            :label="$t('templates.apply')"
            show-label
            @click="applying = true"
          />
        </div>
        <dl class="facts">
          <dt>{{ $t("instanceForm.algo") }}</dt>
          <dd class="mono">
            {{ managed.config.algo.name }} {{ managed.config.algo.version }}
            <span v-if="managed.config.algo.id === null" class="pill tone-warning">{{
              $t("instanceConfig.algoGone")
            }}</span>
          </dd>
          <dt>{{ $t("instanceForm.symbol") }}</dt>
          <dd class="mono">{{ managed.config.symbol }}</dd>
          <dt>{{ $t("instanceForm.period") }}</dt>
          <dd class="mono">{{ managed.config.period }}</dd>
          <dt>{{ $t("instanceForm.attribution") }}</dt>
          <dd>{{ attributionText(managed.config) }}</dd>
        </dl>
        <ParameterList v-if="isAdmin" mode="view" :schema="schema" :values="managed.config.parameters" />
        <p v-else class="muted card__hint">{{ $t("instanceConfig.valuesAdminOnly") }}</p>
      </section>

      <section class="panel card" aria-labelledby="versions-title">
        <h2 id="versions-title">{{ $t("instance.versions") }}</h2>
        <ol class="history">
          <li v-for="(h, i) in managed.history" :key="h.version" class="history__item">
            <div class="history__head">
              <span class="mono version">{{ $t("instanceConfig.version", { version: h.version }) }}</span>
              <span v-if="i === 0" class="pill tone-positive">{{ $t("instanceConfig.currentBadge") }}</span>
              <span class="muted meta">
                {{ [formatDateTime(locale, h.createdAt), h.createdBy].filter(Boolean).join(" · ") }}
              </span>
              <a
                v-if="isAdmin && format"
                :href="api.parameterFileUrl(managed.name, h.version)"
                class="btn btn--ghost btn--small history__download"
                download
              >
                {{ $t("instanceConfig.download", { format }) }}
              </a>
              <button
                v-if="isAdmin"
                type="button"
                class="btn btn--ghost btn--small"
                :class="{ history__first: !format }"
                @click="templateFrom = h"
              >
                {{ $t("templates.save") }}
              </button>
              <RouterLink
                v-if="isAdmin && i > 0"
                :to="{ name: 'instance-edit', params: { ref: managed.name }, query: { version: String(h.version) } }"
                class="btn btn--ghost btn--small"
              >
                {{ $t("instanceConfig.restore") }}
              </RouterLink>
            </div>
            <p v-if="h.comment" class="comment">{{ h.comment }}</p>
            <ul class="changes mono">
              <li v-for="c in changes(i)" :key="c">{{ c }}</li>
            </ul>
          </li>
        </ol>
      </section>
    </template>

    <section v-if="labels" class="panel card" aria-labelledby="labels-title">
      <h2 id="labels-title">{{ $t("instance.labels") }}</h2>
      <p class="muted card__hint">
        {{ managed ? $t("instance.managedLabels") : $t("instance.externallyManaged") }}
      </p>
      <dl class="labels mono">
        <template v-for="(value, key) in labels" :key="key">
          <dt>{{ key }}</dt>
          <dd>{{ value }}</dd>
        </template>
      </dl>
    </section>

    <ConfirmDialog
      :open="pending !== undefined"
      :title="confirmTitle"
      :message="confirmMessage"
      :confirm-label="confirmTitle"
      @confirm="deploy"
      @cancel="pending = undefined"
    />
    <!-- After the deploy confirmation, which stays the first dialog of the tab. -->
    <ConfirmDialog
      :open="updatingImage"
      :title="$t('deploy.updateImage', { version: otherImage?.platform ?? '' })"
      :message="
        $t(running ? 'deploy.confirmUpdateImageRunning' : 'deploy.confirmUpdateImage', {
          own: otherImage?.own ?? '',
          version: otherImage?.platform ?? '',
        })
      "
      :confirm-label="$t('deploy.updateImage', { version: otherImage?.platform ?? '' })"
      @confirm="updateImage"
      @cancel="updatingImage = false"
    />
    <!-- After the deploy confirmation, which stays the first dialog of the tab. -->
    <template v-if="managed && isAdmin">
      <TemplateApplyDialog
        :open="applying"
        :instance="managed"
        :schema="schema"
        :templates="templates"
        @close="applying = false"
        @saved="applied"
      />
      <TemplateSaveDialog
        :open="templateFrom !== undefined"
        :title="$t('templates.saveTitle', { version: templateFrom?.version ?? 0 })"
        :algo-name="templateFrom?.algo.name ?? ''"
        :parameters="templateFrom?.parameters ?? {}"
        :source="templateFrom ? { kind: 'instance', instance: managed.name, version: templateFrom.version } : undefined"
        :templates="templates"
        @close="templateFrom = undefined"
        @saved="templateSaved"
      />
    </template>
  </div>
</template>

<style scoped>
.tab {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-5);
  min-width: 0;
}

p {
  margin: 0;
}

.card {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-4);
  min-width: 0;
  padding: var(--ww-space-5);
}

.card__hint {
  font-size: var(--ww-size-xs);
}

/* Title and action in one row; on phones the action goes below at full width (BRAND.md, "Consistency"). */
.card__head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-3);
  align-items: center;
  justify-content: space-between;
}

.card__head h2 {
  margin: 0;
}

@media (max-width: 640px) {
  .card__head .btn {
    width: 100%;
  }
}

.card h2 {
  margin: 0;
}

.silence {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-3);
  align-items: flex-start;
}

.facts {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: var(--ww-space-2) var(--ww-space-5);
  margin: 0;
  font-size: var(--ww-size-sm);
}

.facts dt {
  color: var(--ww-text-muted);
}

.facts dd {
  margin: 0;
}

.history {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.history__item {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-1);
  padding-top: var(--ww-space-3);
  border-top: 1px solid var(--ww-border);
}

.history__head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-3);
  align-items: center;
}

.version {
  font-weight: 600;
}

.meta {
  font-size: var(--ww-size-xs);
}

.history__download,
.history__first {
  margin-left: auto;
}

.comment {
  font-size: var(--ww-size-sm);
}

.changes {
  margin: 0;
  padding-left: var(--ww-space-5);
  color: var(--ww-text-muted);
  font-size: var(--ww-size-xs);
}

.labels {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--ww-space-1) var(--ww-space-4);
  margin: 0;
  font-size: var(--ww-size-xs);
}

.labels dt {
  color: var(--ww-text-muted);
}

.labels dd {
  margin: 0;
  word-break: break-all;
}

.schedules {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-2) var(--ww-space-4);
  align-items: center;
}

.check {
  display: inline-flex;
  gap: var(--ww-space-2);
  align-items: center;
}
</style>

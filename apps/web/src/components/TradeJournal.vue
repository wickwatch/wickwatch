<script setup lang="ts">
import type { JournalEntry } from "@wickwatch/core";
import { JOURNAL, uniqueTags } from "@wickwatch/core/rules";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { api, ApiError, errorKey } from "../api";
import { journalSaved } from "../composables/journal-saved";
import { useAsyncAction } from "../composables/useAsyncAction";
import { formatDateTime } from "../format";
import { isAdmin } from "../session";
import AppIcon from "./AppIcon.vue";

/** The note and tags of a trade: a form for admins, what is there for viewers. For one position; mounted anew for another. */
const props = defineProps<{ account: string; positionId: string }>();
const emit = defineEmits<{ dirty: [dirty: boolean] }>();
const { t, locale } = useI18n();
const id = useId();

/** As saved; undefined until loaded. */
const entry = shallowRef<JournalEntry>();
const loadError = ref<string>();
const note = ref("");
const tags = ref<string[]>([]);
/** What is typed for the next tag; saving takes it along. */
const typed = ref("");
const known = shallowRef<string[]>([]);
const input = ref<HTMLInputElement>();
const area = ref<HTMLTextAreaElement>();
const { busy, error, notice, run } = useAsyncAction();
/** Someone else saved it meanwhile: the typed text stays until the saved one is asked for. */
const conflict = ref(false);

const wanted = computed(() => uniqueTags([...tags.value, ...typed.value.split(",")]));
const dirty = computed(
  () =>
    entry.value !== undefined &&
    (note.value.trimEnd() !== entry.value.note || JSON.stringify(wanted.value) !== JSON.stringify(entry.value.tags)),
);
watch(dirty, (now) => {
  emit("dirty", now);
  if (now) notice.value = undefined;
});
onBeforeUnmount(() => emit("dirty", false));
const tooMany = computed(() => wanted.value.length > JOURNAL.tags);
const suggestions = computed(() => known.value.filter((name) => !tags.value.includes(name)));

function take(loaded: JournalEntry) {
  entry.value = loaded;
  note.value = loaded.note;
  tags.value = [...loaded.tags];
  typed.value = "";
  conflict.value = false;
  error.value = undefined;
}
async function load() {
  loadError.value = undefined;
  try {
    take(await api.journalEntry(props.account, props.positionId));
  } catch (e) {
    // The entry shown stays, and what was typed with it.
    if (entry.value) error.value = errorKey(e);
    else loadError.value = errorKey(e);
  }
}
/** After a conflict. The button that asked for it goes, so the focus moves to what it loaded. */
async function loadSaved() {
  await load();
  if (conflict.value) return;
  notice.value = t("journal.loaded");
  area.value?.focus();
}
const loadTags = () =>
  api.journalTags().then(
    (names) => (known.value = names),
    // Only suggestions: typing a tag works without them.
    () => undefined,
  );
onMounted(() => {
  void load();
  if (isAdmin.value) void loadTags();
});

function addTyped() {
  tags.value = wanted.value;
  typed.value = "";
}
function onTagKey(event: KeyboardEvent) {
  if (event.isComposing || (event.key !== "Enter" && event.key !== ",")) return;
  // With nothing typed, Enter saves the form.
  if (event.key === "Enter" && !typed.value.trim()) return;
  event.preventDefault();
  addTyped();
}
function removeTag(name: string) {
  tags.value = tags.value.filter((tag) => tag !== name);
  // The button that had the focus is gone.
  input.value?.focus();
}
const save = () =>
  run(
    async () => {
      const revision = entry.value?.revision;
      if (revision === undefined || tooMany.value || !dirty.value) return false;
      try {
        const body = { note: note.value, tags: wanted.value, revision };
        const { account, positionId } = props;
        const saved = await api.saveJournalEntry(account, positionId, body);
        journalSaved(account, positionId, saved);
        take(saved);
      } catch (e) {
        conflict.value = e instanceof ApiError && e.code === "journal_changed";
        throw e;
      }
      void loadTags();
      return true;
    },
    { done: () => t("journal.saved") },
  );
</script>

<template>
  <section v-if="loadError || (entry && (isAdmin || entry.note || entry.tags.length))" class="journal">
    <h3>{{ $t("journal.title") }}</h3>
    <p v-if="loadError" class="tone-negative" role="alert">{{ $t(loadError) }}</p>
    <form v-else-if="isAdmin" :aria-busy="busy" @submit.prevent="save">
      <label class="field">
        <span>{{ $t("journal.note") }}</span>
        <textarea
          ref="area"
          v-model="note"
          class="input"
          rows="4"
          :maxlength="JOURNAL.note"
          :placeholder="$t('journal.notePlaceholder')"
          :readonly="busy"
        ></textarea>
      </label>
      <div class="field">
        <label :for="`${id}-tag`">{{ $t("journal.tags") }}</label>
        <ul v-if="tags.length" class="tags">
          <li v-for="name in tags" :key="name">
            <button
              type="button"
              class="btn btn--small tag"
              :aria-label="$t('journal.removeTag', { tag: name })"
              :disabled="busy"
              @click="removeTag(name)"
            >
              {{ name }}
              <AppIcon name="close" :size="14" />
            </button>
          </li>
        </ul>
        <input
          :id="`${id}-tag`"
          ref="input"
          v-model="typed"
          class="input"
          type="text"
          autocomplete="off"
          :list="`${id}-known`"
          :maxlength="JOURNAL.tag"
          :readonly="busy"
          :aria-invalid="tooMany"
          :aria-describedby="`${id}-hint`"
          @keydown="onTagKey"
        />
        <datalist :id="`${id}-known`">
          <option v-for="name in suggestions" :key="name" :value="name"></option>
        </datalist>
        <span :id="`${id}-hint`" aria-live="polite" :class="tooMany ? 'field__error' : 'field__hint'">{{
          tooMany ? $t("journal.tooMany", { max: JOURNAL.tags }) : $t("journal.tagsHint")
        }}</span>
      </div>
      <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
      <div class="actions">
        <button
          type="submit"
          class="btn btn--primary btn--small"
          :disabled="busy || !dirty || tooMany"
          :aria-busy="busy"
        >
          {{ $t("action.save") }}
        </button>
        <button v-if="conflict" type="button" class="btn btn--small" @click="loadSaved">
          {{ $t("journal.loadSaved") }}
        </button>
        <span role="status" class="muted">{{ notice }}</span>
      </div>
    </form>
    <template v-else-if="entry">
      <p v-if="entry.note" class="note">{{ entry.note }}</p>
      <ul v-if="entry.tags.length" class="tags" :aria-label="$t('journal.tags')">
        <li v-for="name in entry.tags" :key="name" class="pill tone-muted">{{ name }}</li>
      </ul>
    </template>
    <p v-if="entry?.updatedAt" class="field__hint">
      {{
        entry.updatedBy
          ? $t("journal.updatedBy", { time: formatDateTime(locale, entry.updatedAt), user: entry.updatedBy })
          : $t("journal.updated", { time: formatDateTime(locale, entry.updatedAt) })
      }}
    </p>
  </section>
</template>

<style scoped>
.journal {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-3);
  margin-top: var(--ww-space-5);
  font-size: var(--ww-size-sm);
}

.journal h3,
.journal p {
  margin: 0;
  font-size: inherit;
}

.journal .field__hint {
  font-size: var(--ww-size-xs);
}

form {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-3);
}

textarea {
  resize: vertical;
}

.note {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.tags li {
  max-width: 100%;
}

.tag {
  max-width: 100%;
  overflow-wrap: anywhere;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-3);
  align-items: center;
}
</style>

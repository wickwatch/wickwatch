<script setup lang="ts">
import type { HolidayCalendar, HolidayDay } from "@wickwatch/core";
import { parseIcs } from "@wickwatch/core/holidays";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { api } from "../api";
import { useAsyncAction } from "../composables/useAsyncAction";
import { formatDay, holidayName } from "../format";
import { checks, useValidation } from "../validation";
import FieldError from "./FieldError.vue";
import FileDrop from "./FileDrop.vue";
import IconButton from "./IconButton.vue";

/** Creates or changes a holiday calendar, inside AppModal; days are typed in or added from an .ics file. */
const props = defineProps<{ calendar?: HolidayCalendar | undefined; close: () => void }>();
const emit = defineEmits<{ saved: [calendar: HolidayCalendar]; dirty: [dirty: boolean] }>();
const { t, locale } = useI18n();
const { busy, error, run } = useAsyncAction();

interface Row {
  /** Keeps the row's fields its own when another row goes. */
  key: number;
  day: string;
  text: string;
  early: boolean;
  /** The name as it came, in all languages; kept unless its text changes. */
  name?: HolidayDay["name"];
}
let nextKey = 0;
const toRow = (d: HolidayDay): Row => ({
  key: nextKey++,
  day: d.day,
  text: holidayName(locale.value, d.name),
  early: d.early === true,
  name: { ...d.name },
});

const name = ref(props.calendar?.name ?? "");
const rows = ref<Row[]>((props.calendar?.days ?? []).map(toRow));
const days = computed<HolidayDay[]>(() =>
  rows.value.map((r) => {
    const text = r.text.trim();
    return {
      day: r.day,
      name: r.name && holidayName(locale.value, r.name) === text ? { ...r.name } : { en: text, de: text },
      ...(r.early ? { early: true } : {}),
    };
  }),
);

const form = useValidation();
const nameField = form.field(() => name.value, checks.required);
/** What a day lacks, per row; shown once a save was tried. */
const tried = ref(false);
const problems = computed(() =>
  rows.value.map((r) => (tried.value ? { day: checks.required(r.day), text: checks.required(r.text) } : {})),
);
const root = ref<HTMLElement>();

function add() {
  rows.value.push({ key: nextKey++, day: "", text: "", early: false });
}
const removed = ref("");
/** The day while it is a complete one: what is typed may not be a date yet, e.g. a year of five digits. */
const rowName = (r: Row, i: number) =>
  /^\d{4}-\d{2}-\d{2}$/.test(r.day) ? formatDay(locale.value, r.day) : t("holidayCalendars.row", { n: i + 1 });
/** Says which day went, and moves the focus to the next one's button, or to "Add day" after the last. */
async function remove(i: number) {
  const row = rows.value[i];
  if (!row) return;
  removed.value = t("holidayCalendars.dayRemoved", { day: rowName(row, i) });
  rows.value.splice(i, 1);
  await nextTick();
  root.value?.querySelectorAll<HTMLElement>(".row .btn--danger, .add")[i]?.focus();
}

/** How many days the last file added; undefined before one was read. */
const imported = ref<number>();
const importFailed = ref(false);
async function importFile(file: File) {
  imported.value = undefined;
  importFailed.value = false;
  try {
    const known = new Set(rows.value.map((r) => r.day));
    const inFile = parseIcs(await file.text(), Intl.DateTimeFormat().resolvedOptions().timeZone);
    // Not a calendar, or one without events: not the same as "all days are there already".
    if (!inFile.length) {
      importFailed.value = true;
      return;
    }
    const found = inFile.filter((d) => !known.has(d.day));
    rows.value = [...rows.value, ...found.map(toRow)].sort((a, b) => a.day.localeCompare(b.day));
    imported.value = found.length;
  } catch {
    importFailed.value = true;
  }
}

// The modal asks before closing once something changed.
const snapshot = () => JSON.stringify({ name: name.value.trim(), days: days.value });
const start = snapshot();
watch(snapshot, (now) => emit("dirty", now !== start));

async function submit() {
  tried.value = true;
  if (!form.validate()) return;
  if (problems.value.some((p) => p.day ?? p.text)) {
    await nextTick();
    root.value?.querySelector<HTMLElement>(".row [aria-invalid]")?.focus();
    return;
  }
  const body = { name: name.value.trim(), days: days.value };
  const editing = props.calendar;
  void run(async () => {
    emit("saved", editing ? await api.updateHolidayCalendar(editing.id, body) : await api.createHolidayCalendar(body));
  });
}
</script>

<template>
  <form ref="root" class="form" novalidate @submit.prevent="submit">
    <label class="field">
      {{ $t("holidayCalendars.name") }}
      <input v-model="name" v-bind="nameField.attrs.value" class="input" maxlength="100" required autocomplete="off" />
      <FieldError :field="nameField" />
    </label>

    <FileDrop
      accept=".ics,text/calendar"
      :title="$t('holidayCalendars.file')"
      :hint="$t('holidayCalendars.fileHint')"
      @file="importFile"
    />
    <p role="status" class="status">
      {{ imported === undefined ? "" : $t("holidayCalendars.imported", imported) }}
    </p>
    <p v-if="importFailed" class="tone-negative" role="alert">{{ $t("holidayCalendars.importFailed") }}</p>

    <fieldset class="group">
      <legend>{{ $t("holidayCalendars.days") }}</legend>
      <div v-for="(r, i) in rows" :key="r.key" class="row" role="group" :aria-label="rowName(r, i)">
        <input
          v-model="r.day"
          type="date"
          max="9999-12-31"
          class="input"
          :aria-label="$t('holidayCalendars.day')"
          :aria-invalid="problems[i]?.day ? true : undefined"
          :aria-describedby="problems[i]?.day || problems[i]?.text ? `day-error-${r.key}` : undefined"
          required
        />
        <input
          v-model="r.text"
          class="input grow"
          maxlength="100"
          :placeholder="$t('holidayCalendars.dayName')"
          :aria-label="$t('holidayCalendars.dayName')"
          :aria-invalid="problems[i]?.text ? true : undefined"
          :aria-describedby="problems[i]?.day || problems[i]?.text ? `day-error-${r.key}` : undefined"
          required
        />
        <label class="check"><input v-model="r.early" type="checkbox" /> {{ $t("holidayCalendars.earlyBox") }}</label>
        <IconButton
          icon="trash"
          variant="danger"
          small
          :label="$t('table.actionOn', { action: $t('holidayCalendars.dayRemove'), name: rowName(r, i) })"
          @click="remove(i)"
        />
        <span v-if="problems[i]?.day || problems[i]?.text" :id="`day-error-${r.key}`" class="field__error row__error">
          {{ $t("holidayCalendars.incomplete") }}
        </span>
      </div>
      <div>
        <IconButton icon="plus" small show-label class="add" :label="$t('holidayCalendars.dayAdd')" @click="add" />
      </div>
    </fieldset>

    <p class="visually-hidden" role="status">{{ removed }}</p>
    <div class="buttons">
      <button type="submit" class="btn btn--primary" :disabled="busy" :aria-busy="busy">
        {{ $t(calendar ? "holidayCalendars.save" : "holidayCalendars.create") }}
      </button>
      <button type="button" class="btn btn--ghost" @click="close()">{{ $t("action.cancel") }}</button>
    </div>
    <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
  </form>
</template>

<style scoped>
.form,
.group {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-3);
  min-width: 0;
}

.group {
  gap: var(--ww-space-2);
  margin: 0;
  padding: 0;
  border: 0;
}

.group legend {
  margin-bottom: var(--ww-space-2);
  padding: 0;
  font-size: var(--ww-size-sm);
  font-weight: 600;
}

.form p {
  margin: 0;
}

.status:empty {
  display: none;
}

.row,
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ww-space-2);
  align-items: center;
}

.row__error {
  flex-basis: 100%;
}

.grow {
  flex: 1 1 12rem;
  min-width: 0;
}

.check {
  display: inline-flex;
  gap: var(--ww-space-2);
  align-items: center;
  font-size: var(--ww-size-sm);
}
</style>

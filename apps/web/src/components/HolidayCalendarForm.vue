<script setup lang="ts">
import type { HolidayCalendar, HolidayDay } from "@wickwatch/core";
import { parseIcs } from "@wickwatch/core/holidays";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { api } from "../api";
import { useAsyncAction } from "../composables/useAsyncAction";
import { holidayName } from "../format";
import { checks, useValidation } from "../validation";
import FieldError from "./FieldError.vue";
import FileDrop from "./FileDrop.vue";
import IconButton from "./IconButton.vue";

/** Creates or changes a holiday calendar, inside AppModal; days are typed in or added from an .ics file. */
const props = defineProps<{ calendar?: HolidayCalendar | undefined; close: () => void }>();
const emit = defineEmits<{ saved: [calendar: HolidayCalendar]; dirty: [dirty: boolean] }>();
const { locale } = useI18n();
const { busy, error, run } = useAsyncAction();

interface Row {
  day: string;
  text: string;
  early: boolean;
  /** The name as it came, in all languages; kept unless its text changes. */
  name?: HolidayDay["name"];
}
const toRow = (d: HolidayDay): Row => ({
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
const incomplete = ref(false);

/** How many days the last file added; undefined before one was read. */
const imported = ref<number>();
const importFailed = ref(false);
async function importFile(file: File) {
  imported.value = undefined;
  importFailed.value = false;
  try {
    const known = new Set(rows.value.map((r) => r.day));
    const found = parseIcs(await file.text()).filter((d) => !known.has(d.day));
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

function submit() {
  incomplete.value = rows.value.some((r) => !r.day || !r.text.trim());
  if (!form.validate() || incomplete.value) return;
  const body = { name: name.value.trim(), days: days.value };
  const editing = props.calendar;
  void run(async () => {
    emit("saved", editing ? await api.updateHolidayCalendar(editing.id, body) : await api.createHolidayCalendar(body));
  });
}
</script>

<template>
  <form class="form" novalidate @submit.prevent="submit">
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
      <div v-for="(r, i) in rows" :key="i" class="row">
        <input v-model="r.day" type="date" class="input" :aria-label="$t('holidayCalendars.day')" required />
        <input
          v-model="r.text"
          class="input grow"
          maxlength="100"
          :placeholder="$t('holidayCalendars.dayName')"
          :aria-label="$t('holidayCalendars.dayName')"
        />
        <label class="check"><input v-model="r.early" type="checkbox" /> {{ $t("holidayCalendars.earlyBox") }}</label>
        <IconButton
          icon="trash"
          variant="danger"
          small
          :label="$t('holidayCalendars.dayRemove')"
          @click="rows.splice(i, 1)"
        />
      </div>
      <div>
        <IconButton
          icon="plus"
          small
          show-label
          :label="$t('holidayCalendars.dayAdd')"
          @click="rows.push({ day: '', text: '', early: false })"
        />
      </div>
    </fieldset>

    <p v-if="incomplete" class="tone-negative" role="alert">{{ $t("holidayCalendars.incomplete") }}</p>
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

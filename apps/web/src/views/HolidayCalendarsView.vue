<script setup lang="ts">
import type { HolidayCalendar } from "@wickwatch/core";
import { nextHolidays } from "@wickwatch/core/holidays";
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { api } from "../api";
import AppModal from "../components/AppModal.vue";
import AppSpinner from "../components/AppSpinner.vue";
import ConfirmDialog from "../components/ConfirmDialog.vue";
import HolidayCalendarForm from "../components/HolidayCalendarForm.vue";
import IconButton from "../components/IconButton.vue";
import { useAsyncAction } from "../composables/useAsyncAction";
import { formatDay, holidayName, today } from "../format";
import { isAdmin } from "../session";

/** The days exchanges are closed or close early, for the schedules: calendars that come with wickwatch and own ones. */
const { t, locale } = useI18n();
const calendars = ref<HolidayCalendar[]>([]);
const loading = ref(true);

/** Whether the last load worked: otherwise the list is missing or old, and a save loads it again. */
let loaded = false;
async function load() {
  loaded = false;
  calendars.value = await api.holidayCalendars();
  loaded = true;
}
const { busy, running, error, notice, run } = useAsyncAction({ reload: load });
onMounted(async () => {
  await run(async () => undefined);
  loading.value = false;
});

const dayText = (d: HolidayCalendar["days"][number]) =>
  t(d.early ? "holidayCalendars.early" : "holidayCalendars.closed", {
    day: formatDay(locale.value, d.day),
    name: holidayName(locale.value, d.name),
  });
const UPCOMING = 5;
const upcoming = (c: HolidayCalendar) => nextHolidays(c.days, today(), UPCOMING).map(dayText).join(" · ");
const count = (c: HolidayCalendar) => {
  const last = c.days.at(-1);
  return t("holidayCalendars.count", { last: last ? formatDay(locale.value, last.day) : "" }, c.days.length);
};

/** The modal: open with the calendar to edit, or none for a new one. */
const editing = ref<{ calendar?: HolidayCalendar }>();
const dirty = ref(false);
function edit(calendar?: HolidayCalendar) {
  dirty.value = false;
  editing.value = calendar ? { calendar } : {};
}
/** The saved calendar comes back from the server; the list takes it without loading all again. */
async function saved(calendar: HolidayCalendar) {
  const isNew = !editing.value?.calendar;
  editing.value = undefined;
  calendars.value = [...calendars.value.filter((c) => c.id !== calendar.id), calendar].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  if (loaded) error.value = undefined;
  else await run(async () => undefined);
  notice.value = t(isNew ? "holidayCalendars.created" : "holidayCalendars.saved", { name: calendar.name });
}

const removing = ref<HolidayCalendar>();
const title = ref<HTMLElement>();
async function confirmRemove() {
  const calendar = removing.value;
  removing.value = undefined;
  if (!calendar) return;
  await run(() => api.deleteHolidayCalendar(calendar.id), {
    as: `remove-${String(calendar.id)}`,
    done: () => t("holidayCalendars.deleted", { name: calendar.name }),
  });
  // Its button is gone with the card.
  title.value?.focus();
}
</script>

<template>
  <div class="page">
    <RouterLink :to="{ name: 'schedules' }" class="back">{{ $t("holidayCalendars.back") }}</RouterLink>
    <div class="head">
      <h1 ref="title" tabindex="-1">{{ $t("holidayCalendars.title") }}</h1>
      <IconButton
        v-if="isAdmin"
        icon="plus"
        :label="$t('holidayCalendars.add')"
        show-label
        class="head__action"
        @click="edit()"
      />
      <p class="muted intro">{{ $t("holidayCalendars.intro") }}</p>
    </div>
    <p class="status" role="status" aria-live="polite">{{ notice }}</p>
    <p v-if="error" class="tone-negative" role="alert">{{ $t(error) }}</p>
    <AppSpinner v-if="loading" />

    <template v-else>
      <section v-if="!calendars.length && !error" class="panel card">
        <p class="muted">{{ $t("holidayCalendars.none") }}</p>
      </section>
      <section v-for="c in calendars" :key="c.id" class="panel card calendar" :aria-label="c.name">
        <div class="calendar__head">
          <h2>{{ c.name }}</h2>
          <span v-if="c.builtIn" class="pill tone-muted">{{ $t("holidayCalendars.included") }}</span>
          <span v-if="isAdmin" class="calendar__actions">
            <IconButton
              icon="edit"
              small
              :label="$t('table.actionOn', { action: $t('holidayCalendars.edit'), name: c.name })"
              @click="edit(c)"
            />
            <IconButton
              v-if="!c.builtIn"
              icon="trash"
              variant="danger"
              small
              :label="$t('table.actionOn', { action: $t('action.delete'), name: c.name })"
              :disabled="busy"
              :aria-busy="running === `remove-${c.id}`"
              @click="removing = c"
            />
          </span>
        </div>
        <p class="muted meta">
          {{ count(c) }} ·
          {{
            c.schedules.length
              ? $t("holidayCalendars.usedBy", { names: c.schedules.join(", ") })
              : $t("holidayCalendars.unused")
          }}
        </p>
        <p class="meta">
          {{ upcoming(c) ? $t("schedules.upcoming", { days: upcoming(c) }) : $t("schedules.noUpcoming") }}
        </p>
        <details v-if="c.days.length" class="meta">
          <summary :aria-label="$t('table.actionOn', { action: $t('holidayCalendars.allDays'), name: c.name })">
            {{ $t("holidayCalendars.allDays") }}
          </summary>
          <ul class="days">
            <li v-for="d in c.days" :key="d.day">{{ dayText(d) }}</li>
          </ul>
        </details>
      </section>
    </template>

    <AppModal
      :open="editing !== undefined"
      :title="
        editing?.calendar
          ? $t('holidayCalendars.editTitle', { name: editing.calendar.name })
          : $t('holidayCalendars.add')
      "
      :dirty="dirty"
      @close="editing = undefined"
    >
      <template #default="{ close }">
        <HolidayCalendarForm
          v-if="editing"
          :calendar="editing.calendar"
          :close="close"
          @saved="saved"
          @dirty="dirty = $event"
        />
      </template>
    </AppModal>
    <ConfirmDialog
      :open="removing !== undefined"
      :title="$t('action.delete')"
      :message="removing ? $t('holidayCalendars.deleteConfirm', { name: removing.name }) : ''"
      :confirm-label="$t('action.delete')"
      @confirm="confirmRemove"
      @cancel="removing = undefined"
    />
  </div>
</template>

<style scoped>
.head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-areas:
    "title action"
    "intro intro";
  gap: var(--ww-space-2) var(--ww-space-4);
  align-items: center;
}

.head h1 {
  grid-area: title;
  margin: 0;
}

.head .intro {
  grid-area: intro;
}

.head__action {
  grid-area: action;
}

/* Cards like on the Algos page; the empty-list text sits inside one too. */
.card {
  padding: var(--ww-space-5);
}

.card > p {
  margin: 0;
}

.calendar {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-2);
}

.calendar p,
.calendar h2 {
  margin: 0;
}

.calendar__head {
  display: flex;
  gap: var(--ww-space-3);
  align-items: center;
}

.calendar__actions {
  display: flex;
  margin-left: auto;
  gap: var(--ww-space-1);
}

.meta {
  font-size: var(--ww-size-sm);
}

.back {
  font-size: var(--ww-size-sm);
}

.days {
  display: flex;
  flex-direction: column;
  gap: var(--ww-space-1);
  margin: var(--ww-space-2) 0 0;
  padding: 0;
  font-size: var(--ww-size-sm);
  list-style: none;
}

@media (max-width: 640px) {
  .head {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      "title"
      "intro"
      "action";
  }

  .head__action {
    width: 100%;
    margin-top: var(--ww-space-2);
  }
}
</style>

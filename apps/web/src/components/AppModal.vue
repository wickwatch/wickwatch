<script setup lang="ts">
import { onMounted, ref, shallowRef, useId, watch } from "vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import IconButton from "./IconButton.vue";

/**
 * The shared modal (BRAND.md, "Consistency") on a native <dialog>, or with `drawer` a side panel that is no modal.
 * A modal keeps the focus inside; a drawer leaves the page next to it usable and closes on a click outside it (except
 * in `keepOpen`). Escape closes both, focus returns to where it was. A sheet at the bottom on phones. With `dirty` it
 * asks before closing, so typed input is not lost by accident; the slot gets `close`, which asks the same way. Field
 * errors stay inside the content.
 */
const props = defineProps<{
  open: boolean;
  title: string;
  dirty?: boolean;
  /** A panel at the right edge, full height, for details next to a table; the same sheet as the modal on phones. */
  drawer?: boolean;
  /**
   * For content that needs room; it fills the height and scrolls itself. `full`: almost the whole window (the log).
   * `large`: as much up to a size a chart reads well in, instead of stretching across a wide screen.
   */
  size?: "full" | "large" | undefined;
  /** Arrows to the previous and next entry (a drawer over a table), also on the up and down keys; which way is open. */
  nav?: { prev: boolean; next: boolean } | undefined;
  /** A drawer stays open on a click inside this element, e.g. the table rows that show in it. */
  keepOpen?: HTMLElement | undefined;
}>();
const emit = defineEmits<{ close: []; prev: []; next: [] }>();
const dialog = ref<HTMLDialogElement>();
const titleId = useId();
/** What waits for the answer to the discard question; undefined while it is not asked. */
const asking = shallowRef<() => void>();
let returnTo: HTMLElement | null = null;

// After the render. The dialog itself takes the focus: nothing looks selected, and no field shows a problem before
// anything was typed. Tab moves into the content.
function sync(open: boolean) {
  const el = dialog.value;
  if (!el) return;
  if (open && !el.open) {
    returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (props.drawer) el.show();
    else el.showModal();
    el.focus();
  }
  if (!open && el.open) {
    // Not after a click elsewhere on the page: the focus belongs there then.
    const focused = el.contains(document.activeElement);
    el.close();
    if (focused) returnTo?.focus();
  }
}
watch(() => props.open, sync, { flush: "post" });
// A page may mount the modal already open (`v-if`); the watch does not fire then.
onMounted(() => sync(props.open));

// A drawer's keys and outside clicks are on the document: the focus may be anywhere on the page. Removed on close and
// on unmount.
watch(
  () => props.drawer && props.open,
  (on, _, onCleanup) => {
    if (!on) return;
    document.addEventListener("keydown", onDocumentKey);
    document.addEventListener("click", onDocumentClick);
    onCleanup(() => {
      document.removeEventListener("keydown", onDocumentKey);
      document.removeEventListener("click", onDocumentClick);
    });
  },
  { flush: "post" },
);
function onDocumentKey(event: KeyboardEvent) {
  // In another dialog (a confirmation over the page) the key is that dialog's.
  const inDialog = event.target instanceof Element ? event.target.closest("dialog") : null;
  if (inDialog && inDialog !== dialog.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    requestClose();
  } else {
    onKey(event);
  }
}
function onDocumentClick(event: MouseEvent) {
  const target = event.target;
  if (!(target instanceof Element) || target.closest("dialog") || props.keepOpen?.contains(target)) return;
  requestClose();
}

/** Runs what would lose typed input, with `dirty` only after asking; also for a page that swaps the content. */
function guard(action: () => void) {
  if (props.dirty) asking.value = action;
  else action();
}
defineExpose({ guard });
const requestClose = () => guard(() => emit("close"));
const prev = () => guard(() => emit("prev"));
const next = () => guard(() => emit("next"));
/** Up and down step through a drawer's entries, unless the focus is in a field or the discard question is open. */
function onKey(event: KeyboardEvent) {
  if (!props.nav || asking.value || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))
    return;
  if (event.key === "ArrowUp" && props.nav.prev) {
    event.preventDefault();
    prev();
  } else if (event.key === "ArrowDown" && props.nav.next) {
    event.preventDefault();
    next();
  }
}
function discard() {
  const action = asking.value;
  asking.value = undefined;
  action?.();
}
</script>

<template>
  <!-- tabindex: the dialog takes the focus itself when it opens. -->
  <dialog
    ref="dialog"
    class="modal panel"
    :class="{ 'modal--drawer': drawer, 'modal--full': size, 'modal--large': size === 'large' }"
    :aria-labelledby="titleId"
    tabindex="-1"
    @cancel.prevent="requestClose"
  >
    <header class="modal__head">
      <h2 :id="titleId">{{ title }}</h2>
      <div class="modal__actions">
        <template v-if="nav">
          <IconButton
            icon="chevronUp"
            :label="$t('modal.previous')"
            :tooltip="false"
            variant="ghost"
            :disabled="!nav.prev"
            @click="prev"
          />
          <IconButton
            icon="chevronDown"
            :label="$t('modal.next')"
            :tooltip="false"
            variant="ghost"
            :disabled="!nav.next"
            @click="next"
          />
        </template>
        <IconButton icon="close" :label="$t('modal.close')" :tooltip="false" variant="ghost" @click="requestClose" />
      </div>
    </header>
    <div class="modal__body">
      <!-- `close` asks first like the X, for a cancel button in the content. -->
      <slot v-if="open" :close="requestClose" />
    </div>
    <ConfirmDialog
      :open="asking !== undefined"
      :title="$t('modal.discardTitle')"
      :message="$t('modal.discardMessage')"
      :confirm-label="$t('modal.discard')"
      @confirm="discard"
      @cancel="asking = undefined"
    />
  </dialog>
</template>

<style scoped>
.modal {
  width: min(760px, calc(100vw - 32px));
  max-height: calc(100vh - 64px);
  padding: 0;
  color: var(--ww-text);
}

.modal:focus {
  outline: none;
}

.modal[open] {
  display: flex;
  flex-direction: column;
}

.modal::backdrop {
  background: color-mix(in srgb, var(--ww-bg) 70%, transparent);
}

.modal__head {
  display: flex;
  gap: var(--ww-space-3);
  justify-content: space-between;
  align-items: center;
  padding: var(--ww-space-4) var(--ww-space-5);
  border-bottom: 1px solid var(--ww-border);
}

.modal__head h2 {
  margin: 0;
  font-size: var(--ww-size-lg);
}

.modal__actions {
  display: flex;
  flex-shrink: 0;
  gap: var(--ww-space-1);
}

.modal__body {
  overflow-y: auto;
  padding: var(--ww-space-5);
}

.modal--full {
  width: calc(100vw - 64px);
  max-width: none;
  height: calc(100dvh - 64px);
}

.modal--full .modal__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

@media (min-width: 641px) {
  .modal--large {
    width: min(1200px, calc(100vw - 64px));
    height: min(820px, calc(100dvh - 64px));
  }
}

/* Not in the top layer (no modal): fixed at the right edge, above the page and below modals. */
.modal--drawer {
  position: fixed;
  inset: 0 0 0 auto;
  z-index: 30;
  width: min(440px, 100vw);
  height: 100dvh;
  max-height: 100dvh;
  margin: 0;
  box-shadow: -8px 0 24px color-mix(in srgb, var(--ww-bg) 70%, transparent);
  border-width: 0 0 0 1px;
  border-radius: var(--ww-radius-xl) 0 0 var(--ww-radius-xl);
}

.modal--drawer[open] {
  animation: drawer-in 0.2s ease-out;
}

@keyframes drawer-in {
  from {
    transform: translateX(100%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .modal--drawer[open] {
    animation: none;
  }
}

/* Phones: a sheet at the bottom, as tall as its content; long content scrolls inside, the page stays visible above. */
@media (max-width: 640px) {
  .modal {
    width: 100vw;
    max-width: 100vw;
    max-height: calc(100dvh - var(--ww-space-8));
    height: fit-content;
    margin: auto 0 0;
    border-width: 1px 0 0;
    border-radius: var(--ww-radius-xl) var(--ww-radius-xl) 0 0;
  }

  .modal--drawer {
    inset: auto 0 0;
  }

  .modal--drawer[open] {
    animation: none;
  }

  .modal--full {
    height: calc(100dvh - var(--ww-space-8));
  }

  .modal__body {
    padding-bottom: calc(var(--ww-space-5) + env(safe-area-inset-bottom));
  }
}
</style>

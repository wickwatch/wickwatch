<script setup lang="ts">
import { inject, nextTick, onMounted, ref, shallowRef, useId, watch } from "vue";
import { isNavigationFailure, NavigationFailureType, routerKey } from "vue-router";
import { holdUnsaved } from "../composables/unsaved";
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
  /** Gets the focus on closing when what had it before is gone, e.g. the button in a row that went. */
  fallbackFocus?: HTMLElement | undefined;
}>();
const emit = defineEmits<{ close: []; prev: []; next: [] }>();
const dialog = ref<HTMLDialogElement>();
const titleId = useId();
/** What waits for the answer to the discard question; undefined while it is not asked. */
const asking = shallowRef<{ discard: () => void; keep?: () => void; replace?: () => void }>();
let returnTo: HTMLElement | null = null;
/** Whether the focus was inside before the content went with closing: a field that had it is gone after the render. */
let hadFocus = false;
watch(
  () => props.open,
  (open) => {
    if (!open) hadFocus = dialog.value?.contains(document.activeElement) ?? false;
  },
);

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
    el.close();
    if (!hadFocus) return;
    if (returnTo?.isConnected && returnTo !== document.body) returnTo.focus();
    else props.fallbackFocus?.focus({ preventScroll: true });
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
  // Already used where the focus is, e.g. by an open menu.
  if (event.defaultPrevented) return;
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
  // The path as it was at the click: a button may have taken itself away since (a removed tag).
  const path = event.composedPath();
  if (path.some((el) => el instanceof HTMLDialogElement || (el === props.keepOpen && el !== undefined))) return;
  requestClose();
}

/** Runs what would lose typed input, with `dirty` only after asking; also for a page that swaps the content. */
function guard(action: () => void) {
  if (!props.dirty) action();
  // Not over a question already there: a click on a link next to a drawer is a click outside it, too.
  else asking.value ??= { discard: action };
}
/**
 * Asks before the page is left. A newer navigation takes the place of the question before it, which is then answered
 * with `replaced`: a navigation may go on, as the router itself drops one that a newer one replaced; anything else
 * must not, as nobody agreed to it.
 */
const askToLeave = (replaced: boolean) =>
  new Promise<boolean>((resolve) => {
    asking.value?.replace?.();
    asking.value = { discard: () => resolve(true), keep: () => resolve(false), replace: () => resolve(replaced) };
  });
/** A navigation was asked about and has not ended: its end is waited for, also when nothing is unsaved any more. */
const leaving = ref(false);
// Leaving would lose it as well: by a link next to a drawer, Back, a reload or logging out.
const router = inject(routerKey, undefined);
watch(
  () => props.open && (props.dirty || leaving.value),
  (on, _, onCleanup) => {
    if (!on) return;
    const address = holdAddress();
    const stops = [
      holdUnsaved(() => (props.dirty ? askToLeave(false) : Promise.resolve(true))),
      router?.beforeEach(async (to) => {
        // The session ended, or the user logged out and was asked before: the login comes first.
        if (to.meta["public"] || !props.dirty) return true;
        leaving.value = true;
        return askToLeave(true);
      }),
      router?.afterEach((_to, _from, failure) => {
        // Replaced by a newer one, which is still being asked about.
        if (isNavigationFailure(failure, NavigationFailureType.cancelled)) return;
        leaving.value = false;
        // On a page that stays (another account, say) it closes; not earlier, as closing may change the address itself.
        if (!failure) void nextTick(() => emit("close"));
        else if (isNavigationFailure(failure, NavigationFailureType.aborted)) address.restore();
      }),
      address.stop,
    ];
    window.addEventListener("beforeunload", onUnload);
    onCleanup(() => {
      for (const stop of stops) stop?.();
      window.removeEventListener("beforeunload", onUnload);
    });
  },
);
// Saved while the question was open: nothing would be lost any more, so what was asked about goes on.
watch(
  () => props.dirty,
  (dirty) => {
    if (!dirty) discard();
  },
);
/**
 * Keeps the address that of the page after staying: Back and Forward change it before anyone is asked, and the router
 * takes back only the last step.
 */
function holdAddress() {
  const position = () => (history.state as { position?: number } | null)?.position;
  const home = position();
  let travelled = false;
  let restoring = false;
  const onTravel = () => {
    if (!restoring) {
      travelled = true;
      return;
    }
    const now = position();
    if (now === undefined || home === undefined || now === home) restoring = false;
    else router?.options.history.go(home - now, false);
  };
  window.addEventListener("popstate", onTravel);
  return {
    /** The router's own step comes first, as an event. A link changes no address before it is let through. */
    restore: () => {
      restoring = travelled;
      travelled = false;
    },
    stop: () => window.removeEventListener("popstate", onTravel),
  };
}
/** The browser then asks with its own text. */
const onUnload = (event: BeforeUnloadEvent) => {
  if (props.dirty) event.preventDefault();
};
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
  const question = asking.value;
  asking.value = undefined;
  question?.discard();
}
function keep() {
  asking.value?.keep?.();
  asking.value = undefined;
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
      @cancel="keep"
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

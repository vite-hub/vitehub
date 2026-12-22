// src/foundation/drag-and-drop/draft-move.ts
import { keepFocus } from "../focus/keep-focus.js";
import { focusables } from "../focus/tabbable.js";
import { deriveState } from "../kernel/derive.js";
import { createSettle } from "../kernel/draft.js";
import { on } from "../kernel/events.js";
function focusIn(item) {
  const active = item?.ownerDocument.activeElement;
  return item && active && item.contains(active) ? [...item.querySelectorAll(focusables)].indexOf(active) : void 0;
}
function refocus(item, at) {
  keepFocus(() => {
    const el = item();
    const target = el?.querySelectorAll(focusables)[at];
    return target && !target.matches(":disabled") ? target : el;
  });
}
function keepingFocus(item, change) {
  const at = focusIn(item());
  const done = change();
  if (done && at !== void 0) {
    refocus(item, at);
  }
  return done;
}
function createDraftMove({
  store,
  draft: draftKey,
  value: valueKey,
  shown,
  same,
  putDown,
  rebase,
  commit,
  say,
  element,
  step,
  onDestroy
}) {
  const stored = () => store.get()[draftKey];
  const value = () => store.get()[valueKey];
  let held = false;
  const draft = () => held ? stored() : null;
  let moved = false;
  let grabbedAt;
  let stopWatchingFocus;
  const writeDraft = (next) => {
    const holding = !!next && next !== resting();
    if (holding && !draft()) {
      grabbedAt = focusIn(element(next.key));
    }
    if (!holding || !draft()) {
      stopWatchingFocus?.();
    }
    moved = holding && !!draft();
    held = holding;
    store.set({ [draftKey]: next });
  };
  const { settle, latest, resting, stop } = createSettle({
    store,
    value,
    draft: stored,
    setDraft: writeDraft,
    shown,
    same,
    putDown
  });
  onDestroy(() => {
    stopWatchingFocus?.();
    stop();
  });
  let stepping = false;
  const inStep = (write) => {
    if (!step || stepping) {
      return write();
    }
    stepping = true;
    try {
      step(write);
    } finally {
      stepping = false;
    }
  };
  const setDraft = (next) => inStep(() => writeDraft(next));
  const focusLater = (key) => refocus(() => element(key), focusIn(element(key)) ?? grabbedAt ?? -1);
  function cancelWhenFocusLeaves(key) {
    const doc = element(key)?.ownerDocument;
    if (!doc) {
      return;
    }
    stopWatchingFocus?.();
    const off = on(
      doc,
      "focusin",
      (event) => {
        const item = element(key);
        if (!item || !event.composedPath().includes(item)) {
          stopWatchingFocus?.();
          cancel(false);
        }
      },
      { capture: true }
    );
    stopWatchingFocus = () => {
      off();
      stopWatchingFocus = void 0;
    };
  }
  deriveState({ store }, [draftKey], (state) => {
    const current = state[draftKey];
    if (!current || !held) {
      return;
    }
    const next = rebase(current, latest(state[valueKey]), moved);
    if (next && same(shown(next), shown(current))) {
      return;
    }
    return { [draftKey]: next };
  });
  function drop(reason, event) {
    const current = draft();
    if (!current) {
      return;
    }
    held = false;
    stopWatchingFocus?.();
    const before = value();
    const changed = !same(shown(current), latest());
    inStep(() => {
      if (changed && !commit(current, { reason, event })) {
        writeDraft(resting());
        say("cancel", current, latest());
        return;
      }
      say("drop", current, shown(current));
      if (!changed) {
        writeDraft(resting());
      } else if (value() !== before) {
        writeDraft(null);
      } else {
        settle(current, before);
      }
    });
    if (!current.pointer) {
      focusLater(current.key);
    }
  }
  function cancel(refocus2 = true) {
    const current = draft();
    if (!current) {
      return;
    }
    setDraft(resting());
    say("cancel", current, latest());
    if (!current.pointer && refocus2) {
      focusLater(current.key);
    }
  }
  return {
    draft,
    latest,
    setDraft,
    inStep,
    focusLater,
    cancelWhenFocusLeaves,
    drop,
    cancel
  };
}
export {
  createDraftMove,
  keepingFocus
};

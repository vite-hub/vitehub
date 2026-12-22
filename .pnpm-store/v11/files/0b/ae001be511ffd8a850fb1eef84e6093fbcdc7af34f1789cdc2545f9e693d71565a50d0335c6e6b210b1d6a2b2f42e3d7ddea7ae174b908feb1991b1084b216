// src/foundation/disclosure/disclosure.ts
import {
  bindFindable,
  bindPanel,
  hiddenAttrs,
  supportsHiddenUntilFound
} from "../motion/panel.js";
import { openAttrs } from "../kernel/attrs.js";
function createPendingReason(none) {
  let reason = none;
  let askedAt = 0;
  return {
    set(next) {
      reason = next;
      askedAt = Date.now();
    },
    // The reason for the value that just arrived, once.
    take() {
      const taken = Date.now() - askedAt < 100 ? reason : none;
      reason = none;
      return taken;
    }
  };
}
var pointerFocus = { preventScroll: true, focusVisible: false };
function focusPressedTrigger(el) {
  if (el && typeof document !== "undefined" && document.activeElement !== el) {
    el.focus(pointerFocus);
  }
}
export {
  bindFindable,
  bindPanel,
  createPendingReason,
  focusPressedTrigger,
  hiddenAttrs,
  openAttrs,
  supportsHiddenUntilFound
};

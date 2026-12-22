// src/foundation/focus/keep-focus.ts
import { activeElement, composedClosest } from "../platform/platform.js";
var focusLost = (active) => active === active.ownerDocument.body || !active.isConnected || active.matches(":disabled") || composedClosest(active, "[inert]") !== null || active.checkVisibility?.({ visibilityProperty: true }) === false;
function keepFocus(element) {
  const restore = () => {
    const el = element();
    const active = el && activeElement(el.ownerDocument);
    if (el && active !== el && (!active || focusLost(active) || active.contains(el))) {
      el.focus();
    }
  };
  queueMicrotask(restore);
  setTimeout(restore);
}
export {
  focusLost,
  keepFocus
};

// src/foundation/focus/press-keeps-focus.ts
import { on } from "../kernel/events.js";
var fields = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
var touchPressWait = 1e3;
function holdFocus(event, { el }) {
  const field = event.target.closest(fields);
  if (field && !field.contains(el ?? null)) {
    return;
  }
  event.preventDefault();
}
var pressKeepsFocus = { pointerdown: holdFocus, mousedown: holdFocus };
function createTouchPress() {
  let stop;
  let held;
  function cancel() {
    stop?.();
    stop = void 0;
    held = void 0;
  }
  function end() {
    const leave = held;
    cancel();
    if (leave) {
      setTimeout(leave);
    }
  }
  return {
    start(event) {
      if (event.pointerType !== "touch") {
        return;
      }
      const doc = event.target.ownerDocument;
      const offs = ["click", "pointercancel", "pointerdown"].map(
        (type) => on(doc, type, end, { capture: true })
      );
      stop = () => offs.forEach((off) => off());
    },
    // Runs `leave` once the touch press in progress ends, and says whether one is.
    hold(leave) {
      if (!stop) {
        return false;
      }
      held = leave;
      const timer = setTimeout(end, touchPressWait);
      const unlisten = stop;
      stop = () => {
        unlisten();
        clearTimeout(timer);
      };
      return true;
    },
    cancel
  };
}
export {
  createTouchPress,
  holdFocus,
  pressKeepsFocus
};

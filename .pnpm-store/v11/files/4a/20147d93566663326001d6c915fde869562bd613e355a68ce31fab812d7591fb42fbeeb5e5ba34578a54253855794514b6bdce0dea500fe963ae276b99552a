// src/components/tooltip/tooltip-parts.ts
import { popupArrow } from "../../foundation/popups/popup-slots.js";
import { shortcutSlot } from "../../foundation/shortcuts/shortcut-slot.js";
var tooltipSlot = (definition) => definition;
var tooltipArrow = /* @__PURE__ */ (() => ({
  slots: {
    arrow: popupArrow(tooltipSlot)
  }
}))();
var tooltipShortcut = /* @__PURE__ */ (() => ({
  slots: {
    // Without keys of its own, it shows the tooltip's shortcut, which names its
    // trigger before the tooltip wakes, and so writes its keys asleep too.
    shortcut: shortcutSlot(tooltipSlot, (state) => state.shortcut)
  }
}))();
export {
  tooltipArrow,
  tooltipShortcut
};

// src/components/select/select-keyboard.ts
import { isTypeaheadKey } from "../../foundation/text/typeahead.js";
import {
  composedClosest,
  composedContains,
  isApple
} from "../../foundation/platform/platform.js";
import "../../foundation/lists/listbox.js";
import { activateOption } from "../../foundation/lists/listbox-control.js";
import { listStep } from "../../foundation/lists/listbox-keyboard.js";
import { isDisabled } from "../../foundation/lists/listbox-parts.js";
import { on } from "../../foundation/kernel/events.js";
import "../../foundation/lists/listbox-value.js";
var HOLD_MS = 200;
var DRAG_PX = 4;
function createSelectKeyboard({
  store,
  listbox,
  selection,
  show,
  hide,
  choose,
  setValue,
  prepare,
  searchElement,
  popupKeyDown
}) {
  let pressClick = false;
  function triggerTypeahead(event) {
    const state = store.get();
    if (state.multiple || state.readOnly || isDisabled(state)) {
      return false;
    }
    const found = listbox.search(event.key, selection.keys()[0] ?? null);
    if (!found) {
      return event.key !== " ";
    }
    const entry = listbox.find(found.key) ?? found;
    listbox.remember(entry.key, entry.label, entry.value);
    setValue(entry.value, { reason: "list-navigation", event });
    return true;
  }
  function onTriggerKeyDown(event, trigger) {
    const { open, virtualFocus, searchable, focusInList } = store.get();
    if (open) {
      if (virtualFocus && !searchable && !focusInList) {
        onListKeyDown(event, trigger);
      }
      return;
    }
    if (event.key === " " && listbox.typing()) {
      event.preventDefault();
      if (triggerTypeahead(event)) {
        return;
      }
    }
    const focus = initialHighlightFor(event.key);
    if (focus) {
      event.preventDefault();
      show({ event, by: "keyboard", focus });
      return;
    }
    const nativeButton = trigger?.tagName === "BUTTON";
    if (!nativeButton && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      show({ event, by: "keyboard" });
      return;
    }
    if (isTypeaheadKey(event) && event.key !== " ") {
      prepare();
      if (triggerTypeahead(event)) {
        event.preventDefault();
      }
    }
  }
  function onContentKeyDown(event) {
    if (event.target === searchElement()) {
      return;
    }
    onListKeyDown(event);
  }
  function onListKeyDown(event, trigger) {
    const { highlighted } = store.get();
    if (event.altKey && event.key === "ArrowDown") {
      return;
    }
    if (event.altKey && event.key === "ArrowUp") {
      return chooseAndClose(event);
    }
    const step = selectStep(event, { field: false });
    if (step !== void 0) {
      return moveHighlight(event, step);
    }
    switch (event.key) {
      case "Tab":
        if (trigger) {
          return hide({ reason: "focus-out", event, focus: false });
        }
        return popupKeyDown(event);
      case "Escape":
        return popupKeyDown(event);
      case "Enter":
      case " ":
        return activate(event, highlighted);
    }
    if (isTypeaheadKey(event)) {
      highlightTyped(event, highlighted);
    }
  }
  function moveHighlight(event, step) {
    event.preventDefault();
    listbox.move(step, event);
  }
  function chooseAndClose(event) {
    const { highlighted, multiple } = store.get();
    event.preventDefault();
    if (highlighted !== null && !multiple) {
      choose(highlighted, event);
    } else {
      hide({ reason: "item-press", event });
    }
  }
  function activate(event, highlighted) {
    if (event.key === " " && listbox.typing()) {
      if (highlightTyped(event, highlighted)) {
        return;
      }
      listbox.resetTyping();
    }
    event.preventDefault();
    if (highlighted === null) {
      return;
    }
    activateOption(listbox, highlighted, choose, event);
  }
  function highlightTyped(event, highlighted) {
    const found = listbox.search(event.key, highlighted);
    if (!found) {
      return false;
    }
    event.preventDefault();
    listbox.highlight(found.key, { event });
    return true;
  }
  function pointerPress(trigger, event) {
    pressClick = true;
    const opening = !store.get().open;
    if (opening) {
      show({ event, by: "pointer" });
    } else {
      hide({ reason: "trigger-press", event });
    }
    const start = { x: event.clientX, y: event.clientY };
    const off = on(trigger.ownerDocument, "pointerup", (up) => {
      off();
      const target = up.composedPath()[0];
      if (!composedContains(trigger, target)) {
        pressClick = false;
      }
      if (!opening) {
        return;
      }
      const held = up.timeStamp - event.timeStamp >= HOLD_MS;
      const moved = Math.hypot(up.clientX - start.x, up.clientY - start.y) > DRAG_PX;
      if (!held && !moved || composedContains(trigger, target)) {
        return;
      }
      const option = composedClosest(target, '[role="option"]');
      const entry = option && listbox.entries().find((entry2) => listbox.element(entry2.key) === option);
      if (entry) {
        choose(entry.key, up);
      }
    });
  }
  return {
    onTriggerKeyDown,
    onContentKeyDown,
    pointerPress,
    // Whether the click that just happened follows a press that already opened or closed the list.
    consumePressClick() {
      const pressed = pressClick;
      pressClick = false;
      return pressed;
    }
  };
}
function selectStep(event, { field }) {
  if (event.key === "PageUp" || !field && event.key === "Home") {
    return "first";
  }
  if (event.key === "PageDown" || !field && event.key === "End") {
    return "last";
  }
  return listStep(event, { apple: isApple() });
}
function initialHighlightFor(key) {
  if (key === "ArrowDown" || key === "ArrowUp") {
    return "selected";
  }
  if (key === "Home") {
    return "first";
  }
  if (key === "End") {
    return "last";
  }
}
export {
  createSelectKeyboard,
  selectStep
};

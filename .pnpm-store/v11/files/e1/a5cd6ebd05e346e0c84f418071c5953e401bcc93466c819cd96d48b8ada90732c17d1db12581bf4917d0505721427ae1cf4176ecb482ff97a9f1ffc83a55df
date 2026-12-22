// src/foundation/lists/listbox-popup.ts
import { afterBind } from "../kernel/after-bind.js";
import "./async-options.js";
import { listName } from "./field-name.js";
import { isDisabled, listStepKeys } from "./listbox-parts.js";
import { flagWhileBound } from "../kernel/bound-keys.js";
import { pressKeepsFocus } from "../focus/press-keeps-focus.js";
import "../platform/position.js";
import { popupContentAttrs } from "../popups/popup.js";
import { registerPopupElement } from "../popups/popup-elements.js";
import { contentAnchor, placementOptions } from "../popups/popup-features.js";
import { sheetSnapPoints } from "../popups/presentation.js";
import { on } from "../kernel/events.js";
import { onProps } from "../kernel/part.js";
var inputState = (state) => ({
  open: state.open,
  disabled: isDisabled(state),
  readOnly: state.readOnly,
  required: state.required
});
var listId = (state, id) => `${id}-${state.listed ? "list" : "content"}`;
var unnamed = { "aria-labelledby": void 0, "aria-label": void 0 };
function listContentPart() {
  return {
    props: {
      side: "string",
      align: "string",
      sideOffset: "number",
      alignOffset: "number",
      collisionPadding: "number",
      arrowPadding: "number",
      container: "value",
      anchor: "string",
      keepMounted: "boolean"
    },
    connect: registerPopupElement,
    present: (state, { props }) => state.mounted || !!props.keepMounted || !!state.prepared,
    role: (state) => state.listed ? "presentation" : "listbox",
    roles: ["presentation", "listbox"],
    // Only while a screen reader moved real focus into the list. Otherwise the field's input takes them.
    keys: [...listStepKeys, "Home", "End", "Enter", " ", "typeahead"],
    attrs: (state, { id }) => ({
      ...popupContentAttrs(state, id),
      "aria-multiselectable": !state.listed && state.multiple ? "true" : void 0,
      ...state.listed ? unnamed : listName(state, id),
      "aria-busy": !state.listed && state.status === "loading" ? "true" : void 0,
      "data-presentation": state.presentation
    }),
    on: {
      ...pressKeepsFocus,
      keydown: (event, { api }) => api.internal.onListKeyDown(event)
    },
    bind(el, part) {
      const { internal } = part.api;
      const unbind = bindListContent(el, part.key, part.store, internal, {
        part,
        anchor: internal.anchorElement,
        // A sheet opens at half the screen at most, and grows for the keyboard.
        snapPoints: sheetSnapPoints
      });
      const unlisten = on(el, "pointerdown", internal.touchPress.start);
      return () => {
        unbind();
        unlisten();
      };
    }
  };
}
function bindListContent(el, key, flags, internal, config) {
  const { aligned } = config;
  let active = true;
  afterBind(() => active && flags.set({ settled: true }));
  const unloading = internal.loadMore.bind(el);
  const unbind = internal.presentation.bind(el, {
    snapPoints: config.snapPoints,
    anchor: () => contentAnchor(
      el,
      internal.contentProps(key).anchor,
      () => aligned?.() || config.anchor()
    ),
    position: () => {
      const props = internal.contentProps(key);
      const over = aligned?.() ? { ...props, side: "bottom", align: "start", sideOffset: 0 } : props;
      return placementOptions(over, { align: "start" }, internal.arrowElement());
    },
    rendered: (listener) => onProps(config.part, listener),
    // Focus stays in the field, unless a screen reader's tap moved it into
    // the list. An arrow key that opened the list highlights now.
    initialFocus: internal.initialFocus,
    chosenFocus: internal.chosenFocus
  });
  return () => {
    active = false;
    unloading();
    unbind();
    flags.set({ settled: false });
  };
}
function leaveField(event, {
  api,
  store
}) {
  const { internal } = api;
  const inside = (target) => !!target && (internal.ownsElement(target) || !!internal.contentElement()?.contains(target));
  const leave = () => internal.hide({ reason: "focus-out", event });
  const next = event.relatedTarget;
  if (!store.get().open || inside(next)) {
    return;
  }
  if (next) {
    return leave();
  }
  if (store.get().presentation === "sheet" || !document.hasFocus()) {
    return;
  }
  const held = internal.touchPress.hold(() => {
    if (store.get().open && !inside(document.activeElement)) {
      leave();
    }
  });
  if (!held) {
    leave();
  }
}
function listPart() {
  return {
    role: "listbox",
    keys: {
      none: "The field's input handles them, or the content around the list once focus is in it."
    },
    attrs: (state, { id }) => ({
      id: `${id}-list`,
      "aria-multiselectable": state.multiple ? "true" : void 0,
      ...listName(state, id),
      "aria-busy": state.status === "loading" ? "true" : void 0
    }),
    bind: (el, { store }) => flagWhileBound(store, "listed")
  };
}
export {
  bindListContent,
  inputState,
  leaveField,
  listContentPart,
  listId,
  listPart
};

// src/components/dialog/dialog.ts
import {
  createPopupController
} from "../../foundation/popups/popup.js";
import { modalAttribute } from "../../foundation/popups/modal-attribute.js";
import { dialogPreset } from "../../foundation/popups/popup-presets.js";
import { openAttrs } from "../../foundation/kernel/attrs.js";
import { partsOf, propsAsleep } from "../../foundation/kernel/part.js";
import { defineDialog } from "./dialog-primitive.js";
import {
  alertDialog,
  confirm,
  createAlertDialogController,
  createConfirm
} from "./alert-dialog.js";
function createDialogController() {
  return createPopupController();
}
function placedViewport(el, part) {
  for (const other of partsOf(part)) {
    if (other.slot === "viewport" && other.props.placed) {
      const slot = el.getAttribute("data-slot")?.replace(/content$/, "viewport");
      return el.parentElement?.closest(`[data-slot="${slot}"]`);
    }
  }
}
function viewportAround(view) {
  const asleep = propsAsleep(view, "viewport");
  if (asleep) {
    return asleep.placed ? asleep : void 0;
  }
  for (const other of view.api.internal.parts()) {
    if (other.slot === "viewport" && other.props.placed) {
      return other.props;
    }
  }
}
var presentable = {
  rules() {
    let sheet;
    return {
      preset: dialogPreset,
      bind: (el, part) => ({
        onSheet: (next) => sheet = next,
        host: () => (part && placedViewport(el, part)) ?? void 0
      }),
      onRefuse: () => sheet?.nudge()
    };
  },
  around: viewportAround,
  // The content renders a viewport around itself only as a sheet. One the app
  // placed renders with the content, and goes into the top layer in its stead.
  slots: (slot) => ({
    viewport: slot({
      props: { placed: "boolean", keepMounted: "boolean" },
      present: (state, { props }) => props.placed ? state.mounted || !!props.keepMounted : state.presentation === "sheet",
      state: (state) => ({
        open: state.open,
        presentation: state.presentation
      }),
      attrs: (state, { props }) => props.placed ? {
        hidden: state.mounted ? void 0 : "",
        ...openAttrs(state.open),
        "data-presentation": state.presentation
      } : {},
      bind: (el, { api, props }) => props.placed ? api.internal.preset.resetStyles?.bind(el) : void 0
    })
  })
};
var dialogPrimitive = /* @__PURE__ */ defineDialog(
  "dialog",
  false,
  {
    onOpenChange: "callback",
    onPayloadChange: "callback",
    modal: modalAttribute,
    closeOnOutsidePress: "boolean",
    presentation: "string",
    controller: "value"
  },
  presentable
);
var dialog = dialogPrimitive;
export {
  alertDialog,
  confirm,
  createAlertDialogController,
  createConfirm,
  createDialogController,
  dialog,
  dialogPreset
};

// src/components/hover-card/hover-card.ts
import { dev } from "#dev";
import { checkName } from "#name-check";
import { openAttrs } from "../../foundation/kernel/attrs.js";
import { trackInput } from "../../foundation/kernel/modality.js";
import { nextAsleep } from "../../foundation/kernel/part.js";
import { createPopupController } from "../../foundation/popups/popup.js";
import "../../foundation/platform/position.js";
import {
  createPopup,
  popupState
} from "../../foundation/popups/create-popup.js";
import { preparePosition } from "../../foundation/platform/position.js";
import { styleReset } from "../../foundation/popups/popup-features.js";
import { hoverCardPreset } from "../../foundation/popups/popup-hover-presets.js";
import {
  bindTrigger,
  popupArrow,
  popupContent,
  popupTrigger
} from "../../foundation/popups/popup-slots.js";
import { definePrimitive } from "../../foundation/kernel/primitive.js";
function createHoverCardController() {
  return createPopupController();
}
function hoverCardApiBody(context) {
  return createPopup(context, { preset: hoverCardPreset });
}
var hoverCardApi = hoverCardApiBody;
var hoverCardPrimitive = /* @__PURE__ */ definePrimitive({
  name: "hover-card",
  options: {
    container: "value",
    open: "boolean",
    defaultOpen: "boolean",
    onOpenChange: "callback",
    onOpenChangeComplete: "callback",
    onPayloadChange: "callback",
    delay: "number",
    closeDelay: "number",
    disabled: "boolean",
    controller: "value"
  },
  state: (options) => popupState(options),
  asleep: (options) => options.open === void 0 && !options.defaultOpen && !options.controller,
  sync: (options) => options.open === void 0 ? {} : { open: options.open },
  api: hoverCardApi,
  slots: (slot) => {
    const trigger = popupTrigger(slot);
    const content = popupContent(slot);
    return {
      // A link, usually. Pressing it follows the link, so only hover and focus open the card.
      trigger: slot({
        ...trigger,
        props: { id: "id", payload: "value" },
        state: (state, { key }) => ({
          open: state.open && (state.trigger === null || state.trigger === key)
        }),
        attrs: (state, { key }) => openAttrs(
          state.open && (state.trigger === null || state.trigger === key)
        ),
        bind: void 0,
        asleep(el, part) {
          const { key, id, store } = part;
          if (dev) {
            checkName(el, "The trigger", { component: "hover-card", id });
          }
          styleReset.prepareClient("hover-card", "content");
          preparePosition();
          trackInput();
          const unbind = bindTrigger(
            store,
            key,
            (leaving) => nextAsleep(part, "trigger", leaving)
          );
          if (store.get().trigger === key && !el.hasAttribute("id")) {
            el.id = `${id}-trigger`;
          }
          return unbind;
        }
      }),
      content: slot({
        ...content,
        role: void 0,
        present: (state, { props }) => state.mounted || !!props.keepMounted,
        props: {
          side: "string",
          align: "string",
          sideOffset: "number",
          alignOffset: "number",
          collisionPadding: "number",
          container: "value",
          arrowPadding: "number",
          anchor: "string",
          keepMounted: "boolean"
        },
        state: (state) => ({ open: state.open, payload: state.payload })
      }),
      arrow: popupArrow(slot)
    };
  },
  agent: { actions: ["setOpen"] }
});
var hoverCard = hoverCardPrimitive;
export {
  createHoverCardController,
  hoverCard,
  hoverCardPreset
};

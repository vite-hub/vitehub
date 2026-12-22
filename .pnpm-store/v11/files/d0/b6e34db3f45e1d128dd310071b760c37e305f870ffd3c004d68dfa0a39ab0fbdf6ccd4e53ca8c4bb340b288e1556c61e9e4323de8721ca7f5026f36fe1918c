// src/components/drawer/drawer.ts
import { dev, warn } from "#dev";
import { checkName } from "#name-check";
import {
  contents,
  ownsKey
} from "../dialog/dialog-api.js";
import { dialogSlots } from "../dialog/dialog-parts.js";
import { initialApple } from "../../foundation/platform/platform.js";
import {
  createPopupController,
  popupContentAttrs,
  popupShownAttrs
} from "../../foundation/popups/popup.js";
import { modalAttribute } from "../../foundation/popups/modal-attribute.js";
import { registerPopupElement } from "../../foundation/popups/popup-elements.js";
import { settleFlag } from "../../foundation/kernel/bound-keys.js";
import {
  physicalSide
} from "../../foundation/platform/sides.js";
import {
  defaultSnap,
  drawerApi,
  handleTouchAction,
  interactiveByOrder,
  loadSheet,
  sheetLoaded
} from "./drawer-api.js";
import { openAttrs } from "../../foundation/kernel/attrs.js";
import { definePrimitive } from "../../foundation/kernel/primitive.js";
import { live } from "../../foundation/kernel/live.js";
import { propsAsleep } from "../../foundation/kernel/part.js";
import {
  sheetPhysics
} from "../../foundation/motion/physics.js";
function createDrawerController() {
  return createPopupController();
}
var handleKeys = {
  bottom: { ArrowUp: "expand", ArrowDown: "collapse" },
  top: { ArrowDown: "expand", ArrowUp: "collapse" },
  left: { ArrowRight: "expand", ArrowLeft: "collapse" },
  right: { ArrowLeft: "expand", ArrowRight: "collapse" }
};
function snapPointOf(value) {
  const trimmed = value.trim();
  return /^[\d.]+$/.test(trimmed) ? Number(trimmed) : trimmed;
}
var snapPointAttribute = (attribute) => attribute === null ? void 0 : snapPointOf(attribute);
var snapPointsAttribute = (attribute) => attribute?.split(",").map(snapPointOf);
function reuse(definition) {
  return definition;
}
var drawerPrimitive = /* @__PURE__ */ definePrimitive({
  name: "drawer",
  options: {
    container: "value",
    open: "boolean",
    defaultOpen: "boolean",
    onOpenChangeComplete: "callback",
    dismissible: "boolean",
    onDismissAttempt: "callback",
    persistentElements: "list",
    pendingAnnouncement: "string",
    onOpenChange: "callback",
    onPayloadChange: "callback",
    modal: modalAttribute,
    closeOnOutsidePress: "boolean",
    controller: "value",
    snapPoints: snapPointsAttribute,
    snapPoint: snapPointAttribute,
    defaultSnapPoint: snapPointAttribute,
    onSnapPointChange: "callback",
    side: "string",
    modalAbove: snapPointAttribute,
    driver: "string",
    expandOnScroll: "boolean",
    physics: "value",
    themeColor: "boolean",
    preventEdgeSwipe: "boolean"
  },
  state: (options) => {
    const open = options.open ?? options.defaultOpen ?? false;
    const snapPoint = options.snapPoint !== void 0 ? options.snapPoint : open ? defaultSnap(options) : null;
    const interactive = open && interactiveByOrder(options, snapPoint);
    return {
      open,
      mounted: open,
      // Unknown until the parts bind: the server names an open drawer by its title.
      titled: null,
      described: false,
      trigger: null,
      payload: void 0,
      modal: interactive ? false : options.modal ?? true,
      nested: false,
      stack: 0,
      pending: null,
      errors: {},
      apple: initialApple(),
      presentation: "sheet",
      snapPoint,
      dragging: false,
      interactive,
      modalSetting: options.modal ?? true,
      side: physicalSide(options.side ?? "bottom", false),
      snapIndex: -1,
      snapCount: options.snapPoints?.length ?? 1
    };
  },
  live: ["dragging"],
  controlled: ["open", "snapPoint"],
  asleep: (options) => options.open === void 0 && !options.defaultOpen && !options.controller && options.snapPoint === void 0,
  sync: (options) => ({
    ...options.open !== void 0 && { open: options.open },
    ...options.snapPoint !== void 0 && { snapPoint: options.snapPoint },
    modalSetting: options.modal ?? true
  }),
  api: (context) => drawerApi(context),
  slots: (slot) => {
    const shared = dialogSlots((definition) => definition, { name: "drawer" });
    return {
      trigger: reuse(shared.trigger),
      title: reuse(shared.title),
      description: reuse(shared.description),
      close: reuse(shared.close),
      shortcut: reuse(shared.shortcut),
      backdrop: slot({
        state: (state) => ({
          open: state.open,
          nested: state.nested,
          nestedOpen: state.stack > 0,
          interactive: state.interactive
        }),
        present: (state, part) => state.mounted || !!(propsAsleep(part, "content") ?? part.api.internal.contentProps()).keepMounted,
        role: "presentation",
        attrs: (state) => ({
          ...popupShownAttrs(state),
          "data-nested": state.nested ? "" : void 0,
          "data-nested-open": state.stack > 0 ? "" : void 0,
          "data-interactive": state.interactive ? "" : void 0
        }),
        live: live((state) => ({
          "data-dragging": state.dragging ? "" : void 0
        })),
        bind(el, { api, store }) {
          api.internal.preset.resetStyles?.bind(el);
          const write = () => el.style.pointerEvents = store.get().interactive ? "none" : "";
          write();
          const off = store.subscribe(write);
          const unbind = api.internal.popup.backdrop(el);
          return () => {
            off();
            unbind();
            el.style.removeProperty("pointer-events");
          };
        }
      }),
      // The full-screen element the content sits in, rendered by the adapters
      // around it. It's what goes into the top layer, and the scroller for
      // the scroll-snap driver.
      viewport: slot({
        present: (state, part) => state.mounted || !!(propsAsleep(part, "content") ?? part.api.internal.contentProps()).keepMounted,
        attrs: (state) => ({
          hidden: state.mounted ? void 0 : "",
          "data-side": state.side,
          ...openAttrs(state.open)
        })
      }),
      content: slot({
        props: {
          container: "value",
          initialFocus: "string",
          finalFocus: "string",
          keepMounted: "boolean"
        },
        connect: registerPopupElement,
        role: "dialog",
        state: (state) => ({
          open: state.open,
          modal: state.modal,
          nested: state.nested,
          nestedOpen: state.stack > 0,
          stack: state.stack,
          payload: state.payload,
          pending: state.pending !== null,
          snapPoint: state.snapPoint,
          expanded: state.snapCount > 0 && state.snapIndex === state.snapCount - 1,
          dragging: state.dragging,
          side: state.side,
          interactive: state.interactive
        }),
        present: (state, { props }) => state.mounted || !!props.keepMounted,
        attrs: (state, { id, api }) => ({
          ...popupContentAttrs(state, id),
          ...api.internal.triggerName?.contentAttrs(state, id),
          "aria-describedby": state.described ? `${id}-description` : void 0,
          "data-side": state.side,
          "data-snap-point": state.snapPoint === null ? void 0 : String(state.snapPoint),
          "data-expanded": state.snapCount > 0 && state.snapIndex === state.snapCount - 1 ? "" : void 0,
          "data-interactive": state.interactive ? "" : void 0,
          "data-nested": state.nested ? "" : void 0,
          "data-nested-open": state.stack > 0 ? "" : void 0
        }),
        live: live((state) => ({
          "data-dragging": state.dragging ? "" : void 0
        })),
        on: {
          keydown(event, { api, el }) {
            if (ownsKey(el, event)) {
              api.internal.popup.keydown(event);
            }
          }
        },
        bind(el, { api, id, store }) {
          contents.add(el);
          settleFlag(store, "titled");
          if (dev && el.parentElement?.closest("form")) {
            warn(
              "The content renders inside a form, so its fields belong to that form and Enter in one can submit it. Pass `container` to render it elsewhere.",
              {
                component: "drawer",
                id
              }
            );
          }
          let detach;
          let cancelled = false;
          const start = () => {
            const host = el.parentElement;
            if (!host) {
              return;
            }
            api.internal.attach(el, host, api.internal.backdropElement);
            const unbind = api.internal.popup.bind(el, {
              initialFocus: api.internal.initialFocus,
              chosenFocus: api.internal.chosenFocus,
              backdrop: api.internal.backdropElement,
              host: () => host
            });
            detach = () => {
              unbind();
              api.internal.detach();
            };
          };
          const begin = () => {
            if (el.parentElement) {
              start();
            } else {
              queueMicrotask(() => {
                if (!cancelled) {
                  start();
                }
              });
            }
          };
          let waiting;
          if (sheetLoaded()) {
            begin();
          } else {
            const hide = () => el.hidden || (el.hidden = true);
            waiting = new MutationObserver(hide);
            if (store.get().open && api.internal.popup.opener() !== "initial") {
              hide();
            }
            waiting.observe(el, { attributeFilter: ["hidden"] });
            loadSheet().then(() => {
              waiting?.disconnect();
              if (!cancelled) {
                el.hidden = !store.get().mounted;
                begin();
              }
            });
          }
          return () => {
            cancelled = true;
            waiting?.disconnect();
            detach?.();
            contents.delete(el);
          };
        }
      }),
      // The grabber: a press goes to the next larger snap point, wrapping;
      // arrow keys along the drawer's axis step without wrapping; Home and
      // End go to the smallest and the largest.
      handle: slot({
        state: (state) => ({
          snapPoint: state.snapPoint,
          canExpand: state.snapIndex >= 0 && state.snapIndex < state.snapCount - 1,
          canCollapse: state.snapIndex > 0
        }),
        attrs: (state, { id }) => ({
          type: "button",
          "aria-controls": state.mounted ? `${id}-content` : void 0,
          "data-snap-point": state.snapPoint === null ? void 0 : String(state.snapPoint),
          "data-expanded": state.snapCount > 0 && state.snapIndex === state.snapCount - 1 ? "" : void 0
        }),
        press: ({ api }, event) => api.internal.stepHandle("cycle", "handle-press", event),
        on: {
          keydown(event, { api, store }) {
            const action = event.key === "Home" ? "first" : event.key === "End" ? "last" : handleKeys[store.get().side][event.key];
            if (!action) {
              return;
            }
            event.preventDefault();
            api.internal.stepHandle(action, "handle-key", event);
          }
        },
        bind(el, { id }) {
          el.style.touchAction = handleTouchAction(el);
          checkName(el, "The handle", { component: "drawer", id });
          return () => el.style.removeProperty("touch-action");
        }
      }),
      // An element that follows the drawer, like the page behind it, through
      // its keyframes and the `--drawer-*` variables.
      outlet: slot({
        props: { id: "id", keyframes: "value" },
        state: (state) => ({ open: state.open }),
        attrs: (state) => openAttrs(state.open),
        bind(el, { api, key }) {
          return api.internal.registerOutlet(el, key);
        }
      })
    };
  },
  agent: { actions: ["setOpen", "setSnapPoint"] }
});
var drawer = drawerPrimitive;
export {
  createDrawerController,
  drawer,
  sheetPhysics
};

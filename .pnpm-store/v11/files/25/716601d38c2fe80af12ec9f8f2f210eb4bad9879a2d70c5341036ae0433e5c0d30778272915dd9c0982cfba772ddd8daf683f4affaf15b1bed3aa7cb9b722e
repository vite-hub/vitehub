// src/components/drawer/drawer-api.ts
import { dev, warn } from "#dev";
import { dialogApi } from "../dialog/dialog-api.js";
import { parentSheet, sheetLayers } from "../../foundation/popups/sheet-layers.js";
import {
  findSnapIndex,
  isAtOrBelow
} from "../../foundation/motion/snap-points.js";
import { sameValue } from "../../foundation/kernel/store.js";
import { deriveFromOptions, deriveState } from "../../foundation/kernel/derive.js";
import { createChange } from "../../foundation/kernel/input-source.js";
import { drawerPreset } from "../../foundation/popups/popup-presets.js";
import { whenKept } from "../../foundation/kernel/keep.js";
var sheetCode;
var loadingSheet;
var loadSheet = () => loadingSheet ??= import("../../foundation/popups/sheet.js").then(
  (code) => {
    sheetCode = code;
    code.prepareSheet();
  },
  // Without its code, the drawer opens and closes like a dialog.
  () => {
  }
);
var sheetLoaded = () => !!sheetCode;
function defaultSnap(options) {
  return options.defaultSnapPoint ?? options.snapPoints?.[0] ?? "content";
}
function interactiveByOrder(options, point) {
  if (options.modalAbove === void 0 || point === null) {
    return false;
  }
  const points = options.snapPoints ?? ["content"];
  const above = points.findIndex(
    (entry) => sameValue(entry, options.modalAbove)
  );
  const index = points.findIndex((entry) => sameValue(entry, point));
  return above >= 0 && index >= 0 && index <= above;
}
var handleTouchAction = (handle) => handle.closest("[data-driver]")?.getAttribute("data-driver") === "scroll-snap" ? "pan-y" : "none";
var shapeOf = (options) => [
  options.side ?? "bottom",
  options.driver ?? "auto",
  !!options.preventEdgeSwipe,
  options.driver === void 0 || options.driver === "auto" ? [options.modalAbove === void 0, options.expandOnScroll !== false] : []
].join();
function stepSnapIndex(index, count, action) {
  if (count === 0) {
    return -1;
  }
  if (action === "first") {
    return 0;
  }
  if (action === "last") {
    return count - 1;
  }
  if (action === "cycle") {
    return (index + 1) % count;
  }
  if (action === "expand") {
    return Math.min(count - 1, index + 1);
  }
  return Math.max(0, index - 1);
}
function drawerApiBody(context) {
  const { store, options } = context;
  const change = createChange(context);
  let stackedOn;
  let resolved = [];
  let outlets = [];
  let sheet;
  whenKept(() => {
    loadSheet();
  });
  const dialog = dialogApi(
    context,
    false,
    {
      preset: drawerPreset,
      // The popup layer shows the content: the sheet rises, unless it's open from the start.
      onShow(layer) {
        sheetLayers.set(layer, () => sheet);
        stackedOn = parentSheet(layer);
        if (store.get().open) {
          sheet?.open(popup.opener() !== "initial");
        }
        return () => sheetLayers.delete(layer);
      },
      onOpenChange(open) {
        if (!open) {
          sheet?.close();
        }
      },
      // Android's back steps the drawer down a snap point before it closes it.
      intercept(reason, event) {
        if (reason !== "back") {
          return false;
        }
        const index = findSnapIndex(resolved, store.get().snapPoint);
        if (index <= 0) {
          return false;
        }
        snapTo(resolved[index - 1].value, "back", event);
        return true;
      },
      onRefuse: () => sheet?.nudge()
    }
  );
  const { popup, hide, dismissal } = dialog.internal;
  function snapTo(point, reason, event) {
    return change("snapPoint", point, { reason, event });
  }
  function opened(state, given = options()) {
    const snapPoint = given.snapPoint === void 0 && state.snapPoint === null ? defaultSnap(given) : state.snapPoint;
    return { snapPoint, interactive: interactiveByOrder(given, snapPoint) };
  }
  const forgetsSnap = (state, given = options()) => given.snapPoint === void 0 && state.snapPoint !== null;
  deriveFromOptions(
    context,
    ["snapPoint", "interactive"],
    (synced, state, arriving) => {
      if (synced.open === void 0 || synced.open === state.open) {
        return;
      }
      const next = { ...state, ...synced };
      if (next.open) {
        return opened(next, arriving);
      }
      if (!next.mounted && forgetsSnap(next, arriving)) {
        return { snapPoint: null };
      }
    }
  );
  deriveFromOptions(
    context,
    ["snapPoint"],
    (synced, state, arriving) => {
      const point = synced.snapPoint ?? state.snapPoint;
      if (arriving.snapPoint !== void 0 || point === null) {
        return;
      }
      const points2 = arriving.snapPoints ?? ["content"];
      const kept = (entry) => points2.some((other) => sameValue(other, entry));
      if (kept(point)) {
        return;
      }
      const fallback = defaultSnap(arriving);
      return {
        snapPoint: kept(fallback) || !points2.length ? fallback : points2[0]
      };
    }
  );
  deriveState(context, ["modal"], ({ interactive, modalSetting }) => ({
    modal: interactive ? false : modalSetting
  }));
  let wasOpen = store.get().open;
  let wasMounted = store.get().mounted;
  let lastSnap = store.get().snapPoint;
  let chosenWhileClosed = false;
  store.subscribe(() => {
    const state = store.get();
    if (state.open !== wasOpen) {
      wasOpen = state.open;
      if (state.open) {
        chosenWhileClosed = false;
        store.set(opened(state));
      }
    }
    if (state.snapPoint !== lastSnap) {
      lastSnap = state.snapPoint;
      if (!state.open) {
        chosenWhileClosed = state.snapPoint !== null;
      } else if (state.snapPoint !== null) {
        sheet?.snapTo(state.snapPoint, "imperative");
      }
    }
    const unmounted = wasMounted && !state.mounted;
    wasMounted = state.mounted;
    if (unmounted && !state.open && !chosenWhileClosed && forgetsSnap(state)) {
      store.set({ snapPoint: null });
    }
  });
  const events = {
    /** The resting snap point changes, at release or when a move starts. */
    snap(point, reason, event) {
      if (sameValue(point, store.get().snapPoint)) {
        return;
      }
      lastSnap = point;
      if (change("snapPoint", point, { reason, event }) || !store.get().open) {
        return;
      }
      lastSnap = store.get().snapPoint;
      if (lastSnap !== null) {
        sheet?.snapTo(lastSnap, "imperative");
      }
    },
    /** It came to rest. Modality follows the snap point it rests on. */
    rest(point) {
      if (point === null) {
        return;
      }
      store.set({
        interactive: isAtOrBelow(resolved, point, options().modalAbove),
        snapIndex: findSnapIndex(resolved, point),
        snapCount: resolved.length
      });
    },
    /** A swipe dismissed it; it's already settling closed. */
    dismiss(event) {
      hide({ reason: "swipe", event });
      requestAnimationFrame(() => {
        const snap = store.get().snapPoint;
        if (store.get().open && snap !== null) {
          sheet?.snapTo(snap, "imperative");
        }
      });
    },
    drag: (dragging) => store.set({ dragging }),
    /** The geometry changed: the resolved side and snap points. */
    layout(side, snapPoints) {
      resolved = snapPoints;
      store.set({
        side,
        snapCount: snapPoints.length,
        snapIndex: findSnapIndex(snapPoints, store.get().snapPoint)
      });
    }
  };
  let attached;
  function attach(el, host, backdrop) {
    attached = [el, host, backdrop];
    sheet?.destroy();
    sheet = void 0;
    if (!sheetCode) {
      return;
    }
    const { attachSheet, isDragSurface } = sheetCode;
    sheet = attachSheet(el, {
      host,
      side: () => options().side ?? "bottom",
      snapPoints: () => options().snapPoints ?? ["content"],
      snapPoint: () => store.get().snapPoint,
      // A swipe is refused like any dismissal.
      dismissible: dismissal.sheet.dismissible,
      modalAbove: () => options().modalAbove,
      driver: () => options().driver ?? "auto",
      expandOnScroll: () => options().expandOnScroll !== false,
      physics: () => options().physics,
      backdrop,
      outlets: () => outlets,
      parent: () => stackedOn?.(),
      themeColor: () => !!options().themeColor,
      preventEdgeSwipe: () => !!options().preventEdgeSwipe,
      // The handle is a button that drags.
      canMouseDrag: (target) => !!target.closest('[data-slot="drawer-handle"]') || isDragSurface(target),
      onSnap: events.snap,
      onRest: events.rest,
      onDismiss: events.dismiss,
      onDismissAttempt: dismissal.sheet.onDismissAttempt,
      onDragChange: events.drag,
      onLayout: ({ side, snapPoints }) => events.layout(side, snapPoints)
    });
    for (const handle of el.querySelectorAll(
      '[data-slot="drawer-handle"]'
    )) {
      handle.style.touchAction = handleTouchAction(handle);
    }
    if (dev && options().snapPoints?.length === 0) {
      warn("`snapPoints` is empty, so it rests at its own size.", {
        component: "drawer",
        id: context.id
      });
    }
  }
  function detach() {
    sheet?.destroy();
    sheet = void 0;
    attached = void 0;
  }
  let shape = shapeOf(options());
  let points = String(options().snapPoints);
  context.onOptions((next) => {
    const nextShape = shapeOf(next);
    const nextPoints = String(next.snapPoints);
    const reshaped = nextShape !== shape;
    const moved = nextPoints !== points;
    shape = nextShape;
    points = nextPoints;
    if (!reshaped && !moved) {
      return;
    }
    queueMicrotask(() => {
      if (!sheet || !attached) {
        return;
      }
      if (reshaped) {
        attach(...attached);
        if (store.get().open) {
          sheet?.open(false);
        }
      } else {
        sheet.refresh();
      }
    });
  });
  function stepHandle(action, reason, event) {
    const index = stepSnapIndex(
      findSnapIndex(resolved, store.get().snapPoint),
      resolved.length,
      action
    );
    if (index >= 0) {
      snapTo(resolved[index].value, reason, event);
    }
  }
  const api = {
    ...dialog,
    getSnapPoint: () => store.get().snapPoint,
    setSnapPoint: (point, {
      reason = "imperative",
      event
    } = {}) => snapTo(point, reason, event),
    internal: {
      ...dialog.internal,
      attach,
      detach,
      stepHandle,
      registerOutlet(el, key) {
        const outlet = {
          el,
          get keyframes() {
            return context.props("outlet", key)?.keyframes;
          }
        };
        outlets = [...outlets, outlet];
        return () => {
          outlets = outlets.filter((entry) => entry !== outlet);
        };
      }
    }
  };
  return api;
}
var drawerApi = drawerApiBody;
export {
  defaultSnap,
  drawerApi,
  handleTouchAction,
  interactiveByOrder,
  loadSheet,
  sheetLoaded
};

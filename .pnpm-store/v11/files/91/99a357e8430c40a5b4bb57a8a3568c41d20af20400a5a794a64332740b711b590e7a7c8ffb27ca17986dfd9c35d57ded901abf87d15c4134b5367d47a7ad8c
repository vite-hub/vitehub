// src/foundation/popups/sheet.ts
import { contentScroll } from "../motion/content-scroll.js";
import { sheetPhysics } from "../motion/physics.js";
import {
  findSnapIndex,
  isAtOrBelow,
  resolveSnapPoints
} from "../motion/snap-points.js";
import { on } from "../kernel/events.js";
import { trackKeyboard } from "../platform/keyboard.js";
import { isIOS } from "../platform/env.js";
import {
  isVertical,
  resolveSide,
  scrollAreaAt,
  sizeAlong
} from "./sheet-axis.js";
import {
  closedExtentFor,
  setStyles,
  toolbarBleed
} from "./sheet-driver.js";
import {
  createSheetEffects
} from "./sheet-effects.js";
import { createPointerDriver } from "./sheet-pointer.js";
import { createScrollSnapDriver } from "./sheet-scroll-snap.js";
import { parentSheet, sheetLayers } from "./sheet-layers.js";
import { dimThemeColor } from "./theme-color.js";
import { prepareVariables } from "./sheet-effects.js";
var controls = 'a[href], button, label, summary, [tabindex]:not([tabindex="-1"]), [role="button"], [role="checkbox"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="radio"], [role="slider"], [role="switch"], [role="tab"], [role="treeitem"]';
var isDragSurface = (target) => !target.closest(controls);
var none = () => {
};
function withDefaults(options) {
  return {
    side: () => "bottom",
    // check-code: allow return-type the literal would widen to `string[]`.
    snapPoints: () => ["content"],
    snapPoint: () => null,
    dismissible: () => true,
    modalAbove: () => void 0,
    // check-code: allow return-type the literal would widen to string.
    driver: () => "auto",
    expandOnScroll: () => true,
    physics: () => void 0,
    backdrop: () => void 0,
    hostBackdrop: false,
    outlets: () => [],
    parent: () => void 0,
    themeColor: () => false,
    preventEdgeSwipe: () => false,
    canMouseDrag: isDragSurface,
    onSnap: none,
    onRest: none,
    onDismissAttempt: none,
    onDragChange: none,
    onLayout: none,
    ...withoutUndefined(options)
  };
}
function withoutUndefined(object) {
  return Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== void 0)
  );
}
var sheets = /* @__PURE__ */ new WeakSet();
function sheetAt(target) {
  for (let node = target instanceof Element ? target : null; node; ) {
    if (sheets.has(node)) {
      return node;
    }
    const root = node.getRootNode();
    node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return null;
}
function inNestedLayer(field, sheet) {
  const layer = field.closest("[popover]");
  return !!layer && layer !== sheet && sheet.contains(layer);
}
var edgeZone = 24;
function usesScrollSnap(view, options) {
  const driver = options.driver();
  if (driver !== "auto") {
    return driver === "scroll-snap";
  }
  return options.modalAbove() === void 0 && options.expandOnScroll() && !!view.matchMedia?.("(hover: none) and (pointer: coarse)").matches;
}
var keyboardMotion = {
  duration: 250,
  easing: "cubic-bezier(0.38, 0.7, 0.125, 1)"
};
function attachSheet(el, input) {
  const options = withDefaults(input);
  const { host } = options;
  const doc = el.ownerDocument;
  const view = doc.defaultView ?? window;
  const reducedMotion = view.matchMedia?.("(prefers-reduced-motion: reduce)");
  let side = resolveSide(options.side(), el);
  let resolved = [];
  let size = 0;
  let physicsSource;
  let physics = sheetPhysics.ios;
  let theme;
  let restoreBackdrop;
  const config = {
    snapPoints: [],
    dimension: 0,
    dismissible: true,
    expandOnScroll: true,
    physics,
    contentScroll
  };
  const scrollSnap = side === "bottom" && usesScrollSnap(view, options);
  sheets.add(el);
  let atEnd = endOf(host, side, el);
  const restoreStyles = [
    styleHost(host, side, atEnd),
    styleSheet(el, scrollSnap)
  ];
  let ancestors = [];
  const effects = createSheetEffects({
    sheet: el,
    backdrop: options.backdrop,
    dimmed: options.hostBackdrop ? host : void 0,
    outlets: options.outlets,
    ancestors: () => ancestors,
    themeColor: (dim) => theme?.write(dim)
  });
  function readConfig() {
    const source = options.physics();
    if (source !== physicsSource) {
      physicsSource = source;
      physics = source ? { ...sheetPhysics.ios, ...source } : sheetPhysics.ios;
    }
    config.physics = physics;
    config.dismissible = options.dismissible();
    config.expandOnScroll = options.expandOnScroll();
    return config;
  }
  let measured = false;
  function measure() {
    measured = true;
    const nextSide = resolveSide(options.side(), el);
    const nextAtEnd = endOf(host, nextSide, el);
    if (nextSide !== side || nextAtEnd !== atEnd) {
      side = nextSide;
      atEnd = nextAtEnd;
      restoreStyles[0]();
      restoreStyles[0] = styleHost(host, side, atEnd);
    }
    const height = host.clientHeight - (scrollSnap ? toolbarBleed : 0);
    const width = host.clientWidth;
    const container = isVertical(side) ? height : width;
    el.style.setProperty("--available-height", `${height}px`);
    el.style.setProperty("--available-width", `${width}px`);
    viewportHeight ??= view.visualViewport?.height;
    size = sizeAlong(el, side);
    const rootFontSize = parseFloat(view.getComputedStyle(doc.documentElement).fontSize) || 16;
    const next = resolveSnapPoints(options.snapPoints(), {
      container,
      content: size,
      rootFontSize
    });
    if (!next.length) {
      next.push({
        id: "content",
        value: "content",
        extent: size,
        ids: ["content"]
      });
    }
    const changed = container !== config.dimension || next.length !== resolved.length || next.some(
      (point, index) => point.id !== resolved[index].id || Math.abs(point.extent - resolved[index].extent) >= 0.5
    );
    resolved = next;
    config.dimension = container;
    config.snapPoints = resolved.map(({ id, extent }) => ({ id, extent }));
    effects.configure({
      snapExtents: config.snapPoints.map((point) => point.extent),
      undimmedIndex: findSnapIndex(resolved, options.modalAbove())
    });
    if (changed) {
      reportLayout();
    }
    return changed;
  }
  let destroyed = false;
  const valueOf = (id) => id === null ? null : resolved.find((point) => point.id === id)?.value ?? null;
  const driverOptions = {
    sheet: el,
    host,
    side: () => side,
    config: readConfig,
    size: () => size,
    closedExtent: () => closedExtentFor(side),
    reducedMotion: () => !!reducedMotion?.matches,
    owns: (target) => sheetAt(target) === el,
    canMouseDrag: options.canMouseDrag,
    onSnap: (id, reason, event) => {
      const value = valueOf(id);
      if (value !== null) {
        options.onSnap(value, reason, event);
      }
    },
    onRest(id) {
      if (destroyed) {
        return;
      }
      const point = resolved.find((entry) => entry.id === id);
      effects.apply(point?.extent ?? closedExtentFor(side), { rest: true });
      options.onRest(valueOf(id));
      if (revealAtRest && id !== null) {
        revealFocused();
      }
      revealAtRest = false;
    },
    onDismiss: options.onDismiss,
    onDismissAttempt: options.onDismissAttempt,
    onDragChange: options.onDragChange,
    isInteractive: (id) => sheet.isInteractiveAt(valueOf(id)),
    onFrame: (extent) => destroyed || effects.apply(extent),
    onMotion: (motion) => destroyed || effects.play(motion),
    onMotionStart: (startTime) => destroyed || effects.sync(startTime)
  };
  let attaching = true;
  function reportLayout() {
    if (!attaching) {
      return options.onLayout({ side, snapPoints: resolved });
    }
    queueMicrotask(
      () => destroyed || options.onLayout({ side, snapPoints: resolved })
    );
  }
  readConfig();
  const driver = scrollSnap ? createScrollSnapDriver(driverOptions) : createPointerDriver(driverOptions);
  el.setAttribute("data-driver", scrollSnap ? "scroll-snap" : "pointer");
  attaching = false;
  const observer = new ResizeObserver(() => {
    relayout(false);
  });
  observer.observe(el);
  observer.observe(host);
  let keyboardFrom = 0;
  let viewportHeight;
  let keyboardSlide = null;
  const offKeyboard = trackKeyboard(host, {
    before: () => keyboardFrom = el.getBoundingClientRect().top,
    after: followKeyboard
  });
  const offs = [
    offKeyboard,
    // A listener that can cancel touches makes the browser wait for script
    // before it scrolls, so it's added only for a sheet that asks for it.
    ...options.preventEdgeSwipe() ? [
      on(doc, "touchstart", preventEdgeSwipe, {
        capture: true,
        passive: false
      })
    ] : [],
    ...isIOS() ? [
      on(doc, "touchend", focusWithoutScrolling, {
        capture: true,
        passive: false
      })
    ] : [],
    on(el, "focusin", revealWhenStill)
  ];
  function followKeyboard() {
    relayout(true);
    revealFocused();
    const height = view.visualViewport?.height;
    if (height === viewportHeight) {
      return;
    }
    viewportHeight = height;
    keyboardSlide?.cancel();
    keyboardSlide = null;
    const shift = keyboardFrom - el.getBoundingClientRect().top;
    if (Math.abs(shift) < 1 || reducedMotion?.matches) {
      return;
    }
    keyboardSlide = host.animate(
      { translate: [`0 ${shift}px`, "0 0"] },
      keyboardMotion
    );
  }
  function preventEdgeSwipe(event) {
    if (!event.cancelable) {
      return;
    }
    const touch = event.touches[0];
    if (!touch || touch.clientX > edgeZone && touch.clientX < view.innerWidth - edgeZone) {
      return;
    }
    const target = event.target;
    if (target && (host.contains(target) || options.backdrop()?.contains(target))) {
      event.preventDefault();
    }
  }
  function focusWithoutScrolling(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
      return;
    }
    if (!el.contains(target) || target === doc.activeElement || driver.isMoving() || !event.cancelable) {
      return;
    }
    event.preventDefault();
    target.focus({ preventScroll: true });
  }
  let revealAtRest = false;
  function revealWhenStill() {
    if (driver.isMoving()) {
      revealAtRest = true;
    } else {
      revealFocused();
    }
  }
  function revealFocused() {
    const field = doc.activeElement;
    if (!(field instanceof HTMLElement) || !el.contains(field) || field === el || inNestedLayer(field, el)) {
      return;
    }
    const area = scrollAreaAt(field, el, "bottom");
    if (!area) {
      return;
    }
    const visual = view.visualViewport;
    const visibleBottom = Math.min(
      area.getBoundingClientRect().bottom,
      visual ? visual.offsetTop + visual.height : view.innerHeight
    );
    const { top, bottom } = field.getBoundingClientRect();
    const margin = 16;
    const areaTop = area.getBoundingClientRect().top;
    const delta = bottom + margin > visibleBottom ? bottom + margin - visibleBottom : top - margin < areaTop ? top - margin - areaTop : 0;
    if (delta) {
      area.scrollBy({
        top: delta,
        behavior: reducedMotion?.matches ? "instant" : "smooth"
      });
    }
  }
  function relayout(immediate) {
    const first = !measured;
    if (measure() && !first) {
      driver.relayout(
        immediate,
        resolved[findSnapIndex(resolved, options.snapPoint())]?.id
      );
    }
  }
  function idOf(point) {
    const index = findSnapIndex(resolved, point);
    return resolved[index >= 0 ? index : 0]?.id;
  }
  const sheet = {
    element: el,
    parent: options.parent,
    open(animate) {
      if (destroyed) {
        return;
      }
      ancestors = [];
      for (let parent = options.parent(); parent; parent = parent.parent()) {
        ancestors.push(parent.element);
      }
      measure();
      readConfig();
      if (options.themeColor()) {
        theme ??= dimThemeColor(doc, physics.dim);
      }
      if (animate) {
        effects.apply(closedExtentFor(side));
      }
      restoreBackdrop?.();
      const backdrop = options.backdrop();
      restoreBackdrop = backdrop && setStyles(backdrop, { "will-change": "opacity" });
      driver.open(idOf(options.snapPoint()), animate);
    },
    close: () => destroyed || driver.close(),
    snapTo(point, reason) {
      const index = findSnapIndex(resolved, point);
      if (index >= 0 && resolved[index].id !== driver.target()) {
        driver.snapTo(resolved[index].id, reason);
      }
    },
    nudge: () => driver.nudge(),
    snapPoints: () => resolved,
    target: () => valueOf(driver.target()),
    isInteractiveAt: (point) => isAtOrBelow(resolved, point, options.modalAbove()),
    refresh() {
      relayout(false);
    },
    destroy() {
      destroyed = true;
      observer.disconnect();
      keyboardSlide?.cancel();
      offs.forEach((off) => off());
      driver.destroy();
      effects.destroy();
      restoreBackdrop?.();
      theme?.restore();
      restoreStyles.forEach((restore) => restore());
      el.style.removeProperty("--available-height");
      el.style.removeProperty("--available-width");
      el.removeAttribute("data-driver");
      sheets.delete(el);
    }
  };
  return sheet;
}
var endOf = (host, side, sheet) => isVertical(side) ? side === "bottom" : side === "right" !== (sheet.ownerDocument.defaultView?.getComputedStyle(host).direction === "rtl");
function styleHost(host, side, atEnd) {
  const vertical = isVertical(side);
  return setStyles(host, {
    position: "fixed",
    inset: "0 0 var(--keyboard-inset, 0px) 0",
    width: "auto",
    height: "auto",
    "max-width": "none",
    "max-height": "none",
    margin: "0",
    padding: "0",
    border: "0",
    background: "transparent",
    color: "inherit",
    overflow: "visible",
    display: "flex",
    "flex-direction": vertical ? "column" : "row",
    "justify-content": atEnd ? "flex-end" : "flex-start",
    "pointer-events": "none"
  });
}
function styleSheet(sheet, scrollSnap) {
  return setStyles(sheet, {
    "pointer-events": "auto",
    // A scroll-snap sheet moves by scroll chaining, so a pull-down at the top of
    // its content must reach the viewport, which contains overscroll instead.
    "overscroll-behavior": scrollSnap ? "auto" : "contain",
    "will-change": "translate"
  });
}
export {
  attachSheet,
  isDragSurface,
  parentSheet,
  prepareVariables as prepareSheet,
  sheetLayers
};

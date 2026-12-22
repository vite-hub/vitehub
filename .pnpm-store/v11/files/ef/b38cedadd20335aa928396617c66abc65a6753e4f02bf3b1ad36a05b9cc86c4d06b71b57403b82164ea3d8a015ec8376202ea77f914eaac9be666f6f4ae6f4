// src/foundation/platform/keyboard.ts
import { isField } from "./field.js";
function keyboardHeight(view) {
  let before = { width: 0, height: 0 };
  const touch = view.matchMedia?.("(any-pointer: coarse)");
  const fine = view.matchMedia?.("(pointer: fine)");
  let outer = view.outerHeight;
  return (size, event) => {
    const now = {
      width: size.width * size.scale,
      height: size.height * size.scale
    };
    if (view.outerHeight !== outer) {
      outer = view.outerHeight;
      if (fine?.matches && Math.abs(now.width - before.width) <= 1) {
        before = now;
      }
    }
    const moving = event?.type === "focusout" && isField(event.relatedTarget);
    if (touch && !touch.matches) {
      return 0;
    }
    if (!isField(view.document.activeElement) && !moving) {
      if (!event?.type.startsWith("focus")) {
        before = now;
      }
      return 0;
    }
    if (Math.abs(now.width - before.width) > 1) {
      before = { width: now.width, height: size.layoutHeight * size.scale };
    }
    return Math.max(0, Math.round((before.height - now.height) / size.scale));
  };
}
var pageZoom = /* @__PURE__ */ new WeakMap();
function isKeyboardOpen(view, size, keyboard) {
  return keyboard > 0 || keyboardInset(view, size, 0) > 0;
}
function keyboardInset(view, size, keyboard) {
  const covered = Math.max(0, size.layoutHeight - size.offsetTop - size.height);
  if (Math.abs(size.height - size.layoutHeight) <= 1) {
    pageZoom.set(view, size.scale);
  }
  if (keyboard > 0) {
    return Math.round(Math.min(keyboard, covered));
  }
  return size.scale > (pageZoom.get(view) ?? 1) + 0.01 ? 0 : Math.round(covered);
}
function trackKeyboard(el, onChange) {
  const view = el.ownerDocument.defaultView;
  const viewport = view?.visualViewport;
  if (!view || !viewport) {
    return () => {
    };
  }
  let current = null;
  const write = (name, px) => {
    const value = `${px}px`;
    if (el.style.getPropertyValue(name) !== value) {
      el.style.setProperty(name, value);
    }
  };
  const apply = (size, height) => {
    const inset = keyboardInset(view, size, 0);
    const changed = current !== null && inset !== current;
    current = inset;
    if (changed) {
      onChange?.before();
    }
    write("--keyboard-inset", inset);
    write("--visual-viewport-width", Math.round(size.width));
    write("--visual-viewport-height", Math.round(size.height));
    write("--visual-viewport-top", Math.round(size.offsetTop));
    el.toggleAttribute("data-keyboard", isKeyboardOpen(view, size, height));
    if (changed) {
      onChange?.after();
    }
  };
  const measured = early.get(view);
  const stop = followKeyboard(
    view,
    apply,
    measured && measured.layoutHeight - measured.offsetTop - measured.height <= 1 ? measured : measureViewport(view, viewport)
  );
  return () => {
    stop();
    for (const name of [
      "--keyboard-inset",
      "--visual-viewport-width",
      "--visual-viewport-height",
      "--visual-viewport-top"
    ]) {
      el.style.removeProperty(name);
    }
    el.removeAttribute("data-keyboard");
  };
}
function measureViewport(view, viewport) {
  return {
    width: viewport.width,
    layoutHeight: view.innerHeight,
    height: viewport.height,
    offsetTop: viewport.offsetTop,
    scale: viewport.scale
  };
}
function sizeOf(view) {
  const visual = view.visualViewport;
  if (visual) {
    return measureViewport(view, visual);
  }
  return {
    width: view.innerWidth,
    layoutHeight: view.innerHeight,
    height: view.innerHeight,
    offsetTop: 0,
    scale: 1
  };
}
var keyboardByView = /* @__PURE__ */ new WeakMap();
function shareKeyboard(view, size) {
  const followers = /* @__PURE__ */ new Set();
  const keyboard = keyboardHeight(view);
  const shared = { followers, height: 0, stop: () => {
  } };
  const notify = (size2, event) => {
    const height = keyboard(size2, event);
    shared.height = height;
    for (const follow of followers) {
      follow(size2, height, event);
    }
  };
  const measure = (event) => notify(sizeOf(view), event);
  const visual = view.visualViewport;
  const stopViewport = visual ? followViewport(view, visual, notify) : () => {
  };
  view.addEventListener("resize", measure);
  view.document.addEventListener("focusin", measure);
  view.document.addEventListener("focusout", measure);
  shared.stop = () => {
    stopViewport();
    view.removeEventListener("resize", measure);
    view.document.removeEventListener("focusin", measure);
    view.document.removeEventListener("focusout", measure);
    keyboardByView.delete(view);
  };
  shared.height = keyboard(size);
  keyboardByView.set(view, shared);
  return shared;
}
function followKeyboard(view, follower, size = sizeOf(view)) {
  const shared = keyboardByView.get(view) ?? shareKeyboard(view, size);
  const { followers, stop } = shared;
  followers.add(follower);
  follower(size, shared.height);
  return () => {
    if (followers.delete(follower) && !followers.size) {
      stop();
    }
  };
}
var followersByViewport = /* @__PURE__ */ new WeakMap();
function shareViewport(view, viewport) {
  const followers = /* @__PURE__ */ new Set();
  const measure = (event) => {
    const size = measureViewport(view, viewport);
    for (const follow of followers) {
      follow(size, event);
    }
  };
  viewport.addEventListener("resize", measure);
  viewport.addEventListener("scroll", measure);
  const stop = () => {
    viewport.removeEventListener("resize", measure);
    viewport.removeEventListener("scroll", measure);
    followersByViewport.delete(viewport);
  };
  const shared = { followers, stop };
  followersByViewport.set(viewport, shared);
  return shared;
}
function followViewport(view, viewport, follower) {
  const { followers, stop } = followersByViewport.get(viewport) ?? shareViewport(view, viewport);
  followers.add(follower);
  return () => {
    if (followers.delete(follower) && !followers.size) {
      stop();
    }
  };
}
var early = /* @__PURE__ */ new WeakMap();
function measureViewportEarly(view) {
  const viewport = view?.visualViewport;
  if (!view || !viewport || early.has(view)) {
    return;
  }
  early.set(view, measureViewport(view, viewport));
  setTimeout(() => early.delete(view));
}
export {
  followKeyboard,
  isKeyboardOpen,
  keyboardInset,
  measureViewportEarly,
  trackKeyboard
};

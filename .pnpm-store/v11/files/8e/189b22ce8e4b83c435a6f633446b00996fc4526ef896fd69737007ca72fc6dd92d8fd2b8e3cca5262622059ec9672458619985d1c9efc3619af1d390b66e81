// src/foundation/platform/platform.ts
import { isBrowser } from "./env.js";
function supportsTopLayer() {
  return isBrowser && typeof HTMLElement.prototype.showPopover === "function";
}
var portalWatchers = /* @__PURE__ */ new Set();
function watchPortals(watch) {
  const ref = new WeakRef(watch);
  portalWatchers.add(ref);
  return () => {
    portalWatchers.delete(ref);
  };
}
function portalTarget(container) {
  if (container) {
    for (const ref of portalWatchers) {
      const watch = ref.deref();
      if (watch) {
        watch(container);
      } else {
        portalWatchers.delete(ref);
      }
    }
    return container;
  }
  if (isBrowser && !supportsTopLayer()) {
    return document.body;
  }
  return null;
}
var places = /* @__PURE__ */ new WeakMap();
function renderedAt(node, place) {
  places.set(node, place);
}
function placeOf(node) {
  const place = places.get(node)?.();
  return place?.isConnected ? place : void 0;
}
function rendersInside(outer, node) {
  let at = node;
  while (at && !outer.contains(at)) {
    const place = places.get(at)?.();
    at = place?.isConnected ? place : at.parentNode ?? at.host;
  }
  return !!at;
}
function activeElement(doc = document) {
  let active = doc.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}
function composedHops(node) {
  const hops = [node];
  let at = node;
  while (at) {
    const next = at.assignedSlot ?? at.parentNode ?? at.host;
    if (next && next !== at.parentNode) {
      hops.push(next);
    }
    at = next;
  }
  return hops;
}
function composedContains(container, node) {
  return composedHops(node).some((hop) => container.contains(hop));
}
function composedClosest(node, selector) {
  for (const hop of composedHops(node)) {
    const found = hop.closest?.(selector);
    if (found) {
      return found;
    }
  }
  return null;
}
function prefersReducedMotion() {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}
var platformOverride;
function setPlatform(platform) {
  platformOverride = platform;
}
var apple;
function isApple() {
  if (platformOverride) {
    return platformOverride === "apple";
  }
  return apple ??= isBrowser && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}
function initialApple() {
  return platformOverride === "apple";
}
var keyNames = {
  alt: "Alt",
  option: "Alt",
  opt: "Alt",
  shift: "Shift",
  ctrl: "Control",
  control: "Control",
  cmd: "Meta",
  command: "Meta",
  meta: "Meta",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  enter: "Enter",
  return: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  space: "Space",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown"
};
function ariaKeys(shortcut, apple2) {
  return shortcut.split("+").map((key) => {
    const lower = key.toLowerCase();
    if (lower === "mod") {
      return apple2 ? "Meta" : "Control";
    }
    if (keyNames[lower]) {
      return keyNames[lower];
    }
    return key.length > 1 ? key[0].toUpperCase() + key.slice(1) : key.toUpperCase();
  }).join("+");
}
function ariaKeyshortcuts(shortcut, apple2 = isApple()) {
  return eachShortcut(shortcut).map((one) => ariaKeys(one, apple2)).join(" ");
}
var appleGlyphs = {
  Meta: "\u2318",
  Control: "\u2303",
  Alt: "\u2325",
  Shift: "\u21E7",
  Backspace: "\u232B",
  Delete: "\u2326",
  Enter: "\u21A9",
  Escape: "\u238B",
  Tab: "\u21E5",
  Space: "\u2423",
  ArrowUp: "\u2191",
  ArrowDown: "\u2193",
  ArrowLeft: "\u2190",
  ArrowRight: "\u2192",
  PageUp: "\u21DE",
  PageDown: "\u21DF",
  Home: "\u2196",
  End: "\u2198"
};
var appleModifiers = ["Control", "Alt", "Shift", "Meta"];
var appleRank = (key) => {
  const rank = appleModifiers.indexOf(key);
  return rank === -1 ? appleModifiers.length : rank;
};
var names = {
  Control: "Ctrl",
  Delete: "Del",
  Escape: "Esc",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right"
};
function formatShortcut(shortcut, apple2 = isApple()) {
  const aria = ariaKeys(eachShortcut(shortcut)[0] ?? "", apple2);
  if (!aria) {
    return "";
  }
  const keys = aria.split("+");
  const text = apple2 ? keys.sort((a, b) => appleRank(a) - appleRank(b)).map((key) => appleGlyphs[key] ?? key).join("") : keys.map((key) => names[key] ?? key).join("+");
  return `\u2066${text}\u2069`;
}
function matchesKey(event, key) {
  const typed = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key === "Space") {
    return typed === " ";
  }
  if (!/^[A-Z0-9]$/.test(key)) {
    return typed.toLowerCase() === key.toLowerCase();
  }
  if (typed === key.toLowerCase()) {
    return true;
  }
  if (/^[a-z0-9]$/.test(typed)) {
    return false;
  }
  return event.code === (/\d/.test(key) ? `Digit${key}` : `Key${key}`);
}
var punctuation = {
  ",": ["Comma", "<"],
  ".": ["Period", ">"],
  "/": ["Slash", "?"],
  ";": ["Semicolon", ":"],
  "'": ["Quote", '"'],
  "[": ["BracketLeft", "{"],
  "]": ["BracketRight", "}"],
  "-": ["Minus", "_"],
  "=": ["Equal", "+"],
  "`": ["Backquote", "~"],
  "\\": ["Backslash", "|"]
};
function matchesPunctuation(event, key) {
  const physical = punctuation[key];
  if (!physical || event.code !== physical[0]) {
    return false;
  }
  return event.key === physical[1] || !/^[!-~]$/.test(event.key);
}
var parsed = [/* @__PURE__ */ new Map(), /* @__PURE__ */ new Map()];
var alternatives = /* @__PURE__ */ new Map();
function eachShortcut(shortcut) {
  return shortcut.split(/\s+/).filter(Boolean);
}
function matchesKeys(event, shortcut, apple2) {
  const cache = parsed[+apple2];
  let keys = cache.get(shortcut);
  if (!keys) {
    cache.set(shortcut, keys = ariaKeys(shortcut, apple2).split("+"));
  }
  const key = keys.at(-1);
  const shift = keys.includes("Shift");
  const alt = keys.includes("Alt");
  const symbol = !shift && key.length === 1 && !/\d/.test(key) && key.toLowerCase() === key.toUpperCase();
  const typed = matchesKey(event, key);
  return (typed || (shift || alt) && matchesPunctuation(event, key)) && event.metaKey === keys.includes("Meta") && event.ctrlKey === keys.includes("Control") && event.altKey === alt && (typed && symbol || event.shiftKey === shift);
}
function matchedShortcut(event, shortcut, apple2 = isApple()) {
  if (typeof event.key !== "string") {
    return void 0;
  }
  let all = alternatives.get(shortcut);
  if (!all) {
    alternatives.set(shortcut, all = eachShortcut(shortcut));
  }
  return all.find((one) => matchesKeys(event, one, apple2));
}
function matchesShortcut(event, shortcut, apple2 = isApple()) {
  return matchedShortcut(event, shortcut, apple2) !== void 0;
}
function hasCommandModifier(keys) {
  return /(^|\+)(Meta|Control|Alt)(\+|$)/.test(ariaKeys(keys, true));
}
export {
  activeElement,
  ariaKeyshortcuts,
  composedClosest,
  composedContains,
  composedHops,
  formatShortcut,
  hasCommandModifier,
  initialApple,
  isApple,
  matchedShortcut,
  matchesShortcut,
  placeOf,
  portalTarget,
  prefersReducedMotion,
  renderedAt,
  rendersInside,
  setPlatform,
  supportsTopLayer,
  watchPortals
};

// src/foundation/kernel/given.ts
import { applyAttrs, releaseAttrs, styleDeclarations } from "./live.js";
var givenClasses = /* @__PURE__ */ new WeakMap();
var givenStyles = /* @__PURE__ */ new WeakMap();
var classNames = (value) => [value].flat(Infinity).flatMap(
  (name) => typeof name === "string" ? [name] : name && typeof name === "object" ? Object.keys(name).filter(
    (key) => name[key]
  ) : []
).flatMap((name) => name.split(/\s+/).filter(Boolean));
var unitless = /^(?:--|(?:animation-iteration-count|aspect-ratio|column-count|columns|fill-opacity|flex|flex-grow|flex-shrink|font-weight|grid-(?:area|column|row)(?:-end|-start)?|line-clamp|line-height|opacity|order|orphans|scale|stroke-opacity|stroke-width|tab-size|widows|z-index|zoom)$)/;
var declarations = (style) => Object.entries(style).filter(([, value]) => value != null && value !== false).map(([key, value]) => {
  const property = key.startsWith("--") ? key : key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
  const px = typeof value === "number" && value && !unitless.test(property);
  return `${property}:${value}${px ? "px" : ""}`;
}).join(";");
function applyGiven(el, attributes, channel) {
  const plain = {};
  let wrote = false;
  for (const name in attributes) {
    const value = attributes[name];
    if (name === "class" || name === "style") {
      continue;
    }
    if (typeof value === "string" || typeof value === "number") {
      plain[name] = String(value);
    } else if (value === true) {
      plain[name] = "";
    } else {
      continue;
    }
    wrote = true;
  }
  const next = classNames(attributes.class);
  const style = attributes.style;
  const styles = styleDeclarations(
    style && typeof style === "object" ? declarations(style) : typeof style === "string" ? style : ""
  );
  let channels = givenClasses.get(el);
  const ours = channels?.get(channel);
  if (!ours && !wrote && !next.length && !styles.length) {
    return;
  }
  giveStyles(el, styles, channel);
  if (ours) {
    releaseAttrs(el, channel, Object.keys(plain));
  }
  applyAttrs(el, plain, channel);
  const kept = /* @__PURE__ */ new Set();
  for (const name of next) {
    if (ours?.has(name) || !el.classList.contains(name)) {
      el.classList.add(name);
      kept.add(name);
    }
  }
  for (const name of ours ?? []) {
    if (!kept.has(name)) {
      el.classList.remove(name);
    }
  }
  if (!channels) {
    givenClasses.set(el, channels = /* @__PURE__ */ new Map());
  }
  channels.set(channel, kept);
}
function giveStyles(el, styles, channel) {
  const before = givenStyles.get(el)?.get(channel);
  if (!before && !styles.length) {
    return;
  }
  const now = /* @__PURE__ */ new Map();
  for (const [property, value] of styles) {
    const current = el.style.getPropertyValue(property);
    const last = before?.get(property);
    const ours = !!last && current === last[1];
    if (ours && last[0] === value) {
      now.set(property, last);
      continue;
    }
    el.style.setProperty(property, value);
    now.set(property, [
      value,
      el.style.getPropertyValue(property),
      ours ? last[2] : current
    ]);
  }
  for (const [property, [, applied, original]] of before ?? []) {
    if (!now.has(property) && el.style.getPropertyValue(property) === applied) {
      if (original) {
        el.style.setProperty(property, original);
      } else {
        el.style.removeProperty(property);
      }
    }
  }
  let channels = givenStyles.get(el);
  if (!channels) {
    givenStyles.set(el, channels = /* @__PURE__ */ new Map());
  }
  channels.set(channel, now);
}
export {
  applyGiven
};

import { isMotionOff } from "../opt-out.ts";
import { prefersReducedMotion } from "../reduced-motion.ts";
import type { MotionEffect, MotionStateAttribute } from "../registry.ts";
import { writeMotionStyle } from "../registry.ts";
import { createSpring, springs } from "../spring.ts";
import type { Spring } from "../spring.ts";

const groups: Record<string, string> = {
  tab: "[role=tablist]",
  radio: "[role=radiogroup]",
  option: "[role=listbox]",
  menuitemradio: "[role=group], [role=menu]",
};
const optIn = "[data-motion-select]";
const anyGroup = `[role=tablist], [role=radiogroup], [role=listbox], [role=group], [role=menu], ${optIn}`;
const byRole = Object.keys(groups).map(role => `[role=${role}]`).join(", ");
const itemSelector = `${byRole}, ${optIn} *`;
const selectionState = ["aria-selected", "aria-checked", "data-state", "data-checked"] as const;
const indicatorItem = `${byRole}, [aria-selected], [aria-checked], [data-checked], ${["active", "inactive", "checked", "unchecked", "on", "off"].map(value => `[data-state=${value}]`).join(", ")}`;
const ownIndicator = "[data-motion-indicator], [data-slot=indicator]";
const groupIndicator = `${ownIndicator}, [data-slot$="-indicator"]`;

interface Box { x: number; y: number; width: number; height: number }

interface Frame { left: number; top: number; k: number }

interface Flight {
  element: HTMLElement;
  group: HTMLElement;
  ready: boolean;
  queued: boolean;
  rest: Box;
  translate: [number, number];
  origin: [number, number];
  x: Spring;
  y: Spring;
  width: Spring;
  height: Spring;
  copyOf?: HTMLElement;
}

const flights = new WeakMap<HTMLElement, Flight>();
const pending = new Map<HTMLElement, { from?: HTMLElement; to?: HTMLElement }>();
const observedItems = new WeakSet<HTMLElement>();
let frameId = 0;

function isSelected(attribute: MotionStateAttribute, value: string | null): boolean {
  if (attribute === "aria-selected" || attribute === "aria-checked") return value === "true";
  if (attribute === "data-state") return value === "active" || value === "checked" || value === "on";
  if (attribute === "data-checked") return value !== null && value !== "false";
  return false;
}

function groupOf(item: HTMLElement): HTMLElement | null {
  const group = item.parentElement?.closest<HTMLElement>(anyGroup);
  if (!group || group.matches('[role=listbox][aria-multiselectable=true]')) return null;
  const role = item.getAttribute("role");
  const selector = role ? groups[role] : undefined;
  return group.matches(optIn) || (selector && group.matches(selector)) ? group : null;
}

function selected(item: HTMLElement): boolean {
  return selectionState.some(attribute => isSelected(attribute, item.getAttribute(attribute)));
}

function indicatorOwner(group: HTMLElement, indicator: HTMLElement): HTMLElement | undefined {
  for (let node: HTMLElement | null = indicator; node && node !== group; node = node.parentElement) {
    if (observedItems.has(node) || node.matches(indicatorItem)) return node;
  }
  return undefined;
}

function frameOf(group: HTMLElement): Frame {
  const rect = group.getBoundingClientRect();
  return { left: rect.left, top: rect.top, k: group.offsetWidth ? rect.width / group.offsetWidth : 1 };
}

function boxOf(element: HTMLElement, frame: Frame): Box {
  const rect = element.getBoundingClientRect();
  const width = element.offsetWidth || rect.width / frame.k;
  const height = element.offsetHeight || rect.height / frame.k;
  const x = (rect.left + rect.width / 2 - frame.left) / frame.k - width / 2;
  const y = (rect.top + rect.height / 2 - frame.top) / frame.k - height / 2;
  return { x, y, width, height };
}

function indicatorOf(group: HTMLElement, item: HTMLElement): HTMLElement | undefined {
  for (const candidate of item.querySelectorAll<HTMLElement>(ownIndicator)) {
    if (candidate.closest(anyGroup) === group && indicatorOwner(group, candidate) === item) return candidate;
  }
  for (const candidate of group.querySelectorAll<HTMLElement>(groupIndicator)) {
    if (candidate.closest(anyGroup) === group && !indicatorOwner(group, candidate)) return candidate;
  }
  return undefined;
}

function pixels(value: string, size: number): number {
  return value.endsWith("%") ? Number.parseFloat(value) / 100 * size : Number.parseFloat(value) || 0;
}

function measureRest(flight: Flight): void {
  writeMotionStyle(flight.element, { translate: null, scale: null });
  const style = getComputedStyle(flight.element);
  flight.rest = boxOf(flight.element, frameOf(flight.group));
  const [tx = "0", ty = "0"] = style.translate === "none" ? [] : style.translate.split(" ");
  const [ox = "50%", oy = "50%"] = style.transformOrigin.split(" ");
  flight.translate = [pixels(tx, flight.rest.width), pixels(ty, flight.rest.height)];
  flight.origin = [pixels(ox, flight.rest.width), pixels(oy, flight.rest.height)];
}

function mapBox(rest: Box, to: Box, from: Box): Box {
  const sx = to.width ? from.width / to.width : 1;
  const sy = to.height ? from.height / to.height : 1;
  return { x: from.x + (rest.x - to.x) * sx, y: from.y + (rest.y - to.y) * sy, width: rest.width * sx, height: rest.height * sy };
}

function moving(flight: Flight | undefined): boolean {
  return !!flight && (flight.x.active || flight.y.active || flight.width.active || flight.height.active);
}

function queue(flight: Flight): void {
  if (flight.queued) return;
  flight.queued = true;
  queueMicrotask(() => {
    flight.queued = false;
    render(flight);
  });
}

function render(flight: Flight): void {
  if (!flight.ready) return;
  const { element, rest, translate, origin, x, y, width, height } = flight;
  if (!moving(flight)) {
    writeMotionStyle(element, { translate: null, scale: null });
    land(flight);
    return;
  }
  const scaleX = rest.width ? width.value / rest.width : 1;
  const scaleY = rest.height ? height.value / rest.height : 1;
  const tx = x.value - (rest.x - translate[0]) - origin[0] * (1 - scaleX);
  const ty = y.value - (rest.y - translate[1]) - origin[1] * (1 - scaleY);
  writeMotionStyle(element, { translate: `${tx}px ${ty}px`, scale: `${scaleX} ${scaleY}` });
}

function fly(group: HTMLElement, element: HTMLElement, from: HTMLElement | undefined, to: HTMLElement, copyOf?: HTMLElement): void {
  const previous = flights.get(group);
  const wasMoving = moving(previous);
  if (previous && previous.element !== element) {
    writeMotionStyle(previous.element, { translate: null, scale: null });
    land(previous);
  }
  const flight: Flight = previous ?? {
    element,
    group,
    ready: false,
    rest: { x: 0, y: 0, width: 0, height: 0 },
    translate: [0, 0],
    origin: [0, 0],
    queued: false,
    x: createSpring(0, () => queue(flight), springs.glide),
    y: createSpring(0, () => queue(flight), springs.glide),
    width: createSpring(0, () => queue(flight), springs.glide),
    height: createSpring(0, () => queue(flight), springs.glide),
  };
  flights.set(group, flight);
  flight.ready = false;
  flight.element = element;
  flight.copyOf = copyOf;
  measureRest(flight);
  const { rest } = flight;
  if (!rest.width || !rest.height || (!wasMoving && !from)) {
    flight.ready = true;
    return land(flight);
  }
  if (!wasMoving && from) {
    const frame = frameOf(group);
    const start = mapBox(rest, boxOf(to, frame), boxOf(from, frame));
    flight.x.set(start.x);
    flight.y.set(start.y);
    flight.width.set(start.width);
    flight.height.set(start.height);
  }
  for (const [spring, target] of [[flight.x, rest.x], [flight.y, rest.y], [flight.width, rest.width], [flight.height, rest.height]] as const) {
    spring.stop();
    spring.to(target);
  }
  flight.ready = true;
  render(flight);
}

const sides = ["top", "right", "bottom", "left"] as const;
const borderParts = ["width", "style", "color"] as const;
const lookProperties = ["background-color", "box-shadow", ...sides.flatMap(side => borderParts.map(part => `border-${side}-${part}`))];

function finishLook(element: HTMLElement): void {
  void getComputedStyle(element).backgroundColor;
  for (const animation of element.getAnimations()) {
    if (animation instanceof CSSTransition && lookProperties.includes(animation.transitionProperty)) animation.finish();
  }
}

const hiddenLook = [
  "[data-motion-select-moving] { isolation: isolate; }",
  "[data-motion-select-hidden~=\"background\"] { background-color: transparent !important; }",
  "[data-motion-select-hidden~=\"shadow\"] { box-shadow: none !important; }",
  ...sides.map(side => `[data-motion-select-hidden~="border-${side}"] { border-${side}-color: transparent !important; }`),
].join("\n");
let sheet: CSSStyleSheet | undefined;

function adoptSheet(node: Node): void {
  const root = node.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return;
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(hiddenLook);
  }
  if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

const clear = /^transparent$|^rgba\((?:[^,]+,){3}\s*0(?:\.0+)?\)$|\/\s*0(?:\.0+)?%?\s*\)$/;

function copyLook(group: HTMLElement, from: HTMLElement, to: HTMLElement): { element: HTMLElement; hidden: string[] } | undefined {
  finishLook(from);
  finishLook(to);
  const was = getComputedStyle(from);
  const now = getComputedStyle(to);
  const hidden: string[] = [];
  const style: Record<string, string> = {
    "position": "absolute",
    "z-index": "-1",
    "box-sizing": "border-box",
    "margin": "0",
    "pointer-events": "none",
    "border-radius": now.borderRadius,
    "background-color": "transparent",
    "box-shadow": "none",
  };
  if (now.backgroundColor !== was.backgroundColor && !clear.test(now.backgroundColor)) {
    style["background-color"] = now.backgroundColor;
    hidden.push("background");
  }
  if (now.boxShadow !== was.boxShadow && now.boxShadow !== "none") {
    style["box-shadow"] = now.boxShadow;
    hidden.push("shadow");
  }
  for (const side of sides) {
    const border = `border-${side}`;
    const width = now.getPropertyValue(`${border}-width`);
    const color = now.getPropertyValue(`${border}-color`);
    style[`${border}-width`] = width;
    style[`${border}-style`] = now.getPropertyValue(`${border}-style`);
    style[`${border}-color`] = "transparent";
    if (Number.parseFloat(width) > 0 && !clear.test(color) && borderParts.some((part) => {
      const property = `${border}-${part}`;
      return now.getPropertyValue(property) !== was.getPropertyValue(property);
    })) {
      style[`${border}-color`] = color;
      hidden.push(border);
    }
  }
  if (!hidden.length) return undefined;
  const element = document.createElement("span");
  element.setAttribute("aria-hidden", "true");
  element.setAttribute("data-motion-copy", "");
  for (const [property, value] of Object.entries(style)) element.style.setProperty(property, value);
  adoptSheet(group);
  group.append(element);
  const parent = element.offsetParent instanceof HTMLElement ? element.offsetParent : null;
  const block = parent && !(parent === document.body && getComputedStyle(parent).position === "static") ? parent : null;
  const box = boxOf(to, frameOf(block ?? document.documentElement));
  element.style.left = `${box.x - (block ? block.clientLeft - block.scrollLeft : 0)}px`;
  element.style.top = `${box.y - (block ? block.clientTop - block.scrollTop : 0)}px`;
  element.style.width = `${box.width}px`;
  element.style.height = `${box.height}px`;
  return { element, hidden };
}

function land(flight: Flight): void {
  const item = flight.copyOf;
  if (!item) return;
  flight.copyOf = undefined;
  item.removeAttribute("data-motion-select-hidden");
  finishLook(item);
  flight.element.remove();
  flight.group.removeAttribute("data-motion-select-moving");
}

function cancelFlight(group: HTMLElement): void {
  const flight = flights.get(group);
  if (!flight) return;
  flights.delete(group);
  flight.ready = false;
  for (const spring of [flight.x, flight.y, flight.width, flight.height]) spring.stop();
  writeMotionStyle(flight.element, { translate: null, scale: null });
  land(flight);
}

function move(group: HTMLElement, from: HTMLElement | undefined, to: HTMLElement): void {
  if (prefersReducedMotion() || isMotionOff(to)) return cancelFlight(group);
  const indicator = indicatorOf(group, to);
  if (indicator) return isMotionOff(indicator) ? cancelFlight(group) : fly(group, indicator, from, to);
  const previous = flights.get(group);
  const source = from ?? (moving(previous) ? previous?.copyOf : undefined);
  if (!source) return;
  const look = copyLook(group, source, to);
  if (!look) return;
  to.setAttribute("data-motion-select-hidden", look.hidden.join(" "));
  finishLook(to);
  fly(group, look.element, from, to, to);
  if (look.element.isConnected) group.setAttribute("data-motion-select-moving", "");
}

function flush(): void {
  frameId = 0;
  const batch = [...pending];
  pending.clear();
  for (const [group, { from, to }] of batch) {
    if (to?.isConnected && groupOf(to) === group && selected(to)) {
      move(group, from?.isConnected && groupOf(from) === group ? from : undefined, to);
    } else if (!group.isConnected || (flights.has(group) && ![...group.querySelectorAll<HTMLElement>(itemSelector)].some(item => selected(item) && groupOf(item) === group))) {
      cancelFlight(group);
    }
  }
}

export const select: MotionEffect = {
  name: "select",
  selector: itemSelector,
  state(element, { attribute, oldValue, value }) {
    const was = isSelected(attribute, oldValue);
    const now = isSelected(attribute, value);
    if (was === now) return;
    const group = groupOf(element);
    if (!group) return;
    observedItems.add(element);
    const entry = pending.get(group) ?? {};
    if (now) entry.to = element;
    else entry.from = element;
    pending.set(group, entry);
    frameId ||= requestAnimationFrame(flush);
  },
};

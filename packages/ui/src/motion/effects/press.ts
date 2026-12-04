import type { MotionEffect } from "../registry.ts";
import { writeMotionStyle } from "../registry.ts";
import { createSpring } from "../spring.ts";
import type { Spring } from "../spring.ts";

const down = { stiffness: 900, damping: 40 };
const up = { stiffness: 380, damping: 14 };

const roles = ["button", "link", "tab", "radio", "menuitem", "menuitemradio", "menuitemcheckbox", "option", "checkbox"];

/**
 * Everything a person presses: native controls, the roles of docs/design/motion.md, and elements with
 * `data-motion-press`, when they are enabled. The press mode then picks which of them squash. A switch is not squashed:
 * the switch effect grows its knob instead.
 */
export const pressSelector = `:is(button, a[href], summary, input:is([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio]), ${roles.map(role => `[role=${role}]`).join(", ")}, [data-motion-press]:not([data-motion-press=none])):not(:disabled, [aria-disabled="true"], [role=switch])`;

const iconSelector = "svg, img, .iconify, [data-slot=icon], [data-slot$=Icon], [data-slot=swap-icon]";

const nativeButton = ":is(button, input:is([type=button], [type=submit], [type=reset])):is(:not([role]), [role=button])";

/**
 * Which elements squash when they have no `data-motion-press` of their own: `"buttons"`, only compact native buttons;
 * `"opt-in"`, none; `"all"`, every element of the press selector.
 */
export type MotionPressMode = "buttons" | "opt-in" | "all";

const pressModeKey = Symbol.for("vite-hub.motion.press-mode");

/**
 * Sets the press mode of every copy of the motion layer on the page. The first copy that installs runs the press for
 * all of them, so the mode is on the global object.
 */
export function setMotionPressMode(mode: MotionPressMode): void {
  Reflect.set(globalThis, pressModeKey, mode);
}

function pressMode(): MotionPressMode {
  const mode: unknown = Reflect.get(globalThis, pressModeKey);
  return mode === "opt-in" || mode === "all" ? mode : "buttons";
}

const pressed = new WeakMap<Element, { spring: Spring; amount: number }>();

const amountFor = (height: number) => height >= 40 ? 0.03 : height >= 32 ? 0.04 : 0.05;

const wholeAmount = (element: HTMLElement) => Math.min(amountFor(element.offsetHeight), 6 / Math.max(element.offsetWidth, element.offsetHeight));

function pressChoice(element: HTMLElement, event: PointerEvent): string | undefined {
  for (const node of event.composedPath()) {
    if (!(node instanceof Element)) continue;
    const choice = node.getAttribute("data-motion-press");
    if (choice === "none") return choice;
    if (node === element && choice !== null) return choice;
  }
  return undefined;
}

function squashesByDefault(element: HTMLElement): boolean {
  const mode = pressMode();
  if (mode !== "buttons") return mode === "all";
  return element.matches(nativeButton) && element.offsetHeight < 48 && element.offsetWidth <= 4 * element.offsetHeight;
}

function squash(element: HTMLElement, choice: string | undefined): { target: HTMLElement | SVGElement; amount: number } | undefined {
  if (choice === "none") return undefined;
  if (choice === "icon") {
    const icon = element.querySelector(iconSelector);
    return icon instanceof HTMLElement || icon instanceof SVGElement ? { target: icon, amount: 0.15 } : undefined;
  }
  if (choice === undefined && !squashesByDefault(element)) return undefined;
  const drawnBy = element.dataset.motionPressTarget ? element.closest(element.dataset.motionPressTarget) : null;
  if (drawnBy instanceof HTMLElement) return { target: drawnBy, amount: wholeAmount(drawnBy) };
  const icon = element.firstElementChild;
  if (element.childElementCount === 1 && !element.textContent?.trim() && (icon instanceof HTMLElement || icon instanceof SVGElement) && icon.matches(iconSelector)) {
    return { target: icon, amount: 0.15 };
  }
  return { target: element, amount: wholeAmount(element) };
}

function transitionsScale(style: CSSStyleDeclaration): boolean {
  const durations = style.transitionDuration.split(",");
  return style.transitionProperty.split(",").some((property, index) =>
    /^\s*(?:scale|all)\s*$/.test(property) && Number.parseFloat(durations[index % durations.length]!) > 0);
}

function nearEdge(bounds: DOMRect, event: PointerEvent, amount: number): boolean {
  const { left, right, top, bottom, width, height } = bounds;
  return Math.min(event.clientX - left, right - event.clientX) <= width * amount
    || Math.min(event.clientY - top, bottom - event.clientY) <= height * amount;
}

export const press: MotionEffect = {
  name: "press",
  selector: pressSelector,
  press(element, event) {
    if (!("pointerId" in event)) return;
    const squashed = squash(element, pressChoice(element, event));
    if (!squashed) return;
    const { target, amount } = squashed;
    const style = getComputedStyle(target);
    if (transitionsScale(style) || style.display === "contents") return;
    if (style.display === "inline" && target === element && !(element instanceof HTMLInputElement)) return;
    let bounds: DOMRect | undefined;
    if (target === element) {
      bounds = element.getBoundingClientRect();
      if (nearEdge(bounds, event, amount)) return;
    }
    let state = pressed.get(target);
    if (!state) {
      const current = { amount, spring: createSpring(0, (value) => {
        writeMotionStyle(target, { scale: value ? String(1 - current.amount * value) : null });
      }, down) };
      state = current;
      pressed.set(target, state);
    }
    state.amount = amount;
    const { spring } = state;
    spring.to(1, { preset: down });
    let cancelled = false;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      spring.set(0);
    };
    return {
      move: bounds ? (pointer) => {
        if (nearEdge(bounds, pointer, amount)) cancel();
      } : undefined,
      release: () => {
        if (!cancelled) spring.to(0, { preset: up });
      },
      cancel,
    };
  },
};

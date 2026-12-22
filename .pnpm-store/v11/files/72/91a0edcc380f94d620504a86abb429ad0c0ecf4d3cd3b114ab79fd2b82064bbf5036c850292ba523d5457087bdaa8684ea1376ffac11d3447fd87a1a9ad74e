// src/foundation/platform/button.ts
import { isField } from "../kernel/button-keys.js";
function buttonElement(el) {
  if (el.tagName === "BUTTON") {
    return "button";
  }
  if (el.matches("a[href], [role=link]")) {
    return "link";
  }
  return "other";
}
function buttonRole(elementOf) {
  return {
    role: (state, context) => elementOf(state, context) === "other" ? "button" : void 0,
    roles: ["button"]
  };
}
function bindButtonElement(el, { links = false } = {}) {
  const element = buttonElement(el);
  if (element === "button" || isField(el) || element === "link" && !links) {
    return;
  }
  if (!el.hasAttribute("role")) {
    el.setAttribute("role", "button");
  }
  if (element === "other" && !el.hasAttribute("tabindex") && (el.tabIndex < 0 || el.localName === "a")) {
    el.setAttribute("tabindex", "0");
  }
}
function buttonElementAttrs(element, options) {
  const native = element === "button";
  const unknown = element === "unknown";
  const mayBeNative = native || unknown;
  const unfocusable = options.disabled && !options.focusable;
  const leavesTabOrder = unfocusable && !mayBeNative;
  const defaultTabindex = leavesTabOrder ? "-1" : element === "other" ? "0" : void 0;
  return {
    // The kernel leaves it off once the part binds to an element that doesn't
    // take one (`takesButtonType`).
    type: options.type,
    disabled: mayBeNative && unfocusable ? "" : void 0,
    "aria-disabled": options.disabled && (unknown || !(native && unfocusable)) ? "true" : void 0,
    tabindex: options.tabindex ?? defaultTabindex
  };
}
function opensElsewhere(event, el) {
  if (!event || !el || !(event instanceof MouseEvent) || !el.matches("a[href]")) {
    return false;
  }
  const target = el.getAttribute("target");
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0 || el.hasAttribute("download") || !!target && target !== "_self";
}
export {
  bindButtonElement,
  buttonElement,
  buttonElementAttrs,
  buttonRole,
  opensElsewhere
};

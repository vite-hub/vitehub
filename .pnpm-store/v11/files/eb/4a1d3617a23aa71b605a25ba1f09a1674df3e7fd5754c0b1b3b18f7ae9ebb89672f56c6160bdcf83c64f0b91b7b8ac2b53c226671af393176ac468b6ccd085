// src/foundation/forms/control.ts
import { isAuthored } from "../kernel/live.js";
import { isDisabledElement } from "./form.js";
var controlSelector = '[data-slot="slider"],[data-slot="rating"],[data-slot="color-picker"],[data-slot="date-input"],[data-slot="time-input"],input:not([type="hidden"]):not([aria-hidden="true"]),select:not([aria-hidden="true"]),textarea:not([aria-hidden="true"]),[data-slot="checkbox-group"],[role="checkbox"],[role="switch"],[role="radiogroup"],[role="radio"],[role="combobox"],[role="slider"],[role="spinbutton"],[role="textbox"],[role="listbox"],[data-slot="file-input-trigger"],[data-slot="combobox-trigger"]';
var toggleSelector = '[data-slot="toggle-group"],[data-slot="toggle"]';
var isSingleSlider = (el) => el.matches('[data-slot="slider"]') && !el.querySelector('[data-slot="slider-thumb"][data-index="1"]');
var isControl = (el) => el.matches(controlSelector) && !isSingleSlider(el) || el.matches(toggleSelector);
function findControl(root, accepts = () => true) {
  if (isControl(root)) {
    return root;
  }
  for (const el of Array.from(
    root.querySelectorAll(controlSelector)
  )) {
    if (accepts(el) && !isSingleSlider(el)) {
      return el;
    }
  }
  return Array.from(root.querySelectorAll(toggleSelector)).find(
    accepts
  );
}
function ownLabel(el) {
  if (el.matches('[data-slot="slider-thumb-input"]') || !isAuthored(el, "aria-label")) {
    return void 0;
  }
  return el.getAttribute("aria-label") ?? void 0;
}
function activateControl(control, event) {
  const role = control.getAttribute("role");
  const checkable = role === "checkbox" || role === "switch" || role === "radio" || control instanceof HTMLInputElement && (control.type === "checkbox" || control.type === "radio");
  const plainButton = (control instanceof HTMLButtonElement && !role || role === "button") && !control.hasAttribute("aria-expanded");
  if (checkable || plainButton || role === "radiogroup") {
    if (checkable && !isDisabledElement(control)) {
      control.focus();
    }
    control.click();
  } else if (role === "group") {
    ;
    (control.querySelector("input:not([type='hidden'])") ?? control.querySelector('[tabindex="0"]'))?.focus();
  } else {
    control.focus();
  }
  event?.preventDefault();
}
function unfocusableControl(label) {
  const control = label instanceof HTMLLabelElement ? label.control : null;
  return control instanceof HTMLElement && control.tabIndex < 0 && !control.hasAttribute("tabindex") ? control : void 0;
}
function pressesInside(event, el, control) {
  const target = event.target;
  if (control?.contains(target) && !(control.contains(el) && el.contains(target))) {
    return true;
  }
  const inner = target.closest?.("a[href], button, input, select, textarea");
  return !!inner && inner !== el && el.contains(inner);
}
export {
  activateControl,
  findControl,
  ownLabel,
  pressesInside,
  unfocusableControl
};

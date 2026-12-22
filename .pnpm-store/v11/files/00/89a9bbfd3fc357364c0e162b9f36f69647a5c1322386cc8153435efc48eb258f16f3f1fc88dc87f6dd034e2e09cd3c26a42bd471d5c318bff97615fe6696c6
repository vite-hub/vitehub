// src/foundation/forms/form.ts
import { takeEarlyText } from "../kernel/early-text.js";
import { documentOrder } from "../kernel/order.js";
import { trusted } from "../kernel/trusted.js";
import { visuallyHiddenStyle } from "../platform/style.js";
import {
  pageDocument,
  watchDocumentReset,
  writeValue,
  writingFromScript
} from "./value.js";
var internalsOf = /* @__PURE__ */ new WeakMap();
var focusOf = /* @__PURE__ */ new WeakMap();
function focusWith(el, focus) {
  focusOf.set(el, focus);
  return () => {
    if (focusOf.get(el) === focus) {
      focusOf.delete(el);
    }
  };
}
function focusControl(el) {
  const focus = focusOf.get(el);
  if (focus) {
    focus();
  } else {
    el.focus();
  }
}
var focusing = /* @__PURE__ */ new WeakSet();
function claimInvalidFocus(el, form) {
  const owner = form ?? el.ownerDocument;
  if (focusing.has(owner)) {
    return;
  }
  focusing.add(owner);
  setTimeout(() => focusing.delete(owner));
  focusControl(el);
}
function invalidFocusClaimed(el, form) {
  return focusing.has(form ?? el.ownerDocument);
}
function attachFormInternals(el, internals, bind) {
  internalsOf.set(el, { internals, bind });
}
function formInternals(el) {
  return el ? internalsOf.get(el)?.internals : void 0;
}
var messages = /* @__PURE__ */ new Map();
function valueMissingMessage(type) {
  if (typeof document === "undefined") {
    return "";
  }
  if (!messages.has(type)) {
    const control = type === "select" ? document.createElement("select") : Object.assign(document.createElement("input"), { type });
    control.name = "message";
    control.required = true;
    messages.set(type, control.validationMessage);
  }
  return messages.get(type);
}
var validityListeners = /* @__PURE__ */ new Set();
function validityChanged(el) {
  validityListeners.forEach((listener) => listener(el));
}
function onValidityChange(listener) {
  validityListeners.add(listener);
  return () => {
    validityListeners.delete(listener);
  };
}
var heldMessages = /* @__PURE__ */ new WeakMap();
function setComponentValidity(el, message, flag) {
  const held = heldMessages.get(el);
  if ((held?.message ?? "") === message && held?.flag === flag) {
    return;
  }
  if (message) {
    if (held) {
      held.message = message;
      held.flag = flag;
    } else {
      heldMessages.set(el, {
        message,
        app: el.validity.customError ? el.validationMessage : "",
        flag
      });
    }
    el.setCustomValidity(message);
  } else {
    heldMessages.delete(el);
    if (!el.willValidate || el.validationMessage === held.message) {
      el.setCustomValidity(held.app);
    }
  }
  validityChanged(el);
}
function componentFlagOf(el) {
  const held = heldMessages.get(el);
  return held && el.validationMessage === held.message ? held.flag : void 0;
}
var blocksImplicitSubmission = /* @__PURE__ */ new Set([
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "date",
  "month",
  "week",
  "time",
  "datetime-local",
  "number"
]);
var segments = /* @__PURE__ */ new WeakSet();
var nudged = /* @__PURE__ */ new WeakSet();
var defaultButton = (form) => Array.from(
  form.getRootNode().querySelectorAll("button, input[type=submit], input[type=image]")
).find(
  (el) => el.form === form && (el.type === "submit" || el.type === "image")
);
var blocking = (elements) => elements.filter(
  (el) => el instanceof HTMLInputElement && blocksImplicitSubmission.has(el.type)
);
function submitImplicitly(form) {
  if (!form) {
    return;
  }
  const button = defaultButton(form);
  if (button) {
    if (!button.disabled) {
      button.click();
    }
    return;
  }
  if (blocking(Array.from(form.elements)).filter((el) => !segments.has(el)).length <= 1) {
    form.requestSubmit();
  }
}
function bindSegmentSubmit(input) {
  segments.add(input);
  const doc = pageDocument(input);
  const onKeydown = (event) => {
    const target = event.composedPath()[0];
    const form = input.form;
    if (!form || event.key !== "Enter" || event.defaultPrevented || event.isComposing || nudged.has(event) || !(target instanceof HTMLInputElement) || target.form !== form || !blocksImplicitSubmission.has(target.type)) {
      return;
    }
    nudged.add(event);
    const fields = blocking(Array.from(form.elements));
    if (!defaultButton(form) && fields.length > 1 && fields.filter((el) => !segments.has(el)).length <= 1) {
      form.requestSubmit();
    }
  };
  doc.addEventListener("keydown", onKeydown);
  return () => {
    segments.delete(input);
    doc.removeEventListener("keydown", onKeydown);
  };
}
function dispatchChange(el, types = ["input", "change"]) {
  if (!el || writingFromScript(el)) {
    return;
  }
  queueMicrotask(() => {
    if (!el.isConnected) {
      return;
    }
    if (types.includes("input")) {
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
    if (types.includes("change")) {
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
}
function fieldsetDisabled(el) {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (!(node instanceof HTMLFieldSetElement) || !node.disabled) {
      continue;
    }
    const legend = node.querySelector(":scope > legend");
    if (!legend?.contains(el)) {
      return true;
    }
  }
  return false;
}
var hiddenInputStyle = `${visuallyHiddenStyle};opacity:0;pointer-events:none`;
var hiddenInputRule = `@layer ui-sdk{:where(:is(input,textarea)[data-slot][aria-hidden="true"][tabindex="-1"]){${hiddenInputStyle}}}`;
function associate(input, options) {
  const unwatchReset = watchDocumentReset(input, () => {
    options.reset();
    options.write();
  });
  const onFocus = () => options.focus();
  input.addEventListener("focus", onFocus);
  const written = () => `${input.checked} ${input.value}`;
  let unpinned;
  const onInvalid = () => {
    if (unpinned) {
      return;
    }
    const held = written();
    input.style.inset = "auto";
    unpinned = options.subscribe(() => {
      if (written() !== held || input.validity.valid) {
        unpinned?.();
        unpinned = void 0;
        input.style.inset = "0";
      }
    });
  };
  input.addEventListener("invalid", onInvalid);
  const unwatchFieldsets = watchFieldsets(input, options.disabled);
  return () => {
    unwatchReset();
    unpinned?.();
    input.removeEventListener("focus", onFocus);
    input.removeEventListener("invalid", onInvalid);
    unwatchFieldsets();
  };
}
var moves = /* @__PURE__ */ new WeakMap();
function watchFieldsets(el, onChange) {
  let disabled;
  let observer;
  let active = true;
  const check = () => {
    let lastFieldset = null;
    let now = false;
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (node instanceof HTMLFieldSetElement) {
        lastFieldset = node;
        if (!now && node.disabled) {
          const legend = node.querySelector(":scope > legend");
          if (!legend?.contains(el)) {
            now = true;
          }
        }
      }
    }
    if (lastFieldset && typeof MutationObserver !== "undefined") {
      observer ??= new MutationObserver(check);
      observer.disconnect();
      for (let node = el.parentElement; node; node = node.parentElement) {
        observer.observe(node, {
          childList: true,
          attributeFilter: ["disabled"]
        });
        if (node === lastFieldset) {
          break;
        }
      }
    } else {
      observer?.disconnect();
    }
    if (now !== disabled) {
      onChange(disabled = now);
    }
  };
  const watch = () => {
    if (!active) {
      return;
    }
    check();
    moves.set(el, check);
  };
  if (el.isConnected) {
    watch();
  } else {
    queueMicrotask(watch);
  }
  return () => {
    active = false;
    observer?.disconnect();
    moves.delete(el);
  };
}
var elementMoved = (el) => moves.get(el)?.();
var isDisabled = (state) => state.disabled || state.formDisabled;
var watchFormDisabled = (el, store) => watchFieldsets(el, (formDisabled) => store.set({ formDisabled }));
var isDisabledElement = (el) => el.matches(":disabled") || el.getAttribute("aria-disabled") === "true";
function bindHiddenInput(input, options) {
  const write = () => {
    const checked = options.checked();
    if (input.checked !== checked) {
      input.checked = checked;
    }
    const indeterminate = options.indeterminate?.() ?? false;
    if (input.indeterminate !== indeterminate) {
      input.indeterminate = indeterminate;
    }
  };
  write();
  const cleanups = [
    options.subscribe(write),
    associate(input, { ...options, write })
  ];
  const onClick = (event) => {
    const control = options.control?.();
    if (!control || isLabelable(control)) {
      return;
    }
    event.preventDefault();
    options.focus();
    options.activate?.(event);
  };
  input.addEventListener("click", onClick);
  cleanups.push(() => input.removeEventListener("click", onClick));
  queueMicrotask(() => {
    const control = options.control?.();
    if (control && !isLabelable(control)) {
      cleanups.push(labelledBy(control, () => labelsOf(input)));
    }
  });
  return () => cleanups.forEach((cleanup) => cleanup());
}
function bindValueInput(input, options) {
  const write = () => writeValue(input, options.value());
  write();
  const onChange = (event) => {
    if (!trusted(event) || input.value === options.value()) {
      return;
    }
    options.autofill?.(input.value);
    write();
  };
  input.addEventListener("change", onChange);
  const cleanups = [
    options.subscribe(write),
    associate(input, { ...options, write }),
    () => input.removeEventListener("change", onChange)
  ];
  return () => cleanups.forEach((cleanup) => cleanup());
}
function bindInternals(el, options) {
  const attached = internalsOf.get(el);
  return attached ? attached.bind(el, attached.internals, options) : () => {
  };
}
var labelCount = globalThis[/* @__PURE__ */ Symbol.for("ui-sdk.label-ids@1")] ??= { count: 0 };
var fieldControlId = (fieldId) => `${fieldId}-control`;
function isLabelable(el) {
  return el instanceof HTMLButtonElement || el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || el instanceof HTMLMeterElement || el instanceof HTMLOutputElement || el instanceof HTMLProgressElement || internalsOf.has(el);
}
function nameFromLabels(el, target = el) {
  return formInternals(el) ? labelledBy(target, () => labelsOf(el), el) : () => {
  };
}
var setSelector = 'fieldset, [data-slot="field-set"]';
function nameFromLegend(el) {
  return labelledBy(el, () => {
    const labels = formInternals(el) ? labelsOf(el) : [];
    const set = el.parentElement?.closest(setSelector);
    if (labels.length || !set || el instanceof HTMLFieldSetElement) {
      return labels;
    }
    return [
      ...set.querySelectorAll(
        ':scope > legend, [data-slot="field-legend"]'
      )
    ].filter(
      (legend) => legend.closest(setSelector) === set && !legend.contains(el)
    );
  });
}
function labelsOf(el) {
  const labels = [];
  const around = el.closest("label");
  if (around?.control === el) {
    labels.push(around);
  }
  if (el.id) {
    const root = el.getRootNode();
    root.querySelectorAll(`label[for="${CSS.escape(el.id)}"]`).forEach((label) => {
      if (label !== around && label.control === el) {
        labels.push(label);
      }
    });
  }
  return labels.sort(documentOrder);
}
function labelledBy(el, findLabels, watch = el) {
  let written;
  const update = () => {
    const current = el.getAttribute("aria-labelledby");
    if (current !== null && current !== written) {
      return;
    }
    if (el.hasAttribute("aria-label")) {
      if (written !== void 0) {
        el.removeAttribute("aria-labelledby");
      }
      written = void 0;
      return;
    }
    const labels = findLabels();
    for (const label of labels) {
      if (!label.id) {
        label.id = `ui-sdk-native-label-${++labelCount.count}`;
      }
    }
    const ids = labels.map((label) => label.id).join(" ");
    if (!ids) {
      if (written !== void 0) {
        el.removeAttribute("aria-labelledby");
      }
      written = void 0;
      return;
    }
    written = ids;
    if (current !== ids) {
      el.setAttribute("aria-labelledby", ids);
    }
  };
  queueMicrotask(update);
  watch.addEventListener("focusin", update);
  return () => watch.removeEventListener("focusin", update);
}
function takeTypedText(input, shown, take) {
  const typed = () => input.value !== input.defaultValue && !shown().includes(input.value);
  const text = takeEarlyText(input);
  if (typed()) {
    take();
    return;
  }
  if (text === void 0) {
    return;
  }
  queueMicrotask(() => {
    if (input.isConnected && !typed()) {
      input.value = text;
      if (typed()) {
        take();
      }
    }
  });
}
export {
  associate,
  attachFormInternals,
  bindHiddenInput,
  bindInternals,
  bindSegmentSubmit,
  bindValueInput,
  claimInvalidFocus,
  componentFlagOf,
  dispatchChange,
  elementMoved,
  fieldControlId,
  fieldsetDisabled,
  focusWith,
  formInternals,
  hiddenInputRule,
  hiddenInputStyle,
  invalidFocusClaimed,
  isDisabled,
  isDisabledElement,
  isLabelable,
  labelledBy,
  labelsOf,
  nameFromLabels,
  nameFromLegend,
  onValidityChange,
  setComponentValidity,
  submitImplicitly,
  takeTypedText,
  validityChanged,
  valueMissingMessage,
  watchFieldsets,
  watchFormDisabled
};

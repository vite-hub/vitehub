// src/components/field/field-attrs.ts
import { ownLabel } from "../../foundation/forms/control.js";
import { onFieldClosed } from "../../foundation/forms/field-root.js";
import { fieldControlId, formInternals } from "../../foundation/forms/form.js";
import { madeLabel } from "../../foundation/kernel/part.js";
function fieldState(state, api) {
  const show = api.shown();
  const bad = api.invalid();
  return {
    disabled: api.disabled(),
    required: state.required,
    focused: state.focused,
    invalid: show && bad,
    // Only the browser's own validation says a value is valid.
    valid: state.external === void 0 && show && !bad
  };
}
function dataAttrs(state, api) {
  const { disabled, required, focused, invalid, valid } = fieldState(state, api);
  return {
    "data-disabled": disabled ? "" : void 0,
    "data-required": required ? "" : void 0,
    "data-focused": focused ? "" : void 0,
    "data-invalid": invalid ? "" : void 0,
    "data-valid": valid ? "" : void 0
  };
}
function errorState(state, api) {
  return { ...fieldState(state, api), message: state.validity.message };
}
function errorShown(state, api, props) {
  if (typeof props.match === "boolean") {
    return props.match;
  }
  if (api.disabled() || !api.shown() || !api.invalid()) {
    return false;
  }
  if (typeof props.match === "string") {
    return state.external === void 0 && !!state.validity.flags[props.match];
  }
  return true;
}
function references(state, api) {
  if (state.bound) {
    return state;
  }
  return {
    labels: [`${api.id}-label`],
    descriptions: [`${api.id}-description`],
    errors: errorShown(state, api, {}) ? [`${api.id}-error`] : []
  };
}
function controlAttrs(state, api, props, fallback) {
  const { invalid } = fieldState(state, api);
  const { labels, descriptions, errors } = references(state, api);
  const fieldIds = [...descriptions, ...errors];
  const own = (props.describedBy ?? "").split(/\s+/).filter((id2) => id2 && !fieldIds.includes(id2));
  const described = [...own, ...fieldIds];
  const id = props.id ?? fallback;
  const named = props.label?.trim() ? [] : state.namedByContent && labels.length ? [...labels, id] : labels;
  return {
    id,
    // Also set beside a native <label for>, so labels that aren't one, and
    // controls a <label> can't point at, are named too.
    "aria-labelledby": named.length ? named.join(" ") : void 0,
    "aria-describedby": described.length ? described.join(" ") : void 0,
    "aria-invalid": invalid ? "true" : void 0,
    disabled: state.disabled ? "" : void 0,
    ...dataAttrs(state, api)
  };
}
function bindFoundControl(root, api, store) {
  let current;
  let written = /* @__PURE__ */ new Map();
  let added = /* @__PURE__ */ new Set();
  let gave;
  let replaced;
  let had = /* @__PURE__ */ new Map();
  const write = () => {
    const control = current;
    if (!control || !root.contains(control) || api.internal.hasControlPart()) {
      return;
    }
    const state = store.get();
    const describedBy = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((id) => id && !added.has(id)).join(" ");
    const { id: _id, ...attrs } = controlAttrs(
      state,
      api,
      { id: control.id, describedBy, label: ownLabel(control) },
      fieldControlId(api.id)
    );
    const { descriptions, errors } = references(state, api);
    added = /* @__PURE__ */ new Set([...descriptions, ...errors]);
    const next = /* @__PURE__ */ new Map();
    for (const [name2, value] of Object.entries(attrs)) {
      if (value === void 0) {
        if (written.has(name2)) {
          if (name2 === "aria-labelledby" && replaced) {
            control.setAttribute(name2, replaced);
          } else {
            control.removeAttribute(name2);
          }
        }
        continue;
      }
      const current2 = control.getAttribute(name2);
      if (name2 === "aria-labelledby" && current2 !== null && current2 !== written.get(name2)) {
        if (!madeLabel(current2)) {
          continue;
        }
        replaced = current2;
      } else if (current2 !== null && !written.has(name2)) {
        had.set(name2, current2);
      }
      next.set(name2, value);
      if (current2 !== value) {
        control.setAttribute(name2, value);
      }
    }
    written = next;
    const name = state.name;
    const named = submitterOf(control, root);
    const own = named?.getAttribute("name");
    if (!named || own != null && (gave?.el !== named || own !== gave.name)) {
      return;
    }
    if (name) {
      named.setAttribute("name", name);
    } else if (own != null) {
      named.removeAttribute("name");
    }
    gave = { el: named, name };
  };
  const release = (control) => {
    for (const [name, value] of written) {
      const now = control.getAttribute(name);
      if (name === "aria-describedby") {
        const own = (now ?? "").split(/\s+/).filter((id) => id && !added.has(id)).join(" ");
        if (own) {
          control.setAttribute(name, own);
        } else {
          control.removeAttribute(name);
        }
      } else if (now === value) {
        const kept = name === "aria-labelledby" ? replaced : had.get(name);
        if (kept != null) {
          control.setAttribute(name, kept);
        } else {
          control.removeAttribute(name);
        }
      }
    }
    if (gave?.name && gave.el.getAttribute("name") === gave.name) {
      gave.el.removeAttribute("name");
    }
    if (control.id === fieldControlId(api.id)) {
      control.removeAttribute("id");
    }
    written = /* @__PURE__ */ new Map();
    added = /* @__PURE__ */ new Set();
    replaced = void 0;
    had = /* @__PURE__ */ new Map();
    gave = void 0;
  };
  const adopt = (control) => {
    if (!control.id) {
      control.id = fieldControlId(api.id);
    }
    api.internal.adopt(control);
  };
  const described = typeof MutationObserver === "undefined" ? void 0 : new MutationObserver((records) => {
    if (current && records.some((record) => record.attributeName === "id")) {
      adopt(current);
    }
    write();
  });
  const find = () => {
    if (api.internal.hasControlPart()) {
      return;
    }
    const next = api.control();
    if (next === current) {
      return;
    }
    if (current) {
      release(current);
    }
    current = next;
    if (!next) {
      described?.disconnect();
      store.set({ controlId: null, labelable: true, namedByContent: false });
      return;
    }
    adopt(next);
    described?.disconnect();
    described?.observe(next, {
      attributeFilter: ["aria-describedby", "aria-label", "id"]
    });
    write();
  };
  queueMicrotask(find);
  const unsubscribe = store.subscribe(() => {
    find();
    write();
  });
  const observer = typeof MutationObserver === "undefined" ? void 0 : new MutationObserver(find);
  observer?.observe(root, {
    childList: true,
    subtree: true,
    attributeFilter: ["role", "data-slot"]
  });
  const unwatch = onFieldClosed(root, find);
  return () => {
    unsubscribe();
    unwatch();
    observer?.disconnect();
    described?.disconnect();
  };
}
function submitterOf(control, root) {
  for (let node = control; node && node !== root; node = node.parentElement) {
    if (formInternals(node)) {
      return node;
    }
  }
  return control.matches("input, select, textarea") ? control : void 0;
}
function descriptionId(parts, id, key) {
  const first = [...parts].find((part) => part.slot === "description")?.key;
  return !key || first === key ? `${id}-description` : `${id}-description-${key}`;
}
export {
  bindFoundControl,
  controlAttrs,
  dataAttrs,
  descriptionId,
  errorShown,
  errorState,
  fieldState
};

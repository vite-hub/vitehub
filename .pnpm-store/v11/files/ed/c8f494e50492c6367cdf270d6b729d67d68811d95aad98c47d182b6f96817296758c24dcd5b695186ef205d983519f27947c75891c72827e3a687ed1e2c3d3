// src/components/field/field.ts
import { afterBind } from "../../foundation/kernel/after-bind.js";
import {
  claimInvalidFocus,
  componentFlagOf,
  fieldControlId,
  formInternals,
  invalidFocusClaimed,
  isLabelable,
  onValidityChange,
  watchFieldsets
} from "../../foundation/forms/form.js";
import { afterReset } from "../../foundation/forms/value.js";
import {
  activateControl,
  findControl,
  pressesInside,
  unfocusableControl
} from "../../foundation/forms/control.js";
import {
  controlsIn,
  isRequired,
  valid,
  validityKeys,
  validityOf
} from "./field-control.js";
import { fieldOf, holdRoot } from "../../foundation/forms/field-root.js";
import {
  bindFoundControl,
  controlAttrs,
  dataAttrs,
  descriptionId,
  errorShown,
  errorState,
  fieldState
} from "./field-attrs.js";
import { registerById } from "./field-set.js";
import { held } from "../../foundation/kernel/part.js";
import { on, onDocument } from "../../foundation/kernel/events.js";
import { definePrimitive } from "../../foundation/kernel/primitive.js";
import {
  fieldGroup,
  fieldSet
} from "./field-set.js";
var matchAttribute = (attribute) => attribute === null ? void 0 : attribute === "" || attribute === "true" ? true : attribute === "false" ? false : attribute;
var ownControl = (root) => (el) => fieldOf(el) === root;
function fieldApiBody(context) {
  const { id, store, element, parts } = context;
  let root;
  const shown = () => store.get().external ?? store.get().revealed;
  const disabled = () => store.get().disabled || store.get().formDisabled;
  const invalid = () => store.get().external ?? !store.get().validity.valid;
  const errorInPage = () => {
    const state = store.get();
    for (const part of parts()) {
      if (part.slot !== "error" || !held(part) || part.el?.isConnected === false) {
        continue;
      }
      if (errorShown(state, api, part.props)) {
        return true;
      }
    }
    return false;
  };
  let holder;
  const errorId = (state, key) => {
    const first = holder ?? [...parts()].find(
      (part) => part.slot === "error" && part.props.id === void 0 && errorShown(state, api, part.props)
    )?.key;
    return !key || first === key ? `${id}-error` : `${id}-error-${key}`;
  };
  let wired = [];
  let quiet = true;
  let quietTimer;
  function hush() {
    quiet = true;
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => quiet = false);
  }
  function readValidity(controls) {
    wired = controls;
    let next = valid;
    for (const el of controls) {
      const { willValidate, validity, message } = validityOf(el);
      if (!willValidate || validity.valid) {
        continue;
      }
      const flags = {};
      for (const key of validityKeys) {
        if (validity[key]) {
          flags[key] = true;
        }
      }
      const flag = componentFlagOf(el);
      if (flag && flags.customError) {
        delete flags.customError;
        flags[flag] = true;
      }
      next = { valid: false, flags, message };
      break;
    }
    const required = controls.some(isRequired);
    if (required !== store.get().required) {
      store.set({ required });
    }
    const current = store.get().validity;
    if (current.valid !== next.valid || current.message !== next.message || validityKeys.some((key) => !!current.flags[key] !== !!next.flags[key])) {
      store.set({ validity: next });
    }
  }
  const api = {
    id,
    shown,
    disabled,
    invalid,
    // The element labels and messages are wired to.
    control: () => element("control") ?? (root ? findControl(root, ownControl(root)) : void 0),
    activate(event) {
      const control = api.control();
      if (control && !disabled()) {
        activateControl(control, event);
      }
    },
    internal: {
      errorId,
      descriptionId: (key) => descriptionId(parts(), id, key),
      bindRoot(el) {
        root = el;
        const release = holdRoot(el);
        const cleanup = bindRoot(el);
        return () => {
          release();
          cleanup();
        };
      },
      // A microtask after binding, since Vue binds mid-hydration. Each takes out
      // only its own entry, so two parts sharing an id don't drop each other.
      register(list, partId) {
        let active = true;
        let added = false;
        afterBind(() => {
          if (active) {
            added = true;
            store.set({ [list]: [...store.get()[list], partId] });
          }
        });
        return () => {
          active = false;
          afterBind(() => {
            const items = store.get()[list];
            const index = items.indexOf(partId);
            if (added && index !== -1) {
              store.set({ [list]: items.filter((_, at) => at !== index) });
            }
          });
        };
      },
      holdError(el, key) {
        if (el.id !== `${id}-error`) {
          return () => {
          };
        }
        holder = key;
        return () => queueMicrotask(() => {
          if (holder === key && !el.isConnected) {
            holder = void 0;
          }
        });
      },
      // The browser's message for the current problem, which an empty error shows.
      message: () => store.get().validity.message,
      // Controls rendered by a framework bind before their field's root.
      hasControlPart: () => !!element("control"),
      // Screen readers don't read an error that appears or changes while the
      // person stays where they are, so its text goes to the shared announcer.
      announce(el) {
        if (typeof MutationObserver === "undefined") {
          return () => {
          };
        }
        const textOf = () => el.textContent?.replace(/\s+/g, " ").trim() ?? "";
        let silent = quiet;
        let said = "";
        const say = () => {
          const text = textOf();
          if (!text || text === said) {
            return;
          }
          said = text;
          if (silent) {
            return;
          }
          import("../../foundation/platform/announce.js").then(
            ({ announce }) => el.isConnected && announce(text, { doc: el.ownerDocument }),
            () => {
            }
          );
        };
        const timer = setTimeout(() => {
          if (silent) {
            said = textOf();
          }
          silent = false;
          say();
        });
        const observer = new MutationObserver(say);
        observer.observe(el, {
          childList: true,
          characterData: true,
          subtree: true
        });
        return () => {
          clearTimeout(timer);
          observer.disconnect();
        };
      },
      adopt(el) {
        const namedByContent = el instanceof HTMLButtonElement && !el.hasAttribute("role");
        afterBind(
          () => store.set({
            controlId: el.id || null,
            labelable: isLabelable(el) && !namedByContent,
            namedByContent
          })
        );
      }
    }
  };
  let queued = false;
  const check = () => {
    if (queued) {
      return;
    }
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (root) {
        readValidity(controlsIn(root));
      }
    });
  };
  function bindRoot(el) {
    check();
    hush();
    afterBind(() => store.set({ bound: true }));
    const form = () => {
      const control = controlsIn(el)[0];
      return formInternals(control)?.form ?? control?.form ?? el.closest("form");
    };
    const cleanups = [
      watchFieldsets(el, (formDisabled) => store.set({ formDisabled })),
      on(el, "focusin", () => store.set({ focused: true })),
      on(el, "focusout", (event) => {
        if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) {
          return;
        }
        store.set({ focused: false });
      })
    ];
    const focused = el.contains(el.ownerDocument.activeElement);
    if (focused !== store.get().focused) {
      store.set({ focused });
    }
    const onChange = (event) => {
      if (event.target instanceof Node && el.contains(event.target)) {
        check();
      }
    };
    for (const type of ["input", "change"]) {
      cleanups.push(onDocument(el.ownerDocument, type, onChange));
    }
    const onInvalid = (event) => {
      const target = event.target;
      hush();
      store.set({ revealed: true });
      readValidity(controlsIn(el));
      if (!errorInPage()) {
        if (invalidFocusClaimed(target, form())) {
          event.preventDefault();
        }
        return;
      }
      event.preventDefault();
      claimInvalidFocus(target, form());
    };
    el.addEventListener("invalid", onInvalid, true);
    cleanups.push(() => el.removeEventListener("invalid", onInvalid, true));
    cleanups.push(
      onDocument(
        el.ownerDocument,
        "reset",
        (event) => {
          if (event.target !== form()) {
            return;
          }
          afterReset(event, () => {
            store.set({ revealed: false });
            readValidity(controlsIn(el));
          });
        },
        true
      )
    );
    let external = store.get().external;
    cleanups.push(
      store.subscribe(() => {
        const next = store.get().external;
        if (next === void 0 === (external === void 0)) {
          external = next;
          return;
        }
        external = next;
        store.set({ revealed: false });
        check();
      })
    );
    cleanups.push(
      onValidityChange((control) => {
        if (el.contains(control)) {
          check();
        }
      })
    );
    if (typeof MutationObserver !== "undefined") {
      const observer = new MutationObserver((records) => {
        const left = wired.some((control) => !el.contains(control));
        if (left || records.some((record) => record.type === "attributes")) {
          check();
        }
      });
      observer.observe(el, {
        subtree: true,
        childList: true,
        attributeFilter: ["required", "aria-required", "disabled", "pattern"]
      });
      cleanups.push(() => observer.disconnect());
    }
    return () => {
      clearTimeout(quietTimer);
      quiet = true;
      cleanups.forEach((cleanup) => cleanup());
    };
  }
  return api;
}
var fieldApi = fieldApiBody;
var fieldPrimitive = /* @__PURE__ */ definePrimitive({
  name: "field",
  options: {
    name: "string",
    disabled: "boolean",
    invalid: "boolean"
  },
  state: (options) => ({
    disabled: !!options.disabled,
    name: options.name,
    external: options.invalid,
    focused: false,
    revealed: false,
    formDisabled: false,
    validity: valid,
    labels: [],
    descriptions: [],
    errors: [],
    bound: false,
    controlId: null,
    labelable: true,
    namedByContent: false,
    required: false
  }),
  sync: (options) => ({
    disabled: !!options.disabled,
    name: options.name,
    external: options.invalid
  }),
  api: (context) => fieldApi(context),
  slots: (slot) => ({
    root: slot({
      state: (state, { api }) => fieldState(state, api),
      attrs: (state, { api }) => dataAttrs(state, api),
      bind: (el, { api, store }) => {
        const cleanups = [api.internal.bindRoot(el)];
        if (!api.internal.hasControlPart()) {
          cleanups.push(bindFoundControl(el, api, store));
        }
        return () => cleanups.forEach((cleanup) => cleanup());
      }
    }),
    label: slot({
      props: { id: "string" },
      state: (state, { api }) => fieldState(state, api),
      attrs: (state, { id, props, api }) => ({
        id: props.id ?? `${id}-label`,
        for: state.labelable ? state.controlId ?? fieldControlId(id) : void 0,
        ...dataAttrs(state, api)
      }),
      // A label that isn't a native one for the control activates it all the
      // same, and so does a native one whose control takes no focus itself,
      // like a color picker's group, which the browser would leave unfocused.
      press({ api, el }, event) {
        const label = el instanceof HTMLLabelElement ? el : void 0;
        if (label?.control && (!unfocusableControl(label) || event && pressesInside(event, label, label.control))) {
          return;
        }
        api.activate(event);
      },
      bind: (el, { api }) => registerById(el, (id) => api.internal.register("labels", id))
    }),
    description: slot({
      // Renderers key each description by a made value, like errors.
      props: { id: "string", value: { kind: "string", from: "field" } },
      state: (state, { api }) => fieldState(state, api),
      attrs: (state, { key, props, api }) => ({
        id: props.id ?? api.internal.descriptionId(key),
        ...dataAttrs(state, api)
      }),
      bind: (el, { api }) => registerById(el, (id) => api.internal.register("descriptions", id))
    }),
    error: slot({
      props: {
        id: "id",
        match: matchAttribute,
        // Internal: renderers key each error by a made value, so an invalid
        // submit reads every error's own `match`. Field has no `field` slot,
        // so no element attribute either.
        value: { kind: "string", from: "field" }
      },
      present: (state, { props, api }) => errorShown(state, api, props),
      state: (state, { api }) => errorState(state, api),
      attrs: (state, { id, key, props, api }) => ({
        id: props.id ?? api.internal.errorId(state, key),
        ...dataAttrs(state, api)
      }),
      bind: (el, { api, key }) => {
        const unregister = registerById(
          el,
          (id) => api.internal.register("errors", id)
        );
        const unhold = api.internal.holdError(el, key);
        const unannounce = api.internal.announce(el);
        return () => {
          unregister();
          unhold();
          unannounce();
        };
      }
    }),
    // The control, when a framework renders it: a control of this package, or
    // a native input through the field's own control part.
    control: slot({
      props: { id: "string", describedBy: "string", label: "string" },
      state: (state, { api }) => fieldState(state, api),
      attrs: (state, { id, props, api }) => controlAttrs(state, api, props, fieldControlId(id)),
      bind: (el, { api }) => {
        api.internal.adopt(el);
        return () => {
        };
      }
    })
  }),
  agent: { shown: (state) => !!state.errors.length }
});
var field = fieldPrimitive;
export {
  field,
  fieldGroup,
  fieldSet
};

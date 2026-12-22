// src/components/date-picker/date-picker-parts.ts
import {
  calendarSlots,
  isDisabled,
  isPickable,
  localeOf
} from "../calendar/calendar-api.js";
import { normalizeValue } from "../calendar/calendar-model.js";
import { formatDate } from "../../foundation/date/format.js";
import { datePattern } from "../../foundation/date/parse.js";
import "../../foundation/date/plain-date.js";
import {
  bindInternals,
  bindValueInput,
  setComponentValidity,
  takeTypedText
} from "../../foundation/forms/form.js";
import { closeToFields } from "../../foundation/forms/field-root.js";
import { afterReset } from "../../foundation/forms/value.js";
import { pageLocale } from "../../foundation/text/locale.js";
import {
  openerOf,
  popupContentAttrs,
  popupTriggerAttrs
} from "../../foundation/popups/popup.js";
import {
  ownsEvent,
  registerPopupElement
} from "../../foundation/popups/popup-elements.js";
import {
  contentAnchor,
  placementOptions
} from "../../foundation/popups/popup-features.js";
import { openAttrs } from "../../foundation/kernel/attrs.js";
import { flagWhileBound } from "../../foundation/kernel/bound-keys.js";
import { onDocument } from "../../foundation/kernel/events.js";
import { onProps } from "../../foundation/kernel/part.js";
import {
  dateAt,
  invalidAt,
  nameAt,
  textOf,
  valueKey
} from "./date-picker-api.js";
import { bindButtonElement } from "../../foundation/platform/button.js";
var indexOf = (props) => props.end ? 1 : 0;
var invalidDateMessage = "Enter a valid date.";
function triggerLabel(state) {
  const label = state.mode === "range" ? "Choose dates" : "Choose date";
  const locale = localeOf(state);
  if (state.value === null) {
    return label;
  }
  if (state.mode === "range") {
    const [start, end] = state.value;
    return `${label}, ${formatDate(start, locale)} to ${formatDate(end, locale)}`;
  }
  return `${label}, ${formatDate(state.value, locale)}`;
}
var presetDisabled = (state, value) => !isPickable(state, value);
var datePickerSlots = (slot) => ({
  root: slot({
    state: (state) => ({
      value: state.value,
      mode: state.mode,
      open: state.open,
      disabled: isDisabled(state),
      readOnly: state.readOnly,
      invalid: invalidAt(state, 0) || invalidAt(state, 1)
    }),
    attrs: (state) => ({
      "data-mode": state.mode,
      ...openAttrs(state.open),
      "data-disabled": isDisabled(state) ? "" : void 0,
      "data-readonly": state.readOnly ? "" : void 0,
      "data-invalid": invalidAt(state, 0) || invalidAt(state, 1) ? "" : void 0
    }),
    // A field can disable it without the `disabled` attribute the browser
    // leaves a control out of the form by, so disabled it submits and
    // validates nothing.
    bind(el, { api, store }) {
      const cleanups = [
        api.internal.bindRoot(el),
        bindInternals(el, {
          value: () => isDisabled(store.get()) ? null : api.internal.submitted(),
          state: () => valueKey(store.get().value),
          restore: api.internal.restore,
          valueMissing: () => false,
          message: () => "",
          // Text that isn't a date is a bad input, like a native date input's.
          // Read-only, it's barred from validation, as its inputs are.
          invalid: () => {
            const state = store.get();
            if (isDisabled(state) || state.readOnly || !invalidAt(state, 0) && !invalidAt(state, 1)) {
              return void 0;
            }
            return {
              flags: { badInput: true },
              message: invalidDateMessage,
              anchor: api.internal.invalidInput()
            };
          },
          focus: api.internal.focusInput,
          reset: api.internal.reset,
          disabled: api.internal.setFormDisabled,
          subscribe: store.subscribe
        })
      ];
      return () => cleanups.forEach((cleanup) => cleanup?.());
    }
  }),
  // A text input that reads a date typed in the locale's order, with any
  // separator, month names or digits alone, on Enter or blur.
  input: slot({
    props: { end: "boolean" },
    state: (state, { props }) => ({
      invalid: invalidAt(state, indexOf(props)),
      disabled: isDisabled(state),
      readOnly: state.readOnly
    }),
    attrs: (state, { id, props }) => {
      const index = indexOf(props);
      const invalid = invalidAt(state, index);
      return {
        type: "text",
        value: textOf(state, index),
        autocomplete: "off",
        autocorrect: "off",
        spellcheck: "false",
        required: state.required ? "" : void 0,
        disabled: isDisabled(state) ? "" : void 0,
        readonly: state.readOnly ? "" : void 0,
        "aria-invalid": invalid ? "true" : void 0,
        "aria-describedby": state.hinted ? `${id}-hint` : void 0,
        "data-invalid": invalid ? "" : void 0,
        "data-disabled": isDisabled(state) ? "" : void 0
      };
    },
    on: {
      input: (event, { api, el, props }) => el && api.internal.setText(indexOf(props), el.value),
      keydown: (event, { api, props }) => api.internal.inputKeydown(event, indexOf(props)),
      focusout: (event, { api, props }) => api.internal.commit(indexOf(props), event)
    },
    bind(el, { api, store, props }) {
      const input = el;
      const write = () => {
        const state = store.get();
        const text = textOf(state, indexOf(props));
        if (input.value !== text) {
          input.value = text;
        }
        if (api.internal.rootValidates()) {
          return;
        }
        setComponentValidity(
          input,
          invalidAt(state, indexOf(props)) ? invalidDateMessage : ""
        );
      };
      takeTypedText(
        input,
        () => {
          const state = store.get();
          return [
            textOf(state, indexOf(props)),
            textOf({ ...state, pageLocale: null }, indexOf(props))
          ];
        },
        () => {
          if (store.get().pageLocale === null) {
            store.set({ pageLocale: pageLocale(input) ?? null });
          }
          api.internal.setText(indexOf(props), input.value);
          if (!input.matches(":focus")) {
            api.internal.commit(indexOf(props));
          }
        }
      );
      const unlisten = onDocument(
        input.ownerDocument,
        "reset",
        (event) => {
          if (event.target === input.form) {
            afterReset(
              event,
              () => setTimeout(() => {
                input.value = textOf(store.get(), indexOf(props));
              })
            );
          }
        },
        true
      );
      write();
      const unsubscribe = store.subscribe(write);
      return () => {
        unlisten();
        unsubscribe();
        if (!input.isConnected) {
          setComponentValidity(input, "");
        }
      };
    }
  }),
  // React and Vue: the hidden input a date, or a range's end, submits with.
  "hidden-input": slot({
    props: { end: "boolean" },
    attrs: (state, { props }) => ({
      type: "hidden",
      name: nameAt(state, indexOf(props)),
      value: dateAt(state, indexOf(props)) ?? "",
      form: state.form,
      disabled: isDisabled(state) ? "" : void 0
    }),
    bind: (el, { api, store, props }) => bindValueInput(el, {
      value: () => {
        const state = store.get();
        return state.mode === "range" ? state.value?.[indexOf(props)] ?? "" : state.value ?? "";
      },
      subscribe: store.subscribe,
      focus: api.internal.focusInput,
      reset: api.internal.reset,
      disabled: api.internal.setFormDisabled
    })
  }),
  trigger: slot({
    state: (state) => ({ open: state.open, disabled: isDisabled(state) }),
    attrs: (state, { id }) => ({
      ...popupTriggerAttrs(state, id, "dialog"),
      type: "button",
      // English by default, like Calendar's Previous and Next. Pass `aria-label` in another language.
      "aria-label": triggerLabel(state),
      disabled: isDisabled(state) ? "" : void 0,
      "data-disabled": isDisabled(state) ? "" : void 0
    }),
    on: {
      keydown: (event, { api }) => api.internal.popup.triggerKeydown(event)
    },
    bind: (el) => bindButtonElement(el),
    press({ api, store }, event) {
      if (isDisabled(store.get())) {
        return;
      }
      if (api.isOpen()) {
        return api.internal.hide({ reason: "trigger-press", event });
      }
      api.internal.show({ event, by: openerOf(event), reason: "trigger-press" });
    }
  }),
  content: slot({
    role: "dialog",
    props: {
      side: "string",
      align: "string",
      sideOffset: "number",
      alignOffset: "number",
      collisionPadding: "number",
      arrowPadding: "number",
      container: "value",
      anchor: "string",
      finalFocus: "string",
      keepMounted: "boolean"
    },
    // A field around the date picker doesn't reach into its popup: an input there is its own.
    connect(el) {
      const unregister = registerPopupElement(el);
      const release = closeToFields(el);
      return () => {
        unregister();
        release();
      };
    },
    state: (state) => ({ open: state.open, presentation: state.presentation }),
    present: (state, { props }) => state.mounted || !!props.keepMounted,
    attrs: (state, { id }) => ({
      ...popupContentAttrs(state, id),
      // English by default. Pass `aria-label` in another language.
      "aria-label": state.mode === "range" ? "Choose dates" : "Choose date",
      "data-presentation": state.presentation
    }),
    on: {
      keydown(event, { api, el }) {
        if (ownsEvent(el, event)) {
          api.internal.popup.keydown(event);
        }
      }
    },
    bind(el, part) {
      const { internal } = part.api;
      const release = closeToFields(el);
      const unbind = internal.presentation.bind(el, {
        anchor: () => contentAnchor(
          el,
          internal.contentProps().anchor,
          internal.anchorElement
        ),
        position: () => placementOptions(internal.contentProps(), { align: "start" }),
        rendered: (listener) => onProps(part, listener),
        initialFocus: internal.initialFocus
      });
      return () => {
        unbind();
        release();
      };
    }
  }),
  // The full-screen element a popup presented as a sheet sits in.
  viewport: slot({ present: (state) => state.presentation === "sheet" }),
  // The format to type, like "MM/DD/YYYY". Inputs are described by it.
  hint: slot({
    state: (state) => {
      const { placeholder, example } = datePattern(localeOf(state));
      return { placeholder, example };
    },
    attrs: (state, { id }) => ({ id: `${id}-hint` }),
    bind: (el, { store }) => flagWhileBound(store, "hinted")
  }),
  clear: slot({
    state: (state) => ({
      empty: state.value === null && state.anchor === null,
      disabled: isDisabled(state) || state.readOnly
    }),
    attrs: (state) => ({
      type: "button",
      disabled: isDisabled(state) || state.readOnly ? "" : void 0,
      "data-empty": state.value === null && state.anchor === null ? "" : void 0
    }),
    press({ api }, event) {
      api.internal.pickValue(null, "clear-press", event);
      api.internal.focusInput();
    }
  }),
  // Selects a value it holds, like "Last 7 days". Relative dates are the app's to work out.
  preset: slot({
    props: { value: "list" },
    state: (state, { props }) => ({
      selected: valueKey(state.value) === valueKey(normalizeValue(state.mode, props.value)),
      disabled: presetDisabled(state, props.value)
    }),
    attrs: (state, { props }) => {
      const selected = valueKey(state.value) === valueKey(normalizeValue(state.mode, props.value));
      return {
        type: "button",
        disabled: presetDisabled(state, props.value) ? "" : void 0,
        "aria-pressed": String(selected),
        "data-selected": selected ? "" : void 0
      };
    },
    press({ api, props, store }, event) {
      if (presetDisabled(store.get(), props.value)) {
        return;
      }
      api.internal.pickValue(props.value, "preset-press", event);
      if (store.get().closeOnSelect) {
        api.internal.hide({ reason: "preset-press", event });
      }
    }
  }),
  ...asCalendar(calendarSlots(slot))
});
function asCalendar(slots) {
  for (const key in slots) {
    const attrs = slots[key].attrs;
    slots[key] = {
      ...slots[key],
      attrs: (...args) => ({
        "data-slot": `calendar-${key}`,
        ...attrs?.(...args)
      })
    };
  }
  return slots;
}
export {
  datePickerSlots
};

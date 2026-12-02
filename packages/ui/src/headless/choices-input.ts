import {
  computed,
  defineComponent,
  type FunctionalComponent,
  h,
  inject,
  mergeProps,
  provide,
  shallowRef,
  type SlotsType,
  useId,
  type ComputedRef,
  type InjectionKey,
  type PropType,
  type Ref,
  type VNodeChild,
} from "vue";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";

// These parts turn an input into a Choices request: the text box, its status for screen readers, a clear control, and
// the error. They hold no state of their own. The state comes from the object that `useChoices()` returns.

export type ChoicesInputState = "idle" | "thinking" | "ready" | "error";

/**
 * What the parts need from `useChoices()`. The type is structural, so any object of this shape works and no server
 * code reaches the browser.
 */
export interface ChoicesInputSource {
  abort: () => void;
  clear: () => void;
  error: Readonly<Ref<Error | undefined>>;
  status: Readonly<Ref<ChoicesInputState>>;
  submit: () => Promise<void> | void;
  text: Ref<string>;
}

interface ChoicesInputContext {
  choices: ComputedRef<ChoicesInputSource>;
  errorId: string;
}

const choicesInputKey: InjectionKey<ChoicesInputContext> = Symbol("ViteHubChoicesInput");

function useChoicesInputContext(part: string): ChoicesInputContext {
  const context = inject(choicesInputKey);
  if (!context)
    throw uiErrorDiagnostics.UI_R0002({ message: `${part} must be used inside ChoicesInput.` });
  return context;
}

/** What a part's `#render` slot receives: the attributes and handlers for your element, and its content. */
export interface ChoicesInputRenderScope {
  props: Record<string, unknown>;
  children: FunctionalComponent;
}

type RenderSlot = (scope: ChoicesInputRenderScope) => VNodeChild;

// Every part carries the state, so one CSS selector styles a part for each state.
const stateAttributes = (slot: string, choices: ChoicesInputSource) => ({
  "data-empty": choices.text.value === "" ? "" : undefined,
  "data-error": choices.status.value === "error" ? "" : undefined,
  "data-loading": choices.status.value === "thinking" ? "" : undefined,
  "data-slot": slot,
});

function usePart(tag: string) {
  const latest = shallowRef<() => VNodeChild>();
  const children: FunctionalComponent = () => latest.value?.();
  return (props: Record<string, unknown>, render: RenderSlot | undefined, content?: () => VNodeChild) => {
    latest.value = content;
    return render ? render({ children, props }) : h(tag, props, [content?.()]);
  };
}

export const ChoicesInput = defineComponent({
  name: "ChoicesInput",
  props: {
    /** The object that `useChoices()` returns. */
    choices: { required: true, type: Object as PropType<ChoicesInputSource> },
  },
  slots: Object as SlotsType<{ default?: (scope: { state: ChoicesInputState }) => VNodeChild; render?: RenderSlot }>,
  setup(props, { attrs, slots }) {
    provide(choicesInputKey, { choices: computed(() => props.choices), errorId: useId() });
    const renderPart = usePart("div");
    return () => renderPart({ ...attrs, ...stateAttributes("choices-input", props.choices) }, slots.render, () => slots.default?.({ state: props.choices.status.value }));
  },
});

export const ChoicesInputField = defineComponent({
  name: "ChoicesInputField",
  inheritAttrs: false,
  props: {
    /** The accessible name of the input. Default `"Search"`. */
    label: { default: "Search", type: String },
  },
  slots: Object as SlotsType<{ render?: RenderSlot }>,
  setup(props, { attrs, slots }) {
    const { choices, errorId } = useChoicesInputContext("ChoicesInputField");
    const renderPart = usePart("input");
    const updateText = (value: string) => {
      const source = choices.value;
      if (source.status.value === "thinking" && value !== source.text.value) source.abort();
      source.text.value = value;
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Enter") {
        if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        void choices.value.submit();
      } else if (event.key === "Escape") {
        const { status, text } = choices.value;
        // Leave Escape to the page, for example a dialog, when there is nothing to clear.
        if (status.value === "idle" && text.value === "") return;
        event.preventDefault();
        if (status.value === "thinking") choices.value.abort();
        choices.value.clear();
      }
    };
    return () => {
      const { status, text } = choices.value;
      const failed = status.value === "error";
      const shared = mergeProps({ autocomplete: "off" }, attrs, {
        "aria-busy": status.value === "thinking" ? "true" : "false",
        "aria-describedby": failed
          ? [attrs["aria-describedby"], errorId].filter(Boolean).join(" ")
          : attrs["aria-describedby"],
        "aria-invalid": failed ? "true" : undefined,
        "aria-label": attrs["aria-labelledby"] ? undefined : props.label,
        ...stateAttributes("choices-input-field", choices.value),
        onKeydown: keydown,
      });
      return renderPart(
        mergeProps(shared, {
          enterkeyhint: "search",
          onInput: (event: Event) => {
            updateText((event.target as HTMLInputElement).value);
          },
          spellcheck: false,
          type: "text",
          value: text.value,
        }),
        slots.render,
      );
    };
  },
});

export const ChoicesInputClear = defineComponent({
  name: "ChoicesInputClear",
  props: {
    /** The accessible name of the button. Default `"Clear"`. */
    label: { default: "Clear", type: String },
  },
  slots: Object as SlotsType<{ default?: () => VNodeChild; render?: RenderSlot }>,
  setup(props, { attrs, slots }) {
    const { choices } = useChoicesInputContext("ChoicesInputClear");
    const renderPart = usePart("button");
    return () =>
      renderPart(
        {
          ...attrs,
          "aria-label": props.label,
          ...stateAttributes("choices-input-clear", choices.value),
          onClick: () => {
            if (choices.value.status.value === "thinking") choices.value.abort();
            choices.value.clear();
          },
          type: "button",
        },
        slots.render,
        slots.default,
      );
  },
});

const statusMessages: Record<ChoicesInputState, string> = {
  error: "",
  idle: "",
  ready: "Ready",
  thinking: "Thinking",
};

// A polite live region. It stays in the page from the first render, because a screen reader announces only a change
// inside a region that already exists.
export const ChoicesInputStatus = defineComponent({
  name: "ChoicesInputStatus",
  slots: Object as SlotsType<{ default?: (scope: { message: string; state: ChoicesInputState }) => VNodeChild; render?: RenderSlot }>,
  setup(_props, { attrs, slots }) {
    const { choices } = useChoicesInputContext("ChoicesInputStatus");
    const renderPart = usePart("div");
    return () => {
      const { error, status } = choices.value;
      const message = status.value === "error" ? (error.value?.message ?? "Something went wrong") : statusMessages[status.value];
      return renderPart(
        { ...attrs, "aria-atomic": "true", "aria-live": "polite", ...stateAttributes("choices-input-status", choices.value), role: "status" },
        slots.render,
        () => slots.default?.({ message, state: status.value }) ?? (message || null),
      );
    };
  },
});

// The error as visible text. It renders only after a failed request, and the input points to it with `aria-describedby`.
export const ChoicesInputError = defineComponent({
  name: "ChoicesInputError",
  inheritAttrs: false,
  slots: Object as SlotsType<{ default?: (scope: { error: Error | undefined }) => VNodeChild; render?: RenderSlot }>,
  setup(_props, { attrs, slots }) {
    const { choices, errorId } = useChoicesInputContext("ChoicesInputError");
    const renderPart = usePart("p");
    return () => {
      const { error, status } = choices.value;
      if (status.value !== "error") return null;
      return renderPart(
        { ...attrs, id: errorId, ...stateAttributes("choices-input-error", choices.value) },
        slots.render,
        () => slots.default?.({ error: error.value }) ?? error.value?.message ?? "Something went wrong",
      );
    };
  },
});

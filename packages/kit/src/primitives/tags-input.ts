import {
  createChange,
  definePrimitive,
  idPart,
  isComposing,
  isRTL,
  type ChangeDetails,
  type ChangeOptions,
  type PrimitiveOptions,
  type SlotDefinition,
} from "@ui-sdk/core";

/**
 * Why the tags changed, as `reason` in their change details: `"input-commit"`
 * for Enter, Tab, or leaving the input, `"input-change"` for a typed or pasted
 * delimiter, `"remove-press"` for an item's delete button, `"remove-key"` for
 * Backspace or Delete, `"clear-press"` for the clear button, and
 * `"imperative"` from the api.
 */
export type TagsInputValueChangeReason =
  | "input-commit"
  | "input-change"
  | "remove-press"
  | "remove-key"
  | "clear-press"
  | "imperative";

/** The options `tagsInputPrimitive` takes. A component takes them as props on its root. */
export type TagsInputOptions = {
  /** The tags. Bind it with `v-model`. */
  value?: string[];
  /** The tags it starts with, when you don't control `value`. */
  defaultValue?: string[];
  /** Called when a tag is added or removed. Cancel it to keep the tags as they were. */
  onValueChange?: (value: string[], details: ChangeDetails<TagsInputValueChangeReason>) => void;
  /**
   * The text that ends a tag as it's typed or pasted.
   * @defaultValue ","
   */
  delimiter?: string;
  /**
   * Whether a paste adds its text as tags at once, split at commas, new lines,
   * and the delimiter. A paste with none of them stays text in the input.
   * @defaultValue true
   */
  addOnPaste?: boolean;
  /** Whether Tab adds the text as a tag before focus moves on. */
  addOnTab?: boolean;
  /** Whether leaving the input adds its text as a tag. */
  addOnBlur?: boolean;
  /** The most tags it takes. No limit when left out. */
  max?: number;
  /** Stops adding and removing tags, and marks every part. */
  disabled?: boolean;
  /** Submits each tag with a form under this name, through hidden inputs. */
  name?: string;
  /** The id of the form the hidden inputs belong to, when it isn't inside it. */
  form?: string;
} & PrimitiveOptions;

/** The props the `item` slot of `tagsInputPrimitive` takes. */
export type TagsInputItemProps = {
  /** The tag. */
  value: string;
  /** Whether the tag can't be removed. */
  disabled?: boolean;
};

type PartProps = {
  value?: string;
  disabled?: boolean;
};

/** The state the `root`, `input`, and `clear` slots of `tagsInputPrimitive` hand `render` functions and state-based class names. */
export type TagsInputState = {
  /** The tags. */
  value: string[];
  /** Whether there are no tags. */
  empty: boolean;
  /** Whether the last text was refused, because the tag exists or there's no room. Typing again clears it. */
  invalid: boolean;
  disabled: boolean;
};

/** The state the `item`, `item-text`, and `item-delete` slots of `tagsInputPrimitive` hand `render` functions and state-based class names. */
export type TagsInputItemState = {
  /** The tag. */
  value: string;
  /** Whether the arrow keys put the highlight on it. */
  highlighted: boolean;
  disabled: boolean;
};

type TagsInputStore = {
  value: string[];
  highlighted: string | null;
  invalid: boolean;
  disabled: boolean;
  name: string | undefined;
  form: string | undefined;
};

/** `tagsInputPrimitive`'s api, which its slots call. Adapters expose it as `api`. */
export interface TagsInputApi {
  /** Adds text as a tag, trimmed. Returns false when it's empty, exists already, or there's no room. */
  add: (text: string, details?: ChangeOptions<TagsInputValueChangeReason>) => boolean;
  /** Removes a tag. */
  remove: (tag: string, details?: ChangeOptions<TagsInputValueChangeReason>) => boolean;
  /** Removes every tag. */
  clear: (details?: ChangeOptions<TagsInputValueChangeReason>) => boolean;
  internal: {
    keydown: (event: KeyboardEvent, input: HTMLInputElement) => void;
    input: (event: InputEvent, input: HTMLInputElement) => void;
    paste: (event: ClipboardEvent, input: HTMLInputElement) => void;
    focusout: (event: FocusEvent, input: HTMLInputElement) => void;
  };
}

type Slot<Props, Public> = SlotDefinition<TagsInputStore, TagsInputApi, Props & { id?: string }, Public>;

type TagsInputSlots = {
  root: Slot<{}, TagsInputState>;
  item: Slot<TagsInputItemProps, TagsInputItemState>;
  "item-text": Slot<PartProps, TagsInputItemState>;
  "item-delete": Slot<PartProps, TagsInputItemState>;
  input: Slot<{}, TagsInputState>;
  clear: Slot<{}, TagsInputState>;
  "hidden-input": Slot<{ value?: string }, {}>;
};

/** The type of `tagsInputPrimitive`. */
export interface TagsInputPrimitive
  extends ReturnType<typeof definePrimitive<TagsInputOptions, TagsInputStore, TagsInputApi, TagsInputSlots>> {}

const fromOptions = (options: TagsInputOptions) => ({
  disabled: !!options.disabled,
  name: options.name,
  form: options.form,
});

const rootState = (state: TagsInputStore): TagsInputState => ({
  value: state.value,
  empty: state.value.length === 0,
  invalid: state.invalid,
  disabled: state.disabled,
});

const rootAttrs = (state: TagsInputStore) => ({
  "data-empty": state.value.length === 0 ? "" : undefined,
  "data-invalid": state.invalid ? "" : undefined,
  "data-disabled": state.disabled ? "" : undefined,
});

const itemState = (state: TagsInputStore, props: PartProps): TagsInputItemState => ({
  value: props.value ?? "",
  highlighted: props.value !== undefined && state.highlighted === props.value,
  disabled: state.disabled || !!props.disabled,
});

const itemAttrs = (state: TagsInputStore, props: PartProps) => {
  const item = itemState(state, props);
  return {
    "data-highlighted": item.highlighted ? "" : undefined,
    "data-disabled": item.disabled ? "" : undefined,
  };
};

const partId = (id: string, part: string, tag: string) => `${id}-${part}-${idPart(tag)}`;

const itemProps = {
  value: { kind: "string", from: "item", required: true },
  disabled: { kind: "boolean", from: "item.disabled" },
} as const;

const atStart = (input: HTMLInputElement) => input.selectionStart === 0 && input.selectionEnd === 0;

/**
 * The tags input primitive, with the slots `root`, `item`, `item-text`,
 * `item-delete`, `input`, `clear`, `hidden-input`. Render it with an adapter's
 * `createParts`.
 */
export const tagsInputPrimitive: TagsInputPrimitive = definePrimitive({
  name: "tags-input",
  options: {
    value: "list",
    defaultValue: "list",
    onValueChange: "callback",
    delimiter: "string",
    addOnPaste: "boolean",
    addOnTab: "boolean",
    addOnBlur: "boolean",
    max: "number",
    disabled: "boolean",
    name: "string",
    form: "string",
  },
  controlled: ["value"],
  state: (options: TagsInputOptions): TagsInputStore => ({
    value: options.value ?? options.defaultValue ?? [],
    highlighted: null,
    invalid: false,
    ...fromOptions(options),
  }),
  sync: (options) => ({
    ...fromOptions(options),
    ...(options.value === undefined ? {} : { value: options.value }),
  }),
  api: (context): TagsInputApi => {
    const { store, options } = context;
    const change = createChange(context);
    const set = (value: string[], details: ChangeOptions<TagsInputValueChangeReason>) =>
      change("value", value, { reason: details.reason ?? "imperative", event: details.event });
    const highlight = (tag: string | null) => {
      if (store.get().highlighted !== tag) store.set({ highlighted: tag });
    };
    const locked = (tag: string) =>
      !!context.props<{ disabled?: boolean }>("item", tag)?.disabled;

    function addAll(texts: string[], details: ChangeOptions<TagsInputValueChangeReason>) {
      const { value, disabled } = store.get();
      if (disabled) return { accepted: false, remaining: texts };
      const max = options().max;
      const next = [...value];
      const seen = texts.length > 1 || value.length > 16 ? new Set(value) : undefined;
      const remaining: string[] = [];
      for (const text of texts) {
        const tag = text.trim();
        if (!tag) continue;
        if ((seen ? seen.has(tag) : next.includes(tag)) || (max !== undefined && next.length >= max)) {
          remaining.push(text);
        } else {
          next.push(tag);
          seen?.add(tag);
        }
      }
      if (remaining.length) store.set({ invalid: true });
      const accepted = next.length > value.length && set(next, details);
      return { accepted, remaining: accepted ? remaining : texts };
    }

    const api: TagsInputApi = {
      add: (text, details = {}) => addAll([text], details).accepted,
      remove(tag, details = {}) {
        const { value, disabled } = store.get();
        if (disabled || locked(tag) || !value.includes(tag)) return false;
        return set(
          value.filter((item) => item !== tag),
          details,
        );
      },
      clear(details = {}) {
        const { value, disabled } = store.get();
        if (disabled || !value.length) return false;
        return set([], details);
      },
      internal: {
        keydown(event, input) {
          if (isComposing(event) || event.defaultPrevented) return;
          const { value, highlighted } = store.get();
          const rtl = isRTL(input);
          const back = rtl ? "ArrowRight" : "ArrowLeft";
          const forward = rtl ? "ArrowLeft" : "ArrowRight";
          const index = highlighted === null ? -1 : value.indexOf(highlighted);
          switch (event.key) {
            case "Enter":
            case "Tab": {
              if (!input.value.trim() || (event.key === "Tab" && !options().addOnTab)) return;
              if (event.key === "Enter") event.preventDefault();
              if (api.add(input.value, { reason: "input-commit", event })) input.value = "";
              return;
            }
            case "Backspace":
            case "Delete": {
              if (!atStart(input)) return;
              if (highlighted !== null) {
                event.preventDefault();
                const next = value[index + 1] ?? value[index - 1] ?? null;
                if (api.remove(highlighted, { reason: "remove-key", event })) highlight(next);
                return;
              }
              const last = value.at(-1);
              if (event.key === "Backspace" && input.value === "" && last !== undefined) {
                event.preventDefault();
                api.remove(last, { reason: "remove-key", event });
              }
              return;
            }
            case back: {
              if (!atStart(input) || !value.length) return;
              event.preventDefault();
              highlight(index === -1 ? value.at(-1)! : value[Math.max(0, index - 1)]!);
              return;
            }
            case forward: {
              if (index === -1) return;
              event.preventDefault();
              highlight(value[index + 1] ?? null);
              return;
            }
            case "Home":
            case "End": {
              if (index === -1) return;
              event.preventDefault();
              highlight(event.key === "Home" ? value[0]! : null);
              return;
            }
            default:
              highlight(null);
          }
        },
        input(event, input) {
          if (store.get().invalid) store.set({ invalid: false });
          if (isComposing(event) || event.inputType === "insertFromPaste") return;
          const delimiter = options().delimiter ?? ",";
          if (!delimiter || !input.value.includes(delimiter)) return;
          const texts = input.value.split(delimiter);
          const rest = texts.pop() ?? "";
          const { remaining } = addAll(texts, { reason: "input-change", event });
          input.value = [...remaining, rest].join(delimiter);
        },
        paste(event, input) {
          const text = event.clipboardData?.getData("text");
          if (options().addOnPaste === false || !text) return;
          const delimiter = options().delimiter;
          const separator = delimiter
            ? new RegExp(`${delimiter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|[,\\r\\n]`)
            : /[,\r\n]/;
          const parts = text.split(separator);
          if (parts.length < 2) return;
          event.preventDefault();
          const { remaining } = addAll(parts, { reason: "input-change", event });
          input.setRangeText(remaining.join(delimiter || ","), input.selectionStart ?? input.value.length,
            input.selectionEnd ?? input.value.length, "end");
        },
        focusout(event, input) {
          highlight(null);
          if (options().addOnBlur && input.value.trim()) {
            if (api.add(input.value, { reason: "input-commit", event })) input.value = "";
          }
        },
      },
    };
    return api;
  },
  slots: (slot) => ({
    root: slot<{}, TagsInputState>({
      state: rootState,
      attrs: rootAttrs,
    }),
    item: slot<TagsInputItemProps, TagsInputItemState>({
      props: { value: "string", disabled: "boolean" },
      state: (state, { props }) => itemState(state, props),
      attrs: (state, { id, props }) => ({
        id: partId(id, "item", props.value),
        "aria-current": state.highlighted === props.value ? "true" : undefined,
        ...itemAttrs(state, props),
      }),
    }),
    "item-text": slot<PartProps, TagsInputItemState>({
      props: itemProps,
      state: (state, { props }) => itemState(state, props),
      attrs: (state, { id, props }) => ({
        id: partId(id, "item-text", props.value ?? ""),
        ...itemAttrs(state, props),
      }),
    }),
    "item-delete": slot<PartProps, TagsInputItemState>({
      props: itemProps,
      state: (state, { props }) => itemState(state, props),
      attrs: (state, { id, props }) => {
        const tag = props.value ?? "";
        return {
          type: "button",
          tabindex: "-1",
          id: partId(id, "item-delete", tag),
          "aria-labelledby": `${partId(id, "item-delete", tag)} ${partId(id, "item-text", tag)}`,
          disabled: state.disabled || props.disabled ? "" : undefined,
          ...itemAttrs(state, props),
        };
      },
      press: ({ api, props }, event) => {
        if (props.value !== undefined) api.remove(props.value, { reason: "remove-press", event });
      },
    }),
    input: slot<{}, TagsInputState>({
      state: rootState,
      attrs: (state) => ({
        type: "text",
        autocomplete: "off",
        autocapitalize: "off",
        disabled: state.disabled ? "" : undefined,
        "aria-invalid": state.invalid ? "true" : undefined,
        ...rootAttrs(state),
      }),
      on: {
        keydown: (event, { el, api }) => el && api.internal.keydown(event as KeyboardEvent, el as HTMLInputElement),
        input: (event, { el, api }) => el && api.internal.input(event as InputEvent, el as HTMLInputElement),
        paste: (event, { el, api }) => el && api.internal.paste(event as ClipboardEvent, el as HTMLInputElement),
        focusout: (event, { el, api }) => el && api.internal.focusout(event as FocusEvent, el as HTMLInputElement),
      },
    }),
    clear: slot<{}, TagsInputState>({
      state: rootState,
      attrs: (state) => ({
        type: "button",
        disabled: state.disabled ? "" : undefined,
        ...rootAttrs(state),
      }),
      press: ({ api }, event) => api.clear({ reason: "clear-press", event }),
    }),
    "hidden-input": slot<{ value?: string }>({
      props: { value: "string" },
      present: (state) => state.name !== undefined,
      attrs: (state, { props }) => ({
        type: "hidden",
        name: state.name,
        value: props.value,
        form: state.form,
        disabled: state.disabled ? "" : undefined,
      }),
    }),
  }),
});

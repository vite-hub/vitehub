import { type TextControl } from "../../foundation/forms/value.js";
import type { ChangeOptions } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
import { type InputValueChangeReason, type TextFieldOptions } from "../../foundation/forms/text-field.js";
/**
 * Reads and writes a text field from anywhere. Pass it as the `controller` option.
 * @stable
 */
declare function createInputController(): {
    /** The current value. */
    getValue: () => string;
    /**
     * Sets the value as if the user typed it, so `input` fires.
     * Returns false when the change was canceled or nothing changed.
     */
    setValue: (value: string, options?: ChangeOptions<InputValueChangeReason>) => boolean;
    /**
     * Empties the field, as if the user deleted the text, so `input` fires.
     * Returns false when the change was canceled or nothing changed.
     */
    clear: (options?: ChangeOptions<InputValueChangeReason>) => boolean;
    /** Moves focus to the field. */
    focus: () => void;
};
/**
 * A controller from `createInputController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type InputController = ReturnType<typeof createInputController>;
/**
 * The options `input` takes. A component takes them as props on its root.
 * @stable
 */
type InputOptions = TextFieldOptions & {
    /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
    controller?: InputController;
} & PrimitiveOptions;
/**
 * What `onSubmit` of `textarea` receives besides the value.
 * @stable
 */
type TextareaSubmitDetails = {
    /** The key press that submitted. */
    event?: Event;
};
/**
 * The options `textarea` takes. A component takes them as props on its root.
 * @stable
 */
type TextareaOptions = InputOptions & {
    /**
     * Grows and shrinks with the text. Bound it with CSS `min-height` and
     * `max-height`; past the maximum, it scrolls.
     * @defaultValue false
     */
    autoResize?: boolean;
    /**
     * Runs on the submit shortcut, unless an input method is composing. Without it, the shortcut submits the form the textarea is in. With neither, the key is left alone, so Enter adds a line.
     */
    onSubmit?: (value: string, details: TextareaSubmitDetails) => void;
    /**
     * Which keys submit: `"enter"`, with Shift+Enter for a new line, or `"mod+enter"`, with Enter for a new line. Without it, Enter always starts a new line.
     */
    submitShortcut?: "enter" | "mod+enter";
};
/** Native attributes the field's state attributes follow. */
type ControlProps = {
    /** Disables the field. */
    disabled?: boolean;
    /** Makes the field read-only. */
    readOnly?: boolean;
    /** Makes the field required. */
    required?: boolean;
};
/**
 * The props the `root` slot of `input` takes.
 * @stable
 */
type InputProps = ControlProps;
/**
 * The props the `root` slot of `textarea` takes.
 * @stable
 */
type TextareaProps = ControlProps;
/**
 * What `render` functions and state-based class names of Input and Textarea receive.
 * @stable
 */
type InputState = {
    /** Whether the field holds any text. */
    filled: boolean;
    /** Whether the field is disabled. */
    disabled: boolean;
    /** Whether the field is read-only. */
    readOnly: boolean;
    /** Whether the field is required. */
    required: boolean;
};
/**
 * The state the `root` slot of `textarea` hands `render` functions and
 * state-based class names.
 * @stable
 */
type TextareaState = InputState;
declare const inputPrimitive: ((initialOptions: TextFieldOptions & {
    /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
    controller?: InputController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: InputOptions;
        state: {
            value: string;
            filled: boolean;
        };
        api: {
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
            internal: {
                control: () => TextControl | undefined;
                clearPress: (event?: Event) => boolean;
                bind(el: TextControl): () => void;
            };
        };
        slots: {
            root: import("../../index.js").SlotDefinition<{
                value: string;
                filled: boolean;
            }, {
                getValue: () => string;
                setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                focus: () => void | undefined;
                internal: {
                    control: () => TextControl | undefined;
                    clearPress: (event?: Event) => boolean;
                    bind(el: TextControl): () => void;
                };
            }, NoInfer<ControlProps> & import("../../index.js").BaseSlotProps, NoInfer<InputState>>;
        };
    };
    name: string;
    id: string;
    get: () => {
        value: string;
        filled: boolean;
    };
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        getValue: () => string;
        setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        focus: () => void | undefined;
        internal: {
            control: () => TextControl | undefined;
            clearPress: (event?: Event) => boolean;
            bind(el: TextControl): () => void;
        };
    };
    part: <S extends "root">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            value: string;
            filled: boolean;
        }, {
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
            internal: {
                control: () => TextControl | undefined;
                clearPress: (event?: Event) => boolean;
                bind(el: TextControl): () => void;
            };
        }, NoInfer<ControlProps> & import("../../index.js").BaseSlotProps, NoInfer<InputState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<{
        value: string;
        filled: boolean;
    }, {
        getValue: () => string;
        setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        focus: () => void | undefined;
        internal: {
            control: () => TextControl | undefined;
            clearPress: (event?: Event) => boolean;
            bind(el: TextControl): () => void;
        };
    }, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            value: string;
            filled: boolean;
        }, {
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
            internal: {
                control: () => TextControl | undefined;
                clearPress: (event?: Event) => boolean;
                bind(el: TextControl): () => void;
            };
        }, NoInfer<ControlProps> & import("../../index.js").BaseSlotProps, NoInfer<InputState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        getValue: () => string;
        setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        focus: () => void | undefined;
        internal: {
            control: () => TextControl | undefined;
            clearPress: (event?: Event) => boolean;
            bind(el: TextControl): () => void;
        };
    }>) => void;
    preview(next: TextFieldOptions & {
        /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
        controller?: InputController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): {
        value: string;
        filled: boolean;
    } | undefined;
    readonly derives: boolean;
    view<T>(state: {
        value: string;
        filled: boolean;
    }, read: () => T, around?: Record<string, object>): T;
    setOptions(next: TextFieldOptions & {
        /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
        controller?: InputController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: TextFieldOptions & {
        /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
        controller?: InputController;
    } & PrimitiveOptions & {
        id: string;
    }) => {
        value: string;
        filled: boolean;
    };
    follow(current: () => TextFieldOptions & {
        /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
        controller?: InputController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: {
        value: string;
        filled: boolean;
    }, before?: InputOptions | undefined) => Partial<{
        value: string;
        filled: boolean;
    }> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<{
            value: string;
            filled: boolean;
        }, {
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
            internal: {
                control: () => TextControl | undefined;
                clearPress: (event?: Event) => boolean;
                bind(el: TextControl): () => void;
            };
        }, NoInfer<ControlProps> & import("../../index.js").BaseSlotProps, NoInfer<InputState>>;
    };
};
/**
 * The type of `input`.
 * @stable
 */
interface InputPrimitive extends Named<typeof inputPrimitive> {
}
/**
 * The input primitive, with the slots `root`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const input: InputPrimitive;
declare const textareaPrimitive: ((initialOptions: TextFieldOptions & {
    /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
    controller?: InputController;
} & PrimitiveOptions & {
    /**
     * Grows and shrinks with the text. Bound it with CSS `min-height` and
     * `max-height`; past the maximum, it scrolls.
     * @defaultValue false
     */
    autoResize?: boolean;
    /**
     * Runs on the submit shortcut, unless an input method is composing. Without it, the shortcut submits the form the textarea is in. With neither, the key is left alone, so Enter adds a line.
     */
    onSubmit?: (value: string, details: TextareaSubmitDetails) => void;
    /**
     * Which keys submit: `"enter"`, with Shift+Enter for a new line, or `"mod+enter"`, with Enter for a new line. Without it, Enter always starts a new line.
     */
    submitShortcut?: "enter" | "mod+enter";
} & {
    id: string;
}) => {
    types: {
        options: TextareaOptions;
        state: {
            autoResize: boolean;
            value: string;
            filled: boolean;
        };
        api: {
            internal: {
                submitKey: (event: KeyboardEvent) => void;
                control: () => TextControl | undefined;
                clearPress: (event?: Event) => boolean;
                bind(el: TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        };
        slots: {
            root: import("../../index.js").SlotDefinition<{
                autoResize: boolean;
                value: string;
                filled: boolean;
            }, {
                internal: {
                    submitKey: (event: KeyboardEvent) => void;
                    control: () => TextControl | undefined;
                    clearPress: (event?: Event) => boolean;
                    bind(el: TextControl): () => void;
                };
                getValue: () => string;
                setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                focus: () => void | undefined;
            }, NoInfer<ControlProps> & import("../../index.js").BaseSlotProps, NoInfer<InputState>>;
        };
    };
    name: string;
    id: string;
    get: () => {
        autoResize: boolean;
        value: string;
        filled: boolean;
    };
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        internal: {
            submitKey: (event: KeyboardEvent) => void;
            control: () => TextControl | undefined;
            clearPress: (event?: Event) => boolean;
            bind(el: TextControl): () => void;
        };
        getValue: () => string;
        setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        focus: () => void | undefined;
    };
    part: <S extends "root">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            autoResize: boolean;
            value: string;
            filled: boolean;
        }, {
            internal: {
                submitKey: (event: KeyboardEvent) => void;
                control: () => TextControl | undefined;
                clearPress: (event?: Event) => boolean;
                bind(el: TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, NoInfer<ControlProps> & import("../../index.js").BaseSlotProps, NoInfer<InputState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<{
        autoResize: boolean;
        value: string;
        filled: boolean;
    }, {
        internal: {
            submitKey: (event: KeyboardEvent) => void;
            control: () => TextControl | undefined;
            clearPress: (event?: Event) => boolean;
            bind(el: TextControl): () => void;
        };
        getValue: () => string;
        setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        focus: () => void | undefined;
    }, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            autoResize: boolean;
            value: string;
            filled: boolean;
        }, {
            internal: {
                submitKey: (event: KeyboardEvent) => void;
                control: () => TextControl | undefined;
                clearPress: (event?: Event) => boolean;
                bind(el: TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, NoInfer<ControlProps> & import("../../index.js").BaseSlotProps, NoInfer<InputState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        internal: {
            submitKey: (event: KeyboardEvent) => void;
            control: () => TextControl | undefined;
            clearPress: (event?: Event) => boolean;
            bind(el: TextControl): () => void;
        };
        getValue: () => string;
        setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        focus: () => void | undefined;
    }>) => void;
    preview(next: TextFieldOptions & {
        /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
        controller?: InputController;
    } & PrimitiveOptions & {
        /**
         * Grows and shrinks with the text. Bound it with CSS `min-height` and
         * `max-height`; past the maximum, it scrolls.
         * @defaultValue false
         */
        autoResize?: boolean;
        /**
         * Runs on the submit shortcut, unless an input method is composing. Without it, the shortcut submits the form the textarea is in. With neither, the key is left alone, so Enter adds a line.
         */
        onSubmit?: (value: string, details: TextareaSubmitDetails) => void;
        /**
         * Which keys submit: `"enter"`, with Shift+Enter for a new line, or `"mod+enter"`, with Enter for a new line. Without it, Enter always starts a new line.
         */
        submitShortcut?: "enter" | "mod+enter";
    } & {
        id: string;
    }, rendering?: boolean): {
        autoResize: boolean;
        value: string;
        filled: boolean;
    } | undefined;
    readonly derives: boolean;
    view<T>(state: {
        autoResize: boolean;
        value: string;
        filled: boolean;
    }, read: () => T, around?: Record<string, object>): T;
    setOptions(next: TextFieldOptions & {
        /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
        controller?: InputController;
    } & PrimitiveOptions & {
        /**
         * Grows and shrinks with the text. Bound it with CSS `min-height` and
         * `max-height`; past the maximum, it scrolls.
         * @defaultValue false
         */
        autoResize?: boolean;
        /**
         * Runs on the submit shortcut, unless an input method is composing. Without it, the shortcut submits the form the textarea is in. With neither, the key is left alone, so Enter adds a line.
         */
        onSubmit?: (value: string, details: TextareaSubmitDetails) => void;
        /**
         * Which keys submit: `"enter"`, with Shift+Enter for a new line, or `"mod+enter"`, with Enter for a new line. Without it, Enter always starts a new line.
         */
        submitShortcut?: "enter" | "mod+enter";
    } & {
        id: string;
    }): void;
    startState: (next: TextFieldOptions & {
        /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
        controller?: InputController;
    } & PrimitiveOptions & {
        /**
         * Grows and shrinks with the text. Bound it with CSS `min-height` and
         * `max-height`; past the maximum, it scrolls.
         * @defaultValue false
         */
        autoResize?: boolean;
        /**
         * Runs on the submit shortcut, unless an input method is composing. Without it, the shortcut submits the form the textarea is in. With neither, the key is left alone, so Enter adds a line.
         */
        onSubmit?: (value: string, details: TextareaSubmitDetails) => void;
        /**
         * Which keys submit: `"enter"`, with Shift+Enter for a new line, or `"mod+enter"`, with Enter for a new line. Without it, Enter always starts a new line.
         */
        submitShortcut?: "enter" | "mod+enter";
    } & {
        id: string;
    }) => {
        autoResize: boolean;
        value: string;
        filled: boolean;
    };
    follow(current: () => TextFieldOptions & {
        /** Reads and writes the field from anywhere. Create one with `createInputController()`. */
        controller?: InputController;
    } & PrimitiveOptions & {
        /**
         * Grows and shrinks with the text. Bound it with CSS `min-height` and
         * `max-height`; past the maximum, it scrolls.
         * @defaultValue false
         */
        autoResize?: boolean;
        /**
         * Runs on the submit shortcut, unless an input method is composing. Without it, the shortcut submits the form the textarea is in. With neither, the key is left alone, so Enter adds a line.
         */
        onSubmit?: (value: string, details: TextareaSubmitDetails) => void;
        /**
         * Which keys submit: `"enter"`, with Shift+Enter for a new line, or `"mod+enter"`, with Enter for a new line. Without it, Enter always starts a new line.
         */
        submitShortcut?: "enter" | "mod+enter";
    } & {
        id: string;
    }): (state?: {
        autoResize: boolean;
        value: string;
        filled: boolean;
    }, before?: TextareaOptions | undefined) => Partial<{
        autoResize: boolean;
        value: string;
        filled: boolean;
    }> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<{
            autoResize: boolean;
            value: string;
            filled: boolean;
        }, {
            internal: {
                submitKey: (event: KeyboardEvent) => void;
                control: () => TextControl | undefined;
                clearPress: (event?: Event) => boolean;
                bind(el: TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, NoInfer<ControlProps> & import("../../index.js").BaseSlotProps, NoInfer<InputState>>;
    };
};
/**
 * The type of `textarea`.
 * @stable
 */
interface TextareaPrimitive extends Named<typeof textareaPrimitive> {
}
/**
 * The textarea primitive, with the slots `root`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const textarea: TextareaPrimitive;
/**
 * What `render` functions and state-based class names of InputGroup and InputClear receive.
 * @stable
 */
type InputGroupState = {
    /** Whether the field in the group holds any text. */
    filled: boolean;
    /** Whether the field in the group is disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether the field in the group is read-only. */
    readOnly: boolean;
};
/**
 * The options `inputGroup` takes. A component takes them as props on its root.
 * @stable
 */
type InputGroupOptions = PrimitiveOptions;
declare const inputGroupPrimitive: ((initialOptions: PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: PrimitiveOptions;
        state: {
            filled: boolean;
            disabled: boolean;
            readOnly: boolean;
        };
        api: {
            control: () => TextControl | undefined;
            clear: (event?: Event) => void;
            internal: {
                update: (state: InputGroupState) => void;
                escapeKey(event: KeyboardEvent): void;
            };
        };
        slots: {
            group: import("../../index.js").SlotDefinition<{
                filled: boolean;
                disabled: boolean;
                readOnly: boolean;
            }, {
                control: () => TextControl | undefined;
                clear: (event?: Event) => void;
                internal: {
                    update: (state: InputGroupState) => void;
                    escapeKey(event: KeyboardEvent): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<InputGroupState>>;
            clear: import("../../index.js").SlotDefinition<{
                filled: boolean;
                disabled: boolean;
                readOnly: boolean;
            }, {
                control: () => TextControl | undefined;
                clear: (event?: Event) => void;
                internal: {
                    update: (state: InputGroupState) => void;
                    escapeKey(event: KeyboardEvent): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<InputGroupState>>;
        };
    };
    name: string;
    id: string;
    get: () => {
        filled: boolean;
        disabled: boolean;
        readOnly: boolean;
    };
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        control: () => TextControl | undefined;
        clear: (event?: Event) => void;
        internal: {
            update: (state: InputGroupState) => void;
            escapeKey(event: KeyboardEvent): void;
        };
    };
    part: <S extends "group" | "clear">(slot: S, props?: import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<{
            filled: boolean;
            disabled: boolean;
            readOnly: boolean;
        }, {
            control: () => TextControl | undefined;
            clear: (event?: Event) => void;
            internal: {
                update: (state: InputGroupState) => void;
                escapeKey(event: KeyboardEvent): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<InputGroupState>>;
        clear: import("../../index.js").SlotDefinition<{
            filled: boolean;
            disabled: boolean;
            readOnly: boolean;
        }, {
            control: () => TextControl | undefined;
            clear: (event?: Event) => void;
            internal: {
                update: (state: InputGroupState) => void;
                escapeKey(event: KeyboardEvent): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<InputGroupState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<{
        filled: boolean;
        disabled: boolean;
        readOnly: boolean;
    }, {
        control: () => TextControl | undefined;
        clear: (event?: Event) => void;
        internal: {
            update: (state: InputGroupState) => void;
            escapeKey(event: KeyboardEvent): void;
        };
    }, import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<{
            filled: boolean;
            disabled: boolean;
            readOnly: boolean;
        }, {
            control: () => TextControl | undefined;
            clear: (event?: Event) => void;
            internal: {
                update: (state: InputGroupState) => void;
                escapeKey(event: KeyboardEvent): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<InputGroupState>>;
        clear: import("../../index.js").SlotDefinition<{
            filled: boolean;
            disabled: boolean;
            readOnly: boolean;
        }, {
            control: () => TextControl | undefined;
            clear: (event?: Event) => void;
            internal: {
                update: (state: InputGroupState) => void;
                escapeKey(event: KeyboardEvent): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<InputGroupState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        control: () => TextControl | undefined;
        clear: (event?: Event) => void;
        internal: {
            update: (state: InputGroupState) => void;
            escapeKey(event: KeyboardEvent): void;
        };
    }>) => void;
    preview(next: PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): {
        filled: boolean;
        disabled: boolean;
        readOnly: boolean;
    } | undefined;
    readonly derives: boolean;
    view<T>(state: {
        filled: boolean;
        disabled: boolean;
        readOnly: boolean;
    }, read: () => T, around?: Record<string, object>): T;
    setOptions(next: PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: PrimitiveOptions & {
        id: string;
    }) => {
        filled: boolean;
        disabled: boolean;
        readOnly: boolean;
    };
    follow(current: () => PrimitiveOptions & {
        id: string;
    }): (state?: {
        filled: boolean;
        disabled: boolean;
        readOnly: boolean;
    }, before?: PrimitiveOptions | undefined) => Partial<{
        filled: boolean;
        disabled: boolean;
        readOnly: boolean;
    }> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        group: import("../../index.js").SlotDefinition<{
            filled: boolean;
            disabled: boolean;
            readOnly: boolean;
        }, {
            control: () => TextControl | undefined;
            clear: (event?: Event) => void;
            internal: {
                update: (state: InputGroupState) => void;
                escapeKey(event: KeyboardEvent): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<InputGroupState>>;
        clear: import("../../index.js").SlotDefinition<{
            filled: boolean;
            disabled: boolean;
            readOnly: boolean;
        }, {
            control: () => TextControl | undefined;
            clear: (event?: Event) => void;
            internal: {
                update: (state: InputGroupState) => void;
                escapeKey(event: KeyboardEvent): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<InputGroupState>>;
    };
};
/**
 * The type of `inputGroup`.
 * @stable
 */
interface InputGroupPrimitive extends Named<typeof inputGroupPrimitive> {
}
/**
 * The input group primitive, with the slots `group`, `clear`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const inputGroup: InputGroupPrimitive;
export { createInputController, input, type InputController, inputGroup, type InputGroupOptions, type InputGroupPrimitive, type InputGroupState, type InputOptions, type InputPrimitive, type InputProps, type InputState, textarea, type TextareaOptions, type TextareaPrimitive, type TextareaProps, type TextareaState, type TextareaSubmitDetails, };
export type { InputValueChangeReason } from "../../foundation/forms/text-field.js";

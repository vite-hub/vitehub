import { type ButtonElement } from "../../foundation/platform/button.js";
import type { ChangeDetails, ChangeOptions } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
import { type InputValueChangeReason, type TextFieldOptions, type TextState } from "../../foundation/forms/text-field.js";
/**
 * Why a password input's password wants to be shown or hidden.
 * @stable
 */
type PasswordInputVisibleChangeReason = "toggle-press" | "form-submit" | "reset" | "page-hide" | "imperative";
/**
 * Reads, writes, shows and hides a password input from anywhere. Pass it as the `controller` option.
 * @stable
 */
declare function createPasswordInputController(): {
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
    /** Whether the password is shown. */
    isVisible: () => boolean;
    /** Shows or hides the password. Returns false when canceled. */
    setVisible: (visible: boolean, options?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
    /** Shows the password if it's hidden, and hides it if it's shown. Returns false when canceled. */
    toggleVisible: (options?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
    /** Moves focus to the field. */
    focus: () => void;
};
/**
 * A controller from `createPasswordInputController()`. Pass it as the
 * `controller` option.
 * @stable
 */
type PasswordInputController = ReturnType<typeof createPasswordInputController>;
/**
 * The options `passwordInput` takes. A component takes them as props on its
 * root.
 * @stable
 */
type PasswordInputOptions = TextFieldOptions & {
    /** Whether the password is shown. Pass it to control it. */
    visible?: boolean;
    /**
     * Whether the password is shown at first, when uncontrolled.
     * @defaultValue false
     */
    defaultVisible?: boolean;
    /**
     * Runs when the password wants to be shown or hidden: the toggle
     * (`"toggle-press"`), submitting or resetting its form (`"form-submit"`,
     * `"reset"`), the page being hidden (`"page-hide"`) or a controller
     * (`"imperative"`). `details.cancel()` keeps it as it was; the field is a
     * password field while the browser reads a submitted form either way.
     */
    onVisibleChange?: (visible: boolean, details: ChangeDetails<PasswordInputVisibleChangeReason>) => void;
    /**
     * What the browser and password managers fill in: `"current-password"` for
     * signing in, `"new-password"` for signing up or changing it.
     * @defaultValue "current-password"
     */
    autoComplete?: "current-password" | "new-password" | "off" | (string & {});
    /** The name the password submits under. Inside a Field, the Field's name. */
    name?: string;
    /** The id of the form the field belongs to, when it isn't inside it. */
    form?: string;
    /** Whether a password is required to submit the form. */
    required?: boolean;
    /** Disables the field and the toggle. Inside a Field or a disabled `<fieldset>`, they follow it. */
    disabled?: boolean;
    /** Makes the field read-only. The toggle still shows and hides it. */
    readOnly?: boolean;
    /** Reads, writes, shows and hides it from anywhere. Create one with `createPasswordInputController()`. */
    controller?: PasswordInputController;
} & PrimitiveOptions;
/** What adapters pass on top: the id the field already has, like in web component markup. */
type PasswordInputInternalOptions = PasswordInputOptions & {
    controlId?: string;
};
/**
 * What `render` functions and state-based class names of every Password Input part receive.
 * @stable
 */
type PasswordInputState = {
    /** Whether the password is shown. */
    visible: boolean;
    /** Whether Caps Lock is on while the field has focus. */
    capsLock: boolean;
    /** Whether the field holds any text. */
    filled: boolean;
    /** Whether the field is disabled, by itself, its Field or a `<fieldset>`. */
    disabled: boolean;
    /** Whether the field is read-only. */
    readOnly: boolean;
    /** Whether a form won't submit while the field is empty. */
    required: boolean;
};
type State = TextState & {
    visible: boolean;
    capsLock: boolean;
    disabled: boolean;
    formDisabled: boolean;
    controlDisabled: boolean;
    readOnly: boolean;
    required: boolean;
    name: string | undefined;
    form: string | undefined;
    autoComplete: string;
    controlId: string | null;
    toggleElement: ButtonElement;
};
declare const passwordInputPrimitive: ((initialOptions: TextFieldOptions & {
    /** Whether the password is shown. Pass it to control it. */
    visible?: boolean;
    /**
     * Whether the password is shown at first, when uncontrolled.
     * @defaultValue false
     */
    defaultVisible?: boolean;
    /**
     * Runs when the password wants to be shown or hidden: the toggle
     * (`"toggle-press"`), submitting or resetting its form (`"form-submit"`,
     * `"reset"`), the page being hidden (`"page-hide"`) or a controller
     * (`"imperative"`). `details.cancel()` keeps it as it was; the field is a
     * password field while the browser reads a submitted form either way.
     */
    onVisibleChange?: (visible: boolean, details: ChangeDetails<PasswordInputVisibleChangeReason>) => void;
    /**
     * What the browser and password managers fill in: `"current-password"` for
     * signing in, `"new-password"` for signing up or changing it.
     * @defaultValue "current-password"
     */
    autoComplete?: "current-password" | "new-password" | "off" | (string & {});
    /** The name the password submits under. Inside a Field, the Field's name. */
    name?: string;
    /** The id of the form the field belongs to, when it isn't inside it. */
    form?: string;
    /** Whether a password is required to submit the form. */
    required?: boolean;
    /** Disables the field and the toggle. Inside a Field or a disabled `<fieldset>`, they follow it. */
    disabled?: boolean;
    /** Makes the field read-only. The toggle still shows and hides it. */
    readOnly?: boolean;
    /** Reads, writes, shows and hides it from anywhere. Create one with `createPasswordInputController()`. */
    controller?: PasswordInputController;
} & PrimitiveOptions & {
    controlId?: string;
} & {
    id: string;
}) => {
    types: {
        options: PasswordInputInternalOptions;
        state: State;
        api: {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        };
        slots: {
            root: import("../../index.js").SlotDefinition<State, {
                isVisible: () => boolean;
                setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
                toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
                internal: {
                    control: () => HTMLInputElement | undefined;
                    togglePress(event: Event | undefined): void;
                    capsLock(event: KeyboardEvent | MouseEvent): void;
                    blurred(el: HTMLInputElement | null): void;
                    bindControl(el: HTMLInputElement): () => void;
                    clearPress: (event?: Event) => boolean;
                    bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
                };
                getValue: () => string;
                setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                focus: () => void | undefined;
            }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
            control: import("../../index.js").SlotDefinition<State, {
                isVisible: () => boolean;
                setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
                toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
                internal: {
                    control: () => HTMLInputElement | undefined;
                    togglePress(event: Event | undefined): void;
                    capsLock(event: KeyboardEvent | MouseEvent): void;
                    blurred(el: HTMLInputElement | null): void;
                    bindControl(el: HTMLInputElement): () => void;
                    clearPress: (event?: Event) => boolean;
                    bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
                };
                getValue: () => string;
                setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                focus: () => void | undefined;
            }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
            toggle: import("../../index.js").SlotDefinition<State, {
                isVisible: () => boolean;
                setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
                toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
                internal: {
                    control: () => HTMLInputElement | undefined;
                    togglePress(event: Event | undefined): void;
                    capsLock(event: KeyboardEvent | MouseEvent): void;
                    blurred(el: HTMLInputElement | null): void;
                    bindControl(el: HTMLInputElement): () => void;
                    clearPress: (event?: Event) => boolean;
                    bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
                };
                getValue: () => string;
                setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
                focus: () => void | undefined;
            }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        isVisible: () => boolean;
        setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
        toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
        internal: {
            control: () => HTMLInputElement | undefined;
            togglePress(event: Event | undefined): void;
            capsLock(event: KeyboardEvent | MouseEvent): void;
            blurred(el: HTMLInputElement | null): void;
            bindControl(el: HTMLInputElement): () => void;
            clearPress: (event?: Event) => boolean;
            bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
        };
        getValue: () => string;
        setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        focus: () => void | undefined;
    };
    part: <S extends "toggle" | "root" | "control">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
        control: import("../../index.js").SlotDefinition<State, {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
        toggle: import("../../index.js").SlotDefinition<State, {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, {
        isVisible: () => boolean;
        setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
        toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
        internal: {
            control: () => HTMLInputElement | undefined;
            togglePress(event: Event | undefined): void;
            capsLock(event: KeyboardEvent | MouseEvent): void;
            blurred(el: HTMLInputElement | null): void;
            bindControl(el: HTMLInputElement): () => void;
            clearPress: (event?: Event) => boolean;
            bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
        };
        getValue: () => string;
        setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        focus: () => void | undefined;
    }, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
        control: import("../../index.js").SlotDefinition<State, {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
        toggle: import("../../index.js").SlotDefinition<State, {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        isVisible: () => boolean;
        setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
        toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
        internal: {
            control: () => HTMLInputElement | undefined;
            togglePress(event: Event | undefined): void;
            capsLock(event: KeyboardEvent | MouseEvent): void;
            blurred(el: HTMLInputElement | null): void;
            bindControl(el: HTMLInputElement): () => void;
            clearPress: (event?: Event) => boolean;
            bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
        };
        getValue: () => string;
        setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
        focus: () => void | undefined;
    }>) => void;
    preview(next: TextFieldOptions & {
        /** Whether the password is shown. Pass it to control it. */
        visible?: boolean;
        /**
         * Whether the password is shown at first, when uncontrolled.
         * @defaultValue false
         */
        defaultVisible?: boolean;
        /**
         * Runs when the password wants to be shown or hidden: the toggle
         * (`"toggle-press"`), submitting or resetting its form (`"form-submit"`,
         * `"reset"`), the page being hidden (`"page-hide"`) or a controller
         * (`"imperative"`). `details.cancel()` keeps it as it was; the field is a
         * password field while the browser reads a submitted form either way.
         */
        onVisibleChange?: (visible: boolean, details: ChangeDetails<PasswordInputVisibleChangeReason>) => void;
        /**
         * What the browser and password managers fill in: `"current-password"` for
         * signing in, `"new-password"` for signing up or changing it.
         * @defaultValue "current-password"
         */
        autoComplete?: "current-password" | "new-password" | "off" | (string & {});
        /** The name the password submits under. Inside a Field, the Field's name. */
        name?: string;
        /** The id of the form the field belongs to, when it isn't inside it. */
        form?: string;
        /** Whether a password is required to submit the form. */
        required?: boolean;
        /** Disables the field and the toggle. Inside a Field or a disabled `<fieldset>`, they follow it. */
        disabled?: boolean;
        /** Makes the field read-only. The toggle still shows and hides it. */
        readOnly?: boolean;
        /** Reads, writes, shows and hides it from anywhere. Create one with `createPasswordInputController()`. */
        controller?: PasswordInputController;
    } & PrimitiveOptions & {
        controlId?: string;
    } & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: TextFieldOptions & {
        /** Whether the password is shown. Pass it to control it. */
        visible?: boolean;
        /**
         * Whether the password is shown at first, when uncontrolled.
         * @defaultValue false
         */
        defaultVisible?: boolean;
        /**
         * Runs when the password wants to be shown or hidden: the toggle
         * (`"toggle-press"`), submitting or resetting its form (`"form-submit"`,
         * `"reset"`), the page being hidden (`"page-hide"`) or a controller
         * (`"imperative"`). `details.cancel()` keeps it as it was; the field is a
         * password field while the browser reads a submitted form either way.
         */
        onVisibleChange?: (visible: boolean, details: ChangeDetails<PasswordInputVisibleChangeReason>) => void;
        /**
         * What the browser and password managers fill in: `"current-password"` for
         * signing in, `"new-password"` for signing up or changing it.
         * @defaultValue "current-password"
         */
        autoComplete?: "current-password" | "new-password" | "off" | (string & {});
        /** The name the password submits under. Inside a Field, the Field's name. */
        name?: string;
        /** The id of the form the field belongs to, when it isn't inside it. */
        form?: string;
        /** Whether a password is required to submit the form. */
        required?: boolean;
        /** Disables the field and the toggle. Inside a Field or a disabled `<fieldset>`, they follow it. */
        disabled?: boolean;
        /** Makes the field read-only. The toggle still shows and hides it. */
        readOnly?: boolean;
        /** Reads, writes, shows and hides it from anywhere. Create one with `createPasswordInputController()`. */
        controller?: PasswordInputController;
    } & PrimitiveOptions & {
        controlId?: string;
    } & {
        id: string;
    }): void;
    startState: (next: TextFieldOptions & {
        /** Whether the password is shown. Pass it to control it. */
        visible?: boolean;
        /**
         * Whether the password is shown at first, when uncontrolled.
         * @defaultValue false
         */
        defaultVisible?: boolean;
        /**
         * Runs when the password wants to be shown or hidden: the toggle
         * (`"toggle-press"`), submitting or resetting its form (`"form-submit"`,
         * `"reset"`), the page being hidden (`"page-hide"`) or a controller
         * (`"imperative"`). `details.cancel()` keeps it as it was; the field is a
         * password field while the browser reads a submitted form either way.
         */
        onVisibleChange?: (visible: boolean, details: ChangeDetails<PasswordInputVisibleChangeReason>) => void;
        /**
         * What the browser and password managers fill in: `"current-password"` for
         * signing in, `"new-password"` for signing up or changing it.
         * @defaultValue "current-password"
         */
        autoComplete?: "current-password" | "new-password" | "off" | (string & {});
        /** The name the password submits under. Inside a Field, the Field's name. */
        name?: string;
        /** The id of the form the field belongs to, when it isn't inside it. */
        form?: string;
        /** Whether a password is required to submit the form. */
        required?: boolean;
        /** Disables the field and the toggle. Inside a Field or a disabled `<fieldset>`, they follow it. */
        disabled?: boolean;
        /** Makes the field read-only. The toggle still shows and hides it. */
        readOnly?: boolean;
        /** Reads, writes, shows and hides it from anywhere. Create one with `createPasswordInputController()`. */
        controller?: PasswordInputController;
    } & PrimitiveOptions & {
        controlId?: string;
    } & {
        id: string;
    }) => State;
    follow(current: () => TextFieldOptions & {
        /** Whether the password is shown. Pass it to control it. */
        visible?: boolean;
        /**
         * Whether the password is shown at first, when uncontrolled.
         * @defaultValue false
         */
        defaultVisible?: boolean;
        /**
         * Runs when the password wants to be shown or hidden: the toggle
         * (`"toggle-press"`), submitting or resetting its form (`"form-submit"`,
         * `"reset"`), the page being hidden (`"page-hide"`) or a controller
         * (`"imperative"`). `details.cancel()` keeps it as it was; the field is a
         * password field while the browser reads a submitted form either way.
         */
        onVisibleChange?: (visible: boolean, details: ChangeDetails<PasswordInputVisibleChangeReason>) => void;
        /**
         * What the browser and password managers fill in: `"current-password"` for
         * signing in, `"new-password"` for signing up or changing it.
         * @defaultValue "current-password"
         */
        autoComplete?: "current-password" | "new-password" | "off" | (string & {});
        /** The name the password submits under. Inside a Field, the Field's name. */
        name?: string;
        /** The id of the form the field belongs to, when it isn't inside it. */
        form?: string;
        /** Whether a password is required to submit the form. */
        required?: boolean;
        /** Disables the field and the toggle. Inside a Field or a disabled `<fieldset>`, they follow it. */
        disabled?: boolean;
        /** Makes the field read-only. The toggle still shows and hides it. */
        readOnly?: boolean;
        /** Reads, writes, shows and hides it from anywhere. Create one with `createPasswordInputController()`. */
        controller?: PasswordInputController;
    } & PrimitiveOptions & {
        controlId?: string;
    } & {
        id: string;
    }): (state?: State, before?: PasswordInputInternalOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
        control: import("../../index.js").SlotDefinition<State, {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
        toggle: import("../../index.js").SlotDefinition<State, {
            isVisible: () => boolean;
            setVisible: (visible: boolean, { reason, event }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            toggleVisible: ({ reason, event, }?: ChangeOptions<PasswordInputVisibleChangeReason>) => boolean;
            internal: {
                control: () => HTMLInputElement | undefined;
                togglePress(event: Event | undefined): void;
                capsLock(event: KeyboardEvent | MouseEvent): void;
                blurred(el: HTMLInputElement | null): void;
                bindControl(el: HTMLInputElement): () => void;
                clearPress: (event?: Event) => boolean;
                bind(el: import("../../foundation/forms/index.js").TextControl): () => void;
            };
            getValue: () => string;
            setValue: (value: string, { reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            clear: ({ reason, event, }?: ChangeOptions<InputValueChangeReason>) => boolean;
            focus: () => void | undefined;
        }, import("../../index.js").BaseSlotProps, NoInfer<PasswordInputState>>;
    };
};
/**
 * The type of `passwordInput`.
 * @stable
 */
interface PasswordInputPrimitive extends Named<typeof passwordInputPrimitive> {
}
/**
 * The password input primitive, with the slots `root`, `control`, `toggle`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const passwordInput: PasswordInputPrimitive;
export { createPasswordInputController, passwordInput, type PasswordInputController, type PasswordInputOptions, type PasswordInputPrimitive, type PasswordInputState, type PasswordInputVisibleChangeReason, };
export type { InputValueChangeReason } from "../../foundation/forms/text-field.js";

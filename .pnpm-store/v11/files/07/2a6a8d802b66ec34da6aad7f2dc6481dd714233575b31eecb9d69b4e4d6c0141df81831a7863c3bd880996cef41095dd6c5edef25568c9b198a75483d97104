import { type State } from "./number-input-api.js";
import type { ChangeDetails, ChangeOptions, CommitDetails } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Why a number input's value wants to change.
 * @stable
 */
type NumberInputValueChangeReason = "input-change" | "input-commit" | "step-key" | "increment-press" | "decrement-press" | "wheel" | "scrub" | "reset" | "restore" | "imperative";
/**
 * Options for every write method on a controller.
 * @stable
 */
type NumberInputChangeOptions = ChangeOptions<NumberInputValueChangeReason>;
/**
 * Steps and inspects a number input from outside it. Pass it as the `controller` option.
 * @stable
 */
declare function createNumberInputController(): {
    /** The value, or null when the field is empty. */
    getValue: () => number | null;
    /** Sets the value, as a user would. It's clamped and snapped to the step. */
    setValue: (value: number | null, options?: NumberInputChangeOptions) => boolean;
    /** Steps the value up, by `largeStep` with `{ large: true }`. */
    increment: (options?: NumberInputChangeOptions & {
        large?: boolean;
    }) => boolean;
    /** Steps the value down, by `largeStep` with `{ large: true }`. */
    decrement: (options?: NumberInputChangeOptions & {
        large?: boolean;
    }) => boolean;
    /** Moves focus to the input. */
    focus: () => void;
};
/**
 * A controller from `createNumberInputController()`. Pass it as the
 * `controller` option.
 * @stable
 */
type NumberInputController = ReturnType<typeof createNumberInputController>;
/**
 * The options `numberInput` takes. A component takes them as props on its
 * root.
 * @stable
 */
type NumberInputOptions = {
    /** The value, or null for an empty field. Pass it to control the field. */
    value?: number | null;
    /**
     * The value at first, when uncontrolled. A form reset returns to it.
     * @defaultValue null
     */
    defaultValue?: number | null;
    /** Runs when the value changes: as a typed number becomes valid, and on every step. `details.cancel()` stops it. */
    onValueChange?: (value: number | null, details: ChangeDetails<NumberInputValueChangeReason>) => void;
    /** Runs once an interaction that changed the value ends: typing is committed, a key or a button is released, or a scrub ends. For saving. */
    onValueCommit?: (value: number | null, details: CommitDetails<NumberInputValueChangeReason>) => void;
    /** The lowest value. Typed values below it are raised to it when committed. */
    min?: number;
    /** The highest value. Typed values above it are lowered to it when committed. */
    max?: number;
    /**
     * How far one step moves. Committed values snap to steps from `min`, or from 0 without one.
     * @defaultValue 1, or the smallest percent a percent format shows, like 0.01
     */
    step?: number;
    /**
     * How far Page Up, Page Down, and Shift with an arrow key, a button, the wheel or a scrub move.
     * @defaultValue 10 steps
     */
    largeStep?: number;
    /**
     * How far Alt (Option on a Mac) with an arrow key, the wheel or a scrub moves, for fine changes.
     * Values it reaches snap to it rather than to `step`.
     * @defaultValue a tenth of a step
     */
    smallStep?: number;
    /**
     * How the value shows: `Intl.NumberFormat` options, like `{ style: "currency", currency: "USD" }`.
     * Typing accepts the same format in the locale, and percents are fractions: 50% is 0.5.
     */
    format?: Intl.NumberFormatOptions;
    /**
     * The locale for formatting and reading typed numbers. Defaults to the
     * page's `lang`, or the browser's language without one, once the page is
     * interactive. Server markup uses English until then, so it never disagrees
     * with the client.
     */
    locale?: string;
    /**
     * Lets the mouse wheel step the value while the input has focus.
     * @defaultValue false
     */
    wheel?: boolean;
    /** Disables it like a native control: it can't be focused or changed, and isn't submitted. */
    disabled?: boolean;
    /** Keeps it focusable and submitted, but stops changes. */
    readOnly?: boolean;
    /** Blocks form submission while it's empty, with the browser's own message. */
    required?: boolean;
    /** The name it submits under. The number is submitted as is, like `1234.5`, never formatted. */
    name?: string;
    /** The id of a form to belong to, when it isn't inside that form. */
    form?: string;
    /** Steps it from anywhere. Create one with `createNumberInputController()`. */
    controller?: NumberInputController;
} & PrimitiveOptions;
/** What adapters pass on top: the id the field around it gives its control. */
type NumberInputInternalOptions = NumberInputOptions & {
    controlId?: string;
};
/**
 * The props the `scrub-area` slot of `numberInput` takes.
 * @stable
 */
type NumberInputScrubAreaProps = {
    /**
     * Which way to drag: right and up increase.
     * @defaultValue "horizontal"
     */
    orientation?: "horizontal" | "vertical";
    /**
     * How far the pointer moves for one step, in CSS pixels.
     * @defaultValue 2
     */
    pixelsPerStep?: number;
    /**
     * Connects a scrub area outside the number input, like an icon in a toolbar,
     * to the number input with this controller. Inside it, it connects on its own.
     * Web components use `for="<number input id>"` instead.
     */
    controller?: NumberInputController;
};
/**
 * The props the `increment` and `decrement` slots of `numberInput` take.
 * @stable
 */
type NumberInputButtonProps = {
    /** Turns off this button alone. Pressing, clicking or holding it doesn't step. */
    disabled?: boolean;
};
/**
 * The state the `root` slot of `numberInput` hands `render` functions and
 * state-based class names.
 * @stable
 */
type NumberInputState = {
    /** The value, or null when empty. */
    value: number | null;
    /** Whether it's disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether it's read-only: it stays focusable and submitted, but typing, steps and scrubs don't change it. */
    readOnly: boolean;
    /** Whether a form won't submit while it's empty. */
    required: boolean;
    /** Whether a scrub is moving the value. */
    scrubbing: boolean;
};
/**
 * The state the `increment` and `decrement` slots of `numberInput` hand
 * `render` functions and state-based class names.
 * @stable
 */
type NumberInputButtonState = NumberInputState & {
    /** Whether the button can't step, because it or the field is disabled, the field is read-only, or the value is at its bound. */
    disabled: boolean;
    /** Whether the value is at the bound this button steps toward, like the maximum for the increment. */
    atBound: boolean;
};
declare const numberInputPrimitive: ((initialOptions: {
    /** The value, or null for an empty field. Pass it to control the field. */
    value?: number | null;
    /**
     * The value at first, when uncontrolled. A form reset returns to it.
     * @defaultValue null
     */
    defaultValue?: number | null;
    /** Runs when the value changes: as a typed number becomes valid, and on every step. `details.cancel()` stops it. */
    onValueChange?: (value: number | null, details: ChangeDetails<NumberInputValueChangeReason>) => void;
    /** Runs once an interaction that changed the value ends: typing is committed, a key or a button is released, or a scrub ends. For saving. */
    onValueCommit?: (value: number | null, details: CommitDetails<NumberInputValueChangeReason>) => void;
    /** The lowest value. Typed values below it are raised to it when committed. */
    min?: number;
    /** The highest value. Typed values above it are lowered to it when committed. */
    max?: number;
    /**
     * How far one step moves. Committed values snap to steps from `min`, or from 0 without one.
     * @defaultValue 1, or the smallest percent a percent format shows, like 0.01
     */
    step?: number;
    /**
     * How far Page Up, Page Down, and Shift with an arrow key, a button, the wheel or a scrub move.
     * @defaultValue 10 steps
     */
    largeStep?: number;
    /**
     * How far Alt (Option on a Mac) with an arrow key, the wheel or a scrub moves, for fine changes.
     * Values it reaches snap to it rather than to `step`.
     * @defaultValue a tenth of a step
     */
    smallStep?: number;
    /**
     * How the value shows: `Intl.NumberFormat` options, like `{ style: "currency", currency: "USD" }`.
     * Typing accepts the same format in the locale, and percents are fractions: 50% is 0.5.
     */
    format?: Intl.NumberFormatOptions;
    /**
     * The locale for formatting and reading typed numbers. Defaults to the
     * page's `lang`, or the browser's language without one, once the page is
     * interactive. Server markup uses English until then, so it never disagrees
     * with the client.
     */
    locale?: string;
    /**
     * Lets the mouse wheel step the value while the input has focus.
     * @defaultValue false
     */
    wheel?: boolean;
    /** Disables it like a native control: it can't be focused or changed, and isn't submitted. */
    disabled?: boolean;
    /** Keeps it focusable and submitted, but stops changes. */
    readOnly?: boolean;
    /** Blocks form submission while it's empty, with the browser's own message. */
    required?: boolean;
    /** The name it submits under. The number is submitted as is, like `1234.5`, never formatted. */
    name?: string;
    /** The id of a form to belong to, when it isn't inside that form. */
    form?: string;
    /** Steps it from anywhere. Create one with `createNumberInputController()`. */
    controller?: NumberInputController;
} & PrimitiveOptions & {
    controlId?: string;
} & {
    id: string;
}) => {
    types: {
        options: NumberInputInternalOptions;
        state: State;
        api: import("./number-input-api.js").NumberInputApi;
        slots: {
            root: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
            group: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
            control: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
            increment: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<NumberInputButtonProps> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputButtonState>>;
            decrement: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<NumberInputButtonProps> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputButtonState>>;
            "scrub-area": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<Omit<NumberInputScrubAreaProps, "controller">> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
            "scrub-area-cursor": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
            "hidden-input": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, {}>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: import("./number-input-api.js").NumberInputApi;
    part: <S extends "group" | "root" | "control" | "hidden-input" | "increment" | "decrement" | "scrub-area" | "scrub-area-cursor">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        group: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        control: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        increment: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<NumberInputButtonProps> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputButtonState>>;
        decrement: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<NumberInputButtonProps> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputButtonState>>;
        "scrub-area": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<Omit<NumberInputScrubAreaProps, "controller">> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        "scrub-area-cursor": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        "hidden-input": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, {}>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        group: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        control: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        increment: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<NumberInputButtonProps> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputButtonState>>;
        decrement: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<NumberInputButtonProps> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputButtonState>>;
        "scrub-area": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<Omit<NumberInputScrubAreaProps, "controller">> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        "scrub-area-cursor": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        "hidden-input": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, {}>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<import("./number-input-api.js").NumberInputApi>) => void;
    preview(next: {
        /** The value, or null for an empty field. Pass it to control the field. */
        value?: number | null;
        /**
         * The value at first, when uncontrolled. A form reset returns to it.
         * @defaultValue null
         */
        defaultValue?: number | null;
        /** Runs when the value changes: as a typed number becomes valid, and on every step. `details.cancel()` stops it. */
        onValueChange?: (value: number | null, details: ChangeDetails<NumberInputValueChangeReason>) => void;
        /** Runs once an interaction that changed the value ends: typing is committed, a key or a button is released, or a scrub ends. For saving. */
        onValueCommit?: (value: number | null, details: CommitDetails<NumberInputValueChangeReason>) => void;
        /** The lowest value. Typed values below it are raised to it when committed. */
        min?: number;
        /** The highest value. Typed values above it are lowered to it when committed. */
        max?: number;
        /**
         * How far one step moves. Committed values snap to steps from `min`, or from 0 without one.
         * @defaultValue 1, or the smallest percent a percent format shows, like 0.01
         */
        step?: number;
        /**
         * How far Page Up, Page Down, and Shift with an arrow key, a button, the wheel or a scrub move.
         * @defaultValue 10 steps
         */
        largeStep?: number;
        /**
         * How far Alt (Option on a Mac) with an arrow key, the wheel or a scrub moves, for fine changes.
         * Values it reaches snap to it rather than to `step`.
         * @defaultValue a tenth of a step
         */
        smallStep?: number;
        /**
         * How the value shows: `Intl.NumberFormat` options, like `{ style: "currency", currency: "USD" }`.
         * Typing accepts the same format in the locale, and percents are fractions: 50% is 0.5.
         */
        format?: Intl.NumberFormatOptions;
        /**
         * The locale for formatting and reading typed numbers. Defaults to the
         * page's `lang`, or the browser's language without one, once the page is
         * interactive. Server markup uses English until then, so it never disagrees
         * with the client.
         */
        locale?: string;
        /**
         * Lets the mouse wheel step the value while the input has focus.
         * @defaultValue false
         */
        wheel?: boolean;
        /** Disables it like a native control: it can't be focused or changed, and isn't submitted. */
        disabled?: boolean;
        /** Keeps it focusable and submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission while it's empty, with the browser's own message. */
        required?: boolean;
        /** The name it submits under. The number is submitted as is, like `1234.5`, never formatted. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /** Steps it from anywhere. Create one with `createNumberInputController()`. */
        controller?: NumberInputController;
    } & PrimitiveOptions & {
        controlId?: string;
    } & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The value, or null for an empty field. Pass it to control the field. */
        value?: number | null;
        /**
         * The value at first, when uncontrolled. A form reset returns to it.
         * @defaultValue null
         */
        defaultValue?: number | null;
        /** Runs when the value changes: as a typed number becomes valid, and on every step. `details.cancel()` stops it. */
        onValueChange?: (value: number | null, details: ChangeDetails<NumberInputValueChangeReason>) => void;
        /** Runs once an interaction that changed the value ends: typing is committed, a key or a button is released, or a scrub ends. For saving. */
        onValueCommit?: (value: number | null, details: CommitDetails<NumberInputValueChangeReason>) => void;
        /** The lowest value. Typed values below it are raised to it when committed. */
        min?: number;
        /** The highest value. Typed values above it are lowered to it when committed. */
        max?: number;
        /**
         * How far one step moves. Committed values snap to steps from `min`, or from 0 without one.
         * @defaultValue 1, or the smallest percent a percent format shows, like 0.01
         */
        step?: number;
        /**
         * How far Page Up, Page Down, and Shift with an arrow key, a button, the wheel or a scrub move.
         * @defaultValue 10 steps
         */
        largeStep?: number;
        /**
         * How far Alt (Option on a Mac) with an arrow key, the wheel or a scrub moves, for fine changes.
         * Values it reaches snap to it rather than to `step`.
         * @defaultValue a tenth of a step
         */
        smallStep?: number;
        /**
         * How the value shows: `Intl.NumberFormat` options, like `{ style: "currency", currency: "USD" }`.
         * Typing accepts the same format in the locale, and percents are fractions: 50% is 0.5.
         */
        format?: Intl.NumberFormatOptions;
        /**
         * The locale for formatting and reading typed numbers. Defaults to the
         * page's `lang`, or the browser's language without one, once the page is
         * interactive. Server markup uses English until then, so it never disagrees
         * with the client.
         */
        locale?: string;
        /**
         * Lets the mouse wheel step the value while the input has focus.
         * @defaultValue false
         */
        wheel?: boolean;
        /** Disables it like a native control: it can't be focused or changed, and isn't submitted. */
        disabled?: boolean;
        /** Keeps it focusable and submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission while it's empty, with the browser's own message. */
        required?: boolean;
        /** The name it submits under. The number is submitted as is, like `1234.5`, never formatted. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /** Steps it from anywhere. Create one with `createNumberInputController()`. */
        controller?: NumberInputController;
    } & PrimitiveOptions & {
        controlId?: string;
    } & {
        id: string;
    }): void;
    startState: (next: {
        /** The value, or null for an empty field. Pass it to control the field. */
        value?: number | null;
        /**
         * The value at first, when uncontrolled. A form reset returns to it.
         * @defaultValue null
         */
        defaultValue?: number | null;
        /** Runs when the value changes: as a typed number becomes valid, and on every step. `details.cancel()` stops it. */
        onValueChange?: (value: number | null, details: ChangeDetails<NumberInputValueChangeReason>) => void;
        /** Runs once an interaction that changed the value ends: typing is committed, a key or a button is released, or a scrub ends. For saving. */
        onValueCommit?: (value: number | null, details: CommitDetails<NumberInputValueChangeReason>) => void;
        /** The lowest value. Typed values below it are raised to it when committed. */
        min?: number;
        /** The highest value. Typed values above it are lowered to it when committed. */
        max?: number;
        /**
         * How far one step moves. Committed values snap to steps from `min`, or from 0 without one.
         * @defaultValue 1, or the smallest percent a percent format shows, like 0.01
         */
        step?: number;
        /**
         * How far Page Up, Page Down, and Shift with an arrow key, a button, the wheel or a scrub move.
         * @defaultValue 10 steps
         */
        largeStep?: number;
        /**
         * How far Alt (Option on a Mac) with an arrow key, the wheel or a scrub moves, for fine changes.
         * Values it reaches snap to it rather than to `step`.
         * @defaultValue a tenth of a step
         */
        smallStep?: number;
        /**
         * How the value shows: `Intl.NumberFormat` options, like `{ style: "currency", currency: "USD" }`.
         * Typing accepts the same format in the locale, and percents are fractions: 50% is 0.5.
         */
        format?: Intl.NumberFormatOptions;
        /**
         * The locale for formatting and reading typed numbers. Defaults to the
         * page's `lang`, or the browser's language without one, once the page is
         * interactive. Server markup uses English until then, so it never disagrees
         * with the client.
         */
        locale?: string;
        /**
         * Lets the mouse wheel step the value while the input has focus.
         * @defaultValue false
         */
        wheel?: boolean;
        /** Disables it like a native control: it can't be focused or changed, and isn't submitted. */
        disabled?: boolean;
        /** Keeps it focusable and submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission while it's empty, with the browser's own message. */
        required?: boolean;
        /** The name it submits under. The number is submitted as is, like `1234.5`, never formatted. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /** Steps it from anywhere. Create one with `createNumberInputController()`. */
        controller?: NumberInputController;
    } & PrimitiveOptions & {
        controlId?: string;
    } & {
        id: string;
    }) => State;
    follow(current: () => {
        /** The value, or null for an empty field. Pass it to control the field. */
        value?: number | null;
        /**
         * The value at first, when uncontrolled. A form reset returns to it.
         * @defaultValue null
         */
        defaultValue?: number | null;
        /** Runs when the value changes: as a typed number becomes valid, and on every step. `details.cancel()` stops it. */
        onValueChange?: (value: number | null, details: ChangeDetails<NumberInputValueChangeReason>) => void;
        /** Runs once an interaction that changed the value ends: typing is committed, a key or a button is released, or a scrub ends. For saving. */
        onValueCommit?: (value: number | null, details: CommitDetails<NumberInputValueChangeReason>) => void;
        /** The lowest value. Typed values below it are raised to it when committed. */
        min?: number;
        /** The highest value. Typed values above it are lowered to it when committed. */
        max?: number;
        /**
         * How far one step moves. Committed values snap to steps from `min`, or from 0 without one.
         * @defaultValue 1, or the smallest percent a percent format shows, like 0.01
         */
        step?: number;
        /**
         * How far Page Up, Page Down, and Shift with an arrow key, a button, the wheel or a scrub move.
         * @defaultValue 10 steps
         */
        largeStep?: number;
        /**
         * How far Alt (Option on a Mac) with an arrow key, the wheel or a scrub moves, for fine changes.
         * Values it reaches snap to it rather than to `step`.
         * @defaultValue a tenth of a step
         */
        smallStep?: number;
        /**
         * How the value shows: `Intl.NumberFormat` options, like `{ style: "currency", currency: "USD" }`.
         * Typing accepts the same format in the locale, and percents are fractions: 50% is 0.5.
         */
        format?: Intl.NumberFormatOptions;
        /**
         * The locale for formatting and reading typed numbers. Defaults to the
         * page's `lang`, or the browser's language without one, once the page is
         * interactive. Server markup uses English until then, so it never disagrees
         * with the client.
         */
        locale?: string;
        /**
         * Lets the mouse wheel step the value while the input has focus.
         * @defaultValue false
         */
        wheel?: boolean;
        /** Disables it like a native control: it can't be focused or changed, and isn't submitted. */
        disabled?: boolean;
        /** Keeps it focusable and submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission while it's empty, with the browser's own message. */
        required?: boolean;
        /** The name it submits under. The number is submitted as is, like `1234.5`, never formatted. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /** Steps it from anywhere. Create one with `createNumberInputController()`. */
        controller?: NumberInputController;
    } & PrimitiveOptions & {
        controlId?: string;
    } & {
        id: string;
    }): (state?: State, before?: NumberInputInternalOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        group: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        control: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        increment: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<NumberInputButtonProps> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputButtonState>>;
        decrement: import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<NumberInputButtonProps> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputButtonState>>;
        "scrub-area": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, NoInfer<Omit<NumberInputScrubAreaProps, "controller">> & import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        "scrub-area-cursor": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, NoInfer<NumberInputState>>;
        "hidden-input": import("../../index.js").SlotDefinition<State, import("./number-input-api.js").NumberInputApi, import("../../index.js").BaseSlotProps, {}>;
    };
};
/**
 * The type of `numberInput`.
 * @stable
 */
interface NumberInputPrimitive extends Named<typeof numberInputPrimitive> {
}
/**
 * The number input primitive, with the slots `root`, `group`, `control`,
 * `increment`, `decrement`, `scrub-area`, `scrub-area-cursor`, `hidden-input`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const numberInput: NumberInputPrimitive;
export { createNumberInputController, numberInput, type NumberInputButtonProps, type NumberInputButtonState, type NumberInputChangeOptions, type NumberInputController, type NumberInputOptions, type NumberInputPrimitive, type NumberInputScrubAreaProps, type NumberInputState, type NumberInputValueChangeReason, };
export type { NumberInputApi } from "./number-input-api.js";

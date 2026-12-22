import { type NumberFormat } from "../../foundation/number/format.js";
import type { ChangeDetails, ChangeOptions, CommitDetails } from "../../foundation/kernel/details.js";
import type { PrimitiveOptions, WithGeneric } from "../../foundation/kernel/primitive-types.js";
import { type State } from "./slider-api.js";
import type { SliderGeneric } from "./slider-generic.js";
/**
 * Why a slider's value wants to change.
 * @stable
 */
type SliderValueChangeReason = "track-press" | "drag" | "step-key" | "accessibility-adjust" | "reset" | "restore" | "imperative";
/**
 * What `onValueChange` receives after the value.
 * @stable
 */
type SliderValueChangeDetails = ChangeDetails<SliderValueChangeReason> & {
    /** The thumb that moved, or null when the whole value changed, like on a form reset. */
    thumb: number | null;
};
/**
 * What `onValueCommit` receives after the value.
 * @stable
 */
type SliderValueCommitDetails = CommitDetails<SliderValueChangeReason> & {
    /** The thumb that moved. */
    thumb: number | null;
};
/**
 * Options for every write method on a controller.
 * @stable
 */
type SliderChangeOptions = ChangeOptions<SliderValueChangeReason>;
/**
 * Moves and inspects a slider from outside it. Pass it as the `controller` option.
 * @stable
 */
declare function createSliderController<Value extends number | number[] = number | number[]>(): {
    /** The value: a number, or one number per thumb. */
    getValue: () => Value;
    /** Sets the value, as a user would. It's clamped, snapped to the step and sorted. */
    setValue(value: Value, options?: SliderChangeOptions): boolean;
    /** Moves focus to a thumb, the first by default. */
    focus: (thumb?: number) => void;
};
/**
 * A controller from `createSliderController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type SliderController<Value extends number | number[] = number | number[]> = ReturnType<typeof createSliderController<Value>>;
/**
 * The options `slider` takes. A component takes them as props on its root.
 * @stable
 */
type SliderOptions<Value extends number | number[] = number | number[]> = {
    /** The value: a number for one thumb, or an array with one number per thumb, like `[20, 80]` for a range. Pass it to control the slider. */
    value?: Value;
    /**
     * The value at first, when uncontrolled. A form reset returns to it.
     * @defaultValue min
     */
    defaultValue?: Value;
    /** Runs while the value changes: on every step of a drag or a key. `details.thumb` says which thumb moved, and `details.cancel()` stops it. */
    onValueChange?: (value: Value, details: SliderValueChangeDetails) => void;
    /** Runs once an interaction that changed the value ends: the pointer lifts, the key comes up, or a screen reader adjusts it. For saving. */
    onValueCommit?: (value: Value, details: SliderValueCommitDetails) => void;
    /**
     * The lowest value.
     * @defaultValue 0
     */
    min?: number;
    /**
     * The highest value. When the steps from `min` don't land on it, the highest step below it is the end.
     * @defaultValue 100
     */
    max?: number;
    /**
     * How far one step moves, from `min`.
     * @defaultValue 1
     */
    step?: number;
    /**
     * How far Page Up, Page Down and Shift with an arrow key move.
     * @defaultValue 10 steps
     */
    largeStep?: number;
    /**
     * How many steps apart neighbouring thumbs stay. Thumbs never pass each other.
     * @defaultValue 0
     */
    minStepsBetweenThumbs?: number;
    /**
     * The slider's axis. Vertical sliders grow upward.
     * @defaultValue "horizontal"
     */
    orientation?: "horizontal" | "vertical";
    /**
     * Where a thumb sits on its value. `center` centers it there, so at the ends half of it hangs past
     * the track. `edge` keeps it inside: at `min` its start edge meets the track's start, at `max` its
     * end edge meets the track's end, and its center moves evenly between.
     * @defaultValue "center"
     */
    thumbAlignment?: "center" | "edge";
    /** Disables it like a native control: thumbs can't be focused or moved, and nothing is submitted. */
    disabled?: boolean;
    /** Keeps it focusable and submitted, but stops drags, keys and screen reader adjustments from changing it. */
    readOnly?: boolean;
    /** Marks it required, with `data-required`. A slider always has a value, so it never blocks a form. */
    required?: boolean;
    /** The name it submits under: the number, or a range as `"start/end"`. Without one, it submits nothing. */
    name?: string;
    /** The id of a form to belong to, when it isn't inside that form. */
    form?: string;
    /**
     * How values read, for screen readers and `SliderValue`: `Intl.NumberFormat`
     * options, like `{ style: "currency", currency: "EUR" }`, or a function of the value.
     */
    format?: NumberFormat;
    /**
     * The locale values are formatted in. Defaults to the page's `lang`, or the
     * browser's language without one, once the page is interactive. Server
     * markup uses English until then, so it never disagrees with the client.
     */
    locale?: string;
    /** Moves the slider from anywhere. Create one with `createSliderController()`. */
    controller?: SliderController<Value>;
} & PrimitiveOptions;
/** What adapters pass on top: the id the field around it gives its first thumb's input. */
type SliderInternalOptions = SliderOptions & {
    thumbInputId?: string;
};
/**
 * The props the `thumb` slot of `slider` takes.
 * @stable
 */
type SliderThumbProps = {
    /**
     * Which value the thumb shows, from 0. Give each thumb of a range its own.
     * @defaultValue 0
     */
    index?: number;
};
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type SliderState = {
    /** The value: a number, or one number per thumb. */
    value: number | number[];
    /** Whether it's disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether it's read-only: it stays focusable and submitted, but drags and keys don't change it. */
    readOnly: boolean;
    /** Whether it's marked required. */
    required: boolean;
    /** Whether a thumb is being dragged. */
    dragging: boolean;
    /** The slider's axis. */
    orientation: "horizontal" | "vertical";
};
/**
 * The state the `thumb` slot of `slider` hands `render` functions and
 * state-based class names.
 * @stable
 */
type SliderThumbState = Omit<SliderState, "value"> & {
    /** Which value the thumb shows. */
    index: number;
    /** The thumb's own value. */
    thumbValue: number;
    /** Where the thumb sits, from 0 to 100. */
    percent: number;
};
/**
 * The state the `value` slot of `slider` hands `render` functions and
 * state-based class names.
 * @stable
 */
type SliderValueState = SliderState & {
    /** The formatted value, a range joined with an en dash. */
    text: string;
};
declare const sliderPrimitive: ((initialOptions: {
    /** The value: a number for one thumb, or an array with one number per thumb, like `[20, 80]` for a range. Pass it to control the slider. */
    value?: number | number[] | undefined;
    /**
     * The value at first, when uncontrolled. A form reset returns to it.
     * @defaultValue min
     */
    defaultValue?: number | number[] | undefined;
    /** Runs while the value changes: on every step of a drag or a key. `details.thumb` says which thumb moved, and `details.cancel()` stops it. */
    onValueChange?: ((value: number | number[], details: SliderValueChangeDetails) => void) | undefined;
    /** Runs once an interaction that changed the value ends: the pointer lifts, the key comes up, or a screen reader adjusts it. For saving. */
    onValueCommit?: ((value: number | number[], details: SliderValueCommitDetails) => void) | undefined;
    /**
     * The lowest value.
     * @defaultValue 0
     */
    min?: number;
    /**
     * The highest value. When the steps from `min` don't land on it, the highest step below it is the end.
     * @defaultValue 100
     */
    max?: number;
    /**
     * How far one step moves, from `min`.
     * @defaultValue 1
     */
    step?: number;
    /**
     * How far Page Up, Page Down and Shift with an arrow key move.
     * @defaultValue 10 steps
     */
    largeStep?: number;
    /**
     * How many steps apart neighbouring thumbs stay. Thumbs never pass each other.
     * @defaultValue 0
     */
    minStepsBetweenThumbs?: number;
    /**
     * The slider's axis. Vertical sliders grow upward.
     * @defaultValue "horizontal"
     */
    orientation?: "horizontal" | "vertical";
    /**
     * Where a thumb sits on its value. `center` centers it there, so at the ends half of it hangs past
     * the track. `edge` keeps it inside: at `min` its start edge meets the track's start, at `max` its
     * end edge meets the track's end, and its center moves evenly between.
     * @defaultValue "center"
     */
    thumbAlignment?: "center" | "edge";
    /** Disables it like a native control: thumbs can't be focused or moved, and nothing is submitted. */
    disabled?: boolean;
    /** Keeps it focusable and submitted, but stops drags, keys and screen reader adjustments from changing it. */
    readOnly?: boolean;
    /** Marks it required, with `data-required`. A slider always has a value, so it never blocks a form. */
    required?: boolean;
    /** The name it submits under: the number, or a range as `"start/end"`. Without one, it submits nothing. */
    name?: string;
    /** The id of a form to belong to, when it isn't inside that form. */
    form?: string;
    /**
     * How values read, for screen readers and `SliderValue`: `Intl.NumberFormat`
     * options, like `{ style: "currency", currency: "EUR" }`, or a function of the value.
     */
    format?: NumberFormat;
    /**
     * The locale values are formatted in. Defaults to the page's `lang`, or the
     * browser's language without one, once the page is interactive. Server
     * markup uses English until then, so it never disagrees with the client.
     */
    locale?: string;
    /** Moves the slider from anywhere. Create one with `createSliderController()`. */
    controller?: {
        /** The value: a number, or one number per thumb. */
        getValue: () => number | number[];
        /** Sets the value, as a user would. It's clamped, snapped to the step and sorted. */
        setValue(value: number | number[], options?: SliderChangeOptions): boolean;
        /** Moves focus to a thumb, the first by default. */
        focus: (thumb?: number) => void;
    } | undefined;
} & PrimitiveOptions & {
    thumbInputId?: string;
} & {
    id: string;
}) => {
    types: {
        options: SliderInternalOptions;
        state: State;
        api: import("./slider-api.js").SliderApi;
        slots: {
            root: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
            control: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
            track: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
            indicator: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
            thumb: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, NoInfer<SliderThumbProps> & import("../../index.js").BaseSlotProps, NoInfer<SliderThumbState>>;
            "thumb-input": import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, NoInfer<SliderThumbProps> & import("../../index.js").BaseSlotProps, {}>;
            value: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderValueState>>;
            input: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, {}>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: import("./slider-api.js").SliderApi;
    part: <S extends "value" | "input" | "track" | "root" | "control" | "indicator" | "thumb" | "thumb-input">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        control: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        track: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        indicator: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        thumb: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, NoInfer<SliderThumbProps> & import("../../index.js").BaseSlotProps, NoInfer<SliderThumbState>>;
        "thumb-input": import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, NoInfer<SliderThumbProps> & import("../../index.js").BaseSlotProps, {}>;
        value: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderValueState>>;
        input: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, {}>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, import("./slider-api.js").SliderApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        control: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        track: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        indicator: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        thumb: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, NoInfer<SliderThumbProps> & import("../../index.js").BaseSlotProps, NoInfer<SliderThumbState>>;
        "thumb-input": import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, NoInfer<SliderThumbProps> & import("../../index.js").BaseSlotProps, {}>;
        value: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderValueState>>;
        input: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, {}>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<import("./slider-api.js").SliderApi>) => void;
    preview(next: {
        /** The value: a number for one thumb, or an array with one number per thumb, like `[20, 80]` for a range. Pass it to control the slider. */
        value?: number | number[] | undefined;
        /**
         * The value at first, when uncontrolled. A form reset returns to it.
         * @defaultValue min
         */
        defaultValue?: number | number[] | undefined;
        /** Runs while the value changes: on every step of a drag or a key. `details.thumb` says which thumb moved, and `details.cancel()` stops it. */
        onValueChange?: ((value: number | number[], details: SliderValueChangeDetails) => void) | undefined;
        /** Runs once an interaction that changed the value ends: the pointer lifts, the key comes up, or a screen reader adjusts it. For saving. */
        onValueCommit?: ((value: number | number[], details: SliderValueCommitDetails) => void) | undefined;
        /**
         * The lowest value.
         * @defaultValue 0
         */
        min?: number;
        /**
         * The highest value. When the steps from `min` don't land on it, the highest step below it is the end.
         * @defaultValue 100
         */
        max?: number;
        /**
         * How far one step moves, from `min`.
         * @defaultValue 1
         */
        step?: number;
        /**
         * How far Page Up, Page Down and Shift with an arrow key move.
         * @defaultValue 10 steps
         */
        largeStep?: number;
        /**
         * How many steps apart neighbouring thumbs stay. Thumbs never pass each other.
         * @defaultValue 0
         */
        minStepsBetweenThumbs?: number;
        /**
         * The slider's axis. Vertical sliders grow upward.
         * @defaultValue "horizontal"
         */
        orientation?: "horizontal" | "vertical";
        /**
         * Where a thumb sits on its value. `center` centers it there, so at the ends half of it hangs past
         * the track. `edge` keeps it inside: at `min` its start edge meets the track's start, at `max` its
         * end edge meets the track's end, and its center moves evenly between.
         * @defaultValue "center"
         */
        thumbAlignment?: "center" | "edge";
        /** Disables it like a native control: thumbs can't be focused or moved, and nothing is submitted. */
        disabled?: boolean;
        /** Keeps it focusable and submitted, but stops drags, keys and screen reader adjustments from changing it. */
        readOnly?: boolean;
        /** Marks it required, with `data-required`. A slider always has a value, so it never blocks a form. */
        required?: boolean;
        /** The name it submits under: the number, or a range as `"start/end"`. Without one, it submits nothing. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /**
         * How values read, for screen readers and `SliderValue`: `Intl.NumberFormat`
         * options, like `{ style: "currency", currency: "EUR" }`, or a function of the value.
         */
        format?: NumberFormat;
        /**
         * The locale values are formatted in. Defaults to the page's `lang`, or the
         * browser's language without one, once the page is interactive. Server
         * markup uses English until then, so it never disagrees with the client.
         */
        locale?: string;
        /** Moves the slider from anywhere. Create one with `createSliderController()`. */
        controller?: {
            /** The value: a number, or one number per thumb. */
            getValue: () => number | number[];
            /** Sets the value, as a user would. It's clamped, snapped to the step and sorted. */
            setValue(value: number | number[], options?: SliderChangeOptions): boolean;
            /** Moves focus to a thumb, the first by default. */
            focus: (thumb?: number) => void;
        } | undefined;
    } & PrimitiveOptions & {
        thumbInputId?: string;
    } & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The value: a number for one thumb, or an array with one number per thumb, like `[20, 80]` for a range. Pass it to control the slider. */
        value?: number | number[] | undefined;
        /**
         * The value at first, when uncontrolled. A form reset returns to it.
         * @defaultValue min
         */
        defaultValue?: number | number[] | undefined;
        /** Runs while the value changes: on every step of a drag or a key. `details.thumb` says which thumb moved, and `details.cancel()` stops it. */
        onValueChange?: ((value: number | number[], details: SliderValueChangeDetails) => void) | undefined;
        /** Runs once an interaction that changed the value ends: the pointer lifts, the key comes up, or a screen reader adjusts it. For saving. */
        onValueCommit?: ((value: number | number[], details: SliderValueCommitDetails) => void) | undefined;
        /**
         * The lowest value.
         * @defaultValue 0
         */
        min?: number;
        /**
         * The highest value. When the steps from `min` don't land on it, the highest step below it is the end.
         * @defaultValue 100
         */
        max?: number;
        /**
         * How far one step moves, from `min`.
         * @defaultValue 1
         */
        step?: number;
        /**
         * How far Page Up, Page Down and Shift with an arrow key move.
         * @defaultValue 10 steps
         */
        largeStep?: number;
        /**
         * How many steps apart neighbouring thumbs stay. Thumbs never pass each other.
         * @defaultValue 0
         */
        minStepsBetweenThumbs?: number;
        /**
         * The slider's axis. Vertical sliders grow upward.
         * @defaultValue "horizontal"
         */
        orientation?: "horizontal" | "vertical";
        /**
         * Where a thumb sits on its value. `center` centers it there, so at the ends half of it hangs past
         * the track. `edge` keeps it inside: at `min` its start edge meets the track's start, at `max` its
         * end edge meets the track's end, and its center moves evenly between.
         * @defaultValue "center"
         */
        thumbAlignment?: "center" | "edge";
        /** Disables it like a native control: thumbs can't be focused or moved, and nothing is submitted. */
        disabled?: boolean;
        /** Keeps it focusable and submitted, but stops drags, keys and screen reader adjustments from changing it. */
        readOnly?: boolean;
        /** Marks it required, with `data-required`. A slider always has a value, so it never blocks a form. */
        required?: boolean;
        /** The name it submits under: the number, or a range as `"start/end"`. Without one, it submits nothing. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /**
         * How values read, for screen readers and `SliderValue`: `Intl.NumberFormat`
         * options, like `{ style: "currency", currency: "EUR" }`, or a function of the value.
         */
        format?: NumberFormat;
        /**
         * The locale values are formatted in. Defaults to the page's `lang`, or the
         * browser's language without one, once the page is interactive. Server
         * markup uses English until then, so it never disagrees with the client.
         */
        locale?: string;
        /** Moves the slider from anywhere. Create one with `createSliderController()`. */
        controller?: {
            /** The value: a number, or one number per thumb. */
            getValue: () => number | number[];
            /** Sets the value, as a user would. It's clamped, snapped to the step and sorted. */
            setValue(value: number | number[], options?: SliderChangeOptions): boolean;
            /** Moves focus to a thumb, the first by default. */
            focus: (thumb?: number) => void;
        } | undefined;
    } & PrimitiveOptions & {
        thumbInputId?: string;
    } & {
        id: string;
    }): void;
    startState: (next: {
        /** The value: a number for one thumb, or an array with one number per thumb, like `[20, 80]` for a range. Pass it to control the slider. */
        value?: number | number[] | undefined;
        /**
         * The value at first, when uncontrolled. A form reset returns to it.
         * @defaultValue min
         */
        defaultValue?: number | number[] | undefined;
        /** Runs while the value changes: on every step of a drag or a key. `details.thumb` says which thumb moved, and `details.cancel()` stops it. */
        onValueChange?: ((value: number | number[], details: SliderValueChangeDetails) => void) | undefined;
        /** Runs once an interaction that changed the value ends: the pointer lifts, the key comes up, or a screen reader adjusts it. For saving. */
        onValueCommit?: ((value: number | number[], details: SliderValueCommitDetails) => void) | undefined;
        /**
         * The lowest value.
         * @defaultValue 0
         */
        min?: number;
        /**
         * The highest value. When the steps from `min` don't land on it, the highest step below it is the end.
         * @defaultValue 100
         */
        max?: number;
        /**
         * How far one step moves, from `min`.
         * @defaultValue 1
         */
        step?: number;
        /**
         * How far Page Up, Page Down and Shift with an arrow key move.
         * @defaultValue 10 steps
         */
        largeStep?: number;
        /**
         * How many steps apart neighbouring thumbs stay. Thumbs never pass each other.
         * @defaultValue 0
         */
        minStepsBetweenThumbs?: number;
        /**
         * The slider's axis. Vertical sliders grow upward.
         * @defaultValue "horizontal"
         */
        orientation?: "horizontal" | "vertical";
        /**
         * Where a thumb sits on its value. `center` centers it there, so at the ends half of it hangs past
         * the track. `edge` keeps it inside: at `min` its start edge meets the track's start, at `max` its
         * end edge meets the track's end, and its center moves evenly between.
         * @defaultValue "center"
         */
        thumbAlignment?: "center" | "edge";
        /** Disables it like a native control: thumbs can't be focused or moved, and nothing is submitted. */
        disabled?: boolean;
        /** Keeps it focusable and submitted, but stops drags, keys and screen reader adjustments from changing it. */
        readOnly?: boolean;
        /** Marks it required, with `data-required`. A slider always has a value, so it never blocks a form. */
        required?: boolean;
        /** The name it submits under: the number, or a range as `"start/end"`. Without one, it submits nothing. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /**
         * How values read, for screen readers and `SliderValue`: `Intl.NumberFormat`
         * options, like `{ style: "currency", currency: "EUR" }`, or a function of the value.
         */
        format?: NumberFormat;
        /**
         * The locale values are formatted in. Defaults to the page's `lang`, or the
         * browser's language without one, once the page is interactive. Server
         * markup uses English until then, so it never disagrees with the client.
         */
        locale?: string;
        /** Moves the slider from anywhere. Create one with `createSliderController()`. */
        controller?: {
            /** The value: a number, or one number per thumb. */
            getValue: () => number | number[];
            /** Sets the value, as a user would. It's clamped, snapped to the step and sorted. */
            setValue(value: number | number[], options?: SliderChangeOptions): boolean;
            /** Moves focus to a thumb, the first by default. */
            focus: (thumb?: number) => void;
        } | undefined;
    } & PrimitiveOptions & {
        thumbInputId?: string;
    } & {
        id: string;
    }) => State;
    follow(current: () => {
        /** The value: a number for one thumb, or an array with one number per thumb, like `[20, 80]` for a range. Pass it to control the slider. */
        value?: number | number[] | undefined;
        /**
         * The value at first, when uncontrolled. A form reset returns to it.
         * @defaultValue min
         */
        defaultValue?: number | number[] | undefined;
        /** Runs while the value changes: on every step of a drag or a key. `details.thumb` says which thumb moved, and `details.cancel()` stops it. */
        onValueChange?: ((value: number | number[], details: SliderValueChangeDetails) => void) | undefined;
        /** Runs once an interaction that changed the value ends: the pointer lifts, the key comes up, or a screen reader adjusts it. For saving. */
        onValueCommit?: ((value: number | number[], details: SliderValueCommitDetails) => void) | undefined;
        /**
         * The lowest value.
         * @defaultValue 0
         */
        min?: number;
        /**
         * The highest value. When the steps from `min` don't land on it, the highest step below it is the end.
         * @defaultValue 100
         */
        max?: number;
        /**
         * How far one step moves, from `min`.
         * @defaultValue 1
         */
        step?: number;
        /**
         * How far Page Up, Page Down and Shift with an arrow key move.
         * @defaultValue 10 steps
         */
        largeStep?: number;
        /**
         * How many steps apart neighbouring thumbs stay. Thumbs never pass each other.
         * @defaultValue 0
         */
        minStepsBetweenThumbs?: number;
        /**
         * The slider's axis. Vertical sliders grow upward.
         * @defaultValue "horizontal"
         */
        orientation?: "horizontal" | "vertical";
        /**
         * Where a thumb sits on its value. `center` centers it there, so at the ends half of it hangs past
         * the track. `edge` keeps it inside: at `min` its start edge meets the track's start, at `max` its
         * end edge meets the track's end, and its center moves evenly between.
         * @defaultValue "center"
         */
        thumbAlignment?: "center" | "edge";
        /** Disables it like a native control: thumbs can't be focused or moved, and nothing is submitted. */
        disabled?: boolean;
        /** Keeps it focusable and submitted, but stops drags, keys and screen reader adjustments from changing it. */
        readOnly?: boolean;
        /** Marks it required, with `data-required`. A slider always has a value, so it never blocks a form. */
        required?: boolean;
        /** The name it submits under: the number, or a range as `"start/end"`. Without one, it submits nothing. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /**
         * How values read, for screen readers and `SliderValue`: `Intl.NumberFormat`
         * options, like `{ style: "currency", currency: "EUR" }`, or a function of the value.
         */
        format?: NumberFormat;
        /**
         * The locale values are formatted in. Defaults to the page's `lang`, or the
         * browser's language without one, once the page is interactive. Server
         * markup uses English until then, so it never disagrees with the client.
         */
        locale?: string;
        /** Moves the slider from anywhere. Create one with `createSliderController()`. */
        controller?: {
            /** The value: a number, or one number per thumb. */
            getValue: () => number | number[];
            /** Sets the value, as a user would. It's clamped, snapped to the step and sorted. */
            setValue(value: number | number[], options?: SliderChangeOptions): boolean;
            /** Moves focus to a thumb, the first by default. */
            focus: (thumb?: number) => void;
        } | undefined;
    } & PrimitiveOptions & {
        thumbInputId?: string;
    } & {
        id: string;
    }): (state?: State, before?: SliderInternalOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        control: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        track: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        indicator: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderState>>;
        thumb: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, NoInfer<SliderThumbProps> & import("../../index.js").BaseSlotProps, NoInfer<SliderThumbState>>;
        "thumb-input": import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, NoInfer<SliderThumbProps> & import("../../index.js").BaseSlotProps, {}>;
        value: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, NoInfer<SliderValueState>>;
        input: import("../../index.js").SlotDefinition<State, import("./slider-api.js").SliderApi, import("../../index.js").BaseSlotProps, {}>;
    };
};
/**
 * The type of `slider`.
 * @stable
 */
interface SliderPrimitive extends WithGeneric<typeof sliderPrimitive, SliderGeneric> {
}
/**
 * The slider primitive, with the slots `root`, `control`, `track`,
 * `indicator`, `thumb`, `thumb-input`, `value`, `input`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const slider: SliderPrimitive;
export { createSliderController, slider, type SliderChangeOptions, type SliderController, type SliderOptions, type SliderPrimitive, type SliderState, type SliderThumbProps, type SliderThumbState, type SliderValueChangeDetails, type SliderValueChangeReason, type SliderValueCommitDetails, type SliderValueState, };
export type { NumberFormat } from "../../foundation/number/format.js";
export type { SliderApi } from "./slider-api.js";

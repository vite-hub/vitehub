import { type Direction } from "../../foundation/focus/collection.js";
import type { ChangeDetails, ChangeOptions } from "../../foundation/kernel/details.js";
import type { PrimitiveOptions, WithGeneric } from "../../foundation/kernel/primitive-types.js";
import { type RadioGroupApi } from "../radio/radio-api.js";
import type { SegmentedControlGeneric, SegmentedControlInternalOptions } from "./segmented-control-generic.js";
/**
 * Which way the items run.
 * @experimental
 */
type SegmentedControlOrientation = "horizontal" | "vertical";
/**
 * Why a segmented control's value wants to change.
 * @experimental
 */
type SegmentedControlValueChangeReason = "item-press" | "list-navigation" | "reset" | "restore" | "imperative";
/**
 * Options for every write method on a controller.
 * @experimental
 */
type SegmentedControlChangeOptions = ChangeOptions<SegmentedControlValueChangeReason>;
/**
 * Picks and inspects a segmented control's value from outside it. Pass it as the `controller` option.
 * @experimental
 */
declare function createSegmentedControlController<T extends string = string>(): {
    /** The checked item's value. */
    getValue: () => T | null;
    /** Checks an item, as a user would. Disabled items and read-only controls ignore it. */
    setValue: (value: T | null, details?: SegmentedControlChangeOptions) => boolean;
    /** Moves focus to the checked item, or the first one. */
    focus: () => void;
};
/**
 * A controller from `createSegmentedControlController()`. Pass it as the
 * `controller` option.
 * @experimental
 */
type SegmentedControlController<T extends string = string> = ReturnType<typeof createSegmentedControlController<T>>;
/**
 * The options `segmentedControl` takes. A component takes them as props on its root.
 * @experimental
 */
type SegmentedControlOptions<T extends string = string> = {
    /** The checked item's value. Pass it to control the segmented control. `null` checks nothing. */
    value?: T | null;
    /** The item checked at first, when uncontrolled. A form reset returns to it. */
    defaultValue?: T | null;
    /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: T | null, details: ChangeDetails<SegmentedControlValueChangeReason>) => void;
    /** Disables every item: they can't be focused or changed, and the value isn't submitted. */
    disabled?: boolean;
    /** Keeps the items focusable and the value submitted, but stops changes. */
    readOnly?: boolean;
    /** Blocks form submission until an item is checked, with the browser's own message. */
    required?: boolean;
    /** The name the value submits under. Without one, the segmented control submits nothing. */
    name?: string;
    /** The id of a form to belong to, when the segmented control isn't inside that form. */
    form?: string;
    /**
     * Whether arrow keys wrap from the last item to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Which way the items run, for styling and for screen readers. Arrow keys
     * on both axes move between items either way, as in any radio group.
     * @defaultValue "horizontal"
     */
    orientation?: SegmentedControlOrientation;
    /** Checks items from anywhere. Create one with `createSegmentedControlController()`. */
    controller?: SegmentedControlController<T>;
} & PrimitiveOptions;
/**
 * The props the `item` slot of `segmentedControl` takes.
 * @experimental
 */
type SegmentedControlItemProps = {
    /** What the value becomes when this item is checked. */
    value: string;
    /** Skips the item, like a disabled native radio: arrow keys pass it and it can't be focused or checked. */
    disabled?: boolean;
};
/**
 * What `render` functions and state-based class names receive.
 * @experimental
 */
type SegmentedControlState = {
    /** The checked item's value. */
    value: string | null;
    /** Whether the segmented control is disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether it's read-only: arrow keys still move focus, but nothing changes the checked item. */
    readOnly: boolean;
    /** Whether a form won't submit until an item is checked. */
    required: boolean;
    /** Which way the items run. */
    orientation: SegmentedControlOrientation;
};
/**
 * The state an item hands `render` functions and state-based class names.
 * @experimental
 */
type SegmentedControlItemState = {
    /** Whether this item is the control's value, which the indicator sits behind. */
    checked: boolean;
    /** Whether this item is disabled, by itself, the segmented control or a `<fieldset>`. */
    disabled: boolean;
    /** Whether the control is read-only, so pressing this item changes nothing. */
    readOnly: boolean;
    /** Whether a form won't submit until an item is checked. */
    required: boolean;
};
/**
 * Props of the indicator.
 * @experimental
 */
type SegmentedControlIndicatorProps = {
    /** Whether it follows the item under the pointer, and goes back to the checked one when the pointer leaves the control. */
    followHover?: boolean;
};
/**
 * The state the `indicator` slot of `segmentedControl` hands `render`
 * functions and state-based class names.
 * @experimental
 */
type SegmentedControlIndicatorState = {
    /** The checked item's value, which the indicator sits behind. */
    value: string | null;
    /** Which way the items run. */
    orientation: SegmentedControlOrientation;
    /** Which way the checked item last moved on screen, `"none"` before it first moves. */
    direction: SegmentedControlDirection;
};
/**
 * Which way the checked item moved, on screen.
 * @experimental
 */
type SegmentedControlDirection = Direction;
/**
 * `segmentedControl`'s api, which its slots and controller call. Adapters
 * expose it as `api`.
 * @experimental
 */
interface SegmentedControlApi extends RadioGroupApi {
}
declare const segmentedControlPrimitive: ((initialOptions: {
    /** The checked item's value. Pass it to control the segmented control. `null` checks nothing. */
    value?: string | null | undefined;
    /** The item checked at first, when uncontrolled. A form reset returns to it. */
    defaultValue?: string | null | undefined;
    /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: ((value: string | null, details: ChangeDetails<SegmentedControlValueChangeReason>) => void) | undefined;
    /** Disables every item: they can't be focused or changed, and the value isn't submitted. */
    disabled?: boolean;
    /** Keeps the items focusable and the value submitted, but stops changes. */
    readOnly?: boolean;
    /** Blocks form submission until an item is checked, with the browser's own message. */
    required?: boolean;
    /** The name the value submits under. Without one, the segmented control submits nothing. */
    name?: string;
    /** The id of a form to belong to, when the segmented control isn't inside that form. */
    form?: string;
    /**
     * Whether arrow keys wrap from the last item to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Which way the items run, for styling and for screen readers. Arrow keys
     * on both axes move between items either way, as in any radio group.
     * @defaultValue "horizontal"
     */
    orientation?: SegmentedControlOrientation;
    /** Checks items from anywhere. Create one with `createSegmentedControlController()`. */
    controller?: {
        /** The checked item's value. */
        getValue: () => string | null;
        /** Checks an item, as a user would. Disabled items and read-only controls ignore it. */
        setValue: (value: string | null, details?: SegmentedControlChangeOptions) => boolean;
        /** Moves focus to the checked item, or the first one. */
        focus: () => void;
    } | undefined;
} & PrimitiveOptions & {
    toolbar?: () => import("../../renderer.js").RovingScope | undefined;
} & {
    id: string;
}) => {
    types: {
        options: SegmentedControlInternalOptions;
        state: import("../radio/radio-api.js").RadioGroupStore;
        api: RadioGroupApi;
        slots: {
            root: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").BaseSlotProps, NoInfer<{
                value: string | null;
                disabled: boolean;
                readOnly: boolean;
                required: boolean;
                orientation: "horizontal" | "vertical";
            }>>;
            item: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<{
                value: string;
                disabled?: boolean;
            }> & import("../../index.js").BaseSlotProps, NoInfer<import("../radio/radio.js").RadioState>>;
            input: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<{
                value: string;
                disabled?: boolean;
            }> & import("../../index.js").BaseSlotProps, {}>;
            indicator: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<SegmentedControlIndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<SegmentedControlIndicatorState>>;
        };
    };
    name: string;
    id: string;
    get: () => import("../radio/radio-api.js").RadioGroupStore;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: RadioGroupApi;
    part: <S extends "input" | "root" | "item" | "indicator">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").BaseSlotProps, NoInfer<{
            value: string | null;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            orientation: "horizontal" | "vertical";
        }>>;
        item: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("../radio/radio.js").RadioState>>;
        input: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, {}>;
        indicator: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<SegmentedControlIndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<SegmentedControlIndicatorState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").BaseSlotProps, NoInfer<{
            value: string | null;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            orientation: "horizontal" | "vertical";
        }>>;
        item: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("../radio/radio.js").RadioState>>;
        input: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, {}>;
        indicator: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<SegmentedControlIndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<SegmentedControlIndicatorState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<RadioGroupApi>) => void;
    preview(next: {
        /** The checked item's value. Pass it to control the segmented control. `null` checks nothing. */
        value?: string | null | undefined;
        /** The item checked at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: string | null | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string | null, details: ChangeDetails<SegmentedControlValueChangeReason>) => void) | undefined;
        /** Disables every item: they can't be focused or changed, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the items focusable and the value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until an item is checked, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the segmented control submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the segmented control isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Which way the items run, for styling and for screen readers. Arrow keys
         * on both axes move between items either way, as in any radio group.
         * @defaultValue "horizontal"
         */
        orientation?: SegmentedControlOrientation;
        /** Checks items from anywhere. Create one with `createSegmentedControlController()`. */
        controller?: {
            /** The checked item's value. */
            getValue: () => string | null;
            /** Checks an item, as a user would. Disabled items and read-only controls ignore it. */
            setValue: (value: string | null, details?: SegmentedControlChangeOptions) => boolean;
            /** Moves focus to the checked item, or the first one. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        toolbar?: () => import("../../renderer.js").RovingScope | undefined;
    } & {
        id: string;
    }, rendering?: boolean): import("../radio/radio-api.js").RadioGroupStore | undefined;
    readonly derives: boolean;
    view<T>(state: import("../radio/radio-api.js").RadioGroupStore, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The checked item's value. Pass it to control the segmented control. `null` checks nothing. */
        value?: string | null | undefined;
        /** The item checked at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: string | null | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string | null, details: ChangeDetails<SegmentedControlValueChangeReason>) => void) | undefined;
        /** Disables every item: they can't be focused or changed, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the items focusable and the value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until an item is checked, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the segmented control submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the segmented control isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Which way the items run, for styling and for screen readers. Arrow keys
         * on both axes move between items either way, as in any radio group.
         * @defaultValue "horizontal"
         */
        orientation?: SegmentedControlOrientation;
        /** Checks items from anywhere. Create one with `createSegmentedControlController()`. */
        controller?: {
            /** The checked item's value. */
            getValue: () => string | null;
            /** Checks an item, as a user would. Disabled items and read-only controls ignore it. */
            setValue: (value: string | null, details?: SegmentedControlChangeOptions) => boolean;
            /** Moves focus to the checked item, or the first one. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        toolbar?: () => import("../../renderer.js").RovingScope | undefined;
    } & {
        id: string;
    }): void;
    startState: (next: {
        /** The checked item's value. Pass it to control the segmented control. `null` checks nothing. */
        value?: string | null | undefined;
        /** The item checked at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: string | null | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string | null, details: ChangeDetails<SegmentedControlValueChangeReason>) => void) | undefined;
        /** Disables every item: they can't be focused or changed, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the items focusable and the value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until an item is checked, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the segmented control submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the segmented control isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Which way the items run, for styling and for screen readers. Arrow keys
         * on both axes move between items either way, as in any radio group.
         * @defaultValue "horizontal"
         */
        orientation?: SegmentedControlOrientation;
        /** Checks items from anywhere. Create one with `createSegmentedControlController()`. */
        controller?: {
            /** The checked item's value. */
            getValue: () => string | null;
            /** Checks an item, as a user would. Disabled items and read-only controls ignore it. */
            setValue: (value: string | null, details?: SegmentedControlChangeOptions) => boolean;
            /** Moves focus to the checked item, or the first one. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        toolbar?: () => import("../../renderer.js").RovingScope | undefined;
    } & {
        id: string;
    }) => import("../radio/radio-api.js").RadioGroupStore;
    follow(current: () => {
        /** The checked item's value. Pass it to control the segmented control. `null` checks nothing. */
        value?: string | null | undefined;
        /** The item checked at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: string | null | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string | null, details: ChangeDetails<SegmentedControlValueChangeReason>) => void) | undefined;
        /** Disables every item: they can't be focused or changed, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the items focusable and the value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until an item is checked, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the segmented control submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the segmented control isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Which way the items run, for styling and for screen readers. Arrow keys
         * on both axes move between items either way, as in any radio group.
         * @defaultValue "horizontal"
         */
        orientation?: SegmentedControlOrientation;
        /** Checks items from anywhere. Create one with `createSegmentedControlController()`. */
        controller?: {
            /** The checked item's value. */
            getValue: () => string | null;
            /** Checks an item, as a user would. Disabled items and read-only controls ignore it. */
            setValue: (value: string | null, details?: SegmentedControlChangeOptions) => boolean;
            /** Moves focus to the checked item, or the first one. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        toolbar?: () => import("../../renderer.js").RovingScope | undefined;
    } & {
        id: string;
    }): (state?: import("../radio/radio-api.js").RadioGroupStore, before?: SegmentedControlInternalOptions | undefined) => Partial<import("../radio/radio-api.js").RadioGroupStore> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").BaseSlotProps, NoInfer<{
            value: string | null;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            orientation: "horizontal" | "vertical";
        }>>;
        item: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("../radio/radio.js").RadioState>>;
        input: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<{
            value: string;
            disabled?: boolean;
        }> & import("../../index.js").BaseSlotProps, {}>;
        indicator: import("../../index.js").SlotDefinition<import("../radio/radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<SegmentedControlIndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<SegmentedControlIndicatorState>>;
    };
};
/**
 * The type of `segmentedControl`.
 * @experimental
 */
interface SegmentedControlPrimitive extends WithGeneric<typeof segmentedControlPrimitive, SegmentedControlGeneric> {
}
/**
 * The segmented control primitive, with the slots `root`, `item`, `input`,
 * `indicator`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @experimental
 */
declare const segmentedControl: SegmentedControlPrimitive;
export { createSegmentedControlController, segmentedControl, type SegmentedControlApi, type SegmentedControlChangeOptions, type SegmentedControlController, type SegmentedControlDirection, type SegmentedControlIndicatorProps, type SegmentedControlIndicatorState, type SegmentedControlItemProps, type SegmentedControlItemState, type SegmentedControlOptions, type SegmentedControlOrientation, type SegmentedControlPrimitive, type SegmentedControlState, type SegmentedControlValueChangeReason, };

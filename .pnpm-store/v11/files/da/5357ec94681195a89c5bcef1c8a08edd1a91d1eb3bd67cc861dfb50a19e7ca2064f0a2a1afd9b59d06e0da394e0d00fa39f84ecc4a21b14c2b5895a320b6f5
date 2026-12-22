import type { ChangeDetails, ChangeOptions } from "../../foundation/kernel/details.js";
import type { PrimitiveOptions, WithGeneric } from "../../foundation/kernel/primitive-types.js";
import { type RadioGroupApi } from "./radio-api.js";
import type { RadioGroupGeneric } from "./radio-generic.js";
/**
 * Why a radio group's value wants to change.
 * @stable
 */
type RadioGroupValueChangeReason = "item-press" | "list-navigation" | "reset" | "restore" | "imperative";
/**
 * Options for every write method on a controller.
 * @stable
 */
type RadioGroupChangeOptions = ChangeOptions<RadioGroupValueChangeReason>;
type Details = RadioGroupChangeOptions;
/**
 * Checks and inspects a radio group from outside it. Pass it as the `controller` option.
 * @stable
 */
declare function createRadioGroupController<T extends string = string>(): {
    /** The checked radio's value. */
    getValue: () => T | null;
    /** Checks a radio, as a user would. Disabled radios and read-only groups ignore it. */
    setValue: (value: T | null, details?: Details) => boolean;
    /** Moves focus to the checked radio, or the first one. */
    focus: () => void;
};
/**
 * A controller from `createRadioGroupController()`. Pass it as the
 * `controller` option.
 * @stable
 */
type RadioGroupController<T extends string = string> = ReturnType<typeof createRadioGroupController<T>>;
/**
 * The options `radioGroup` takes. A component takes them as props on its root.
 * @stable
 */
type RadioGroupOptions<T extends string = string> = {
    /** The checked radio's value. Pass it to control the group. `null` checks nothing. */
    value?: T | null;
    /** The radio checked at first, when uncontrolled. A form reset returns to it. */
    defaultValue?: T | null;
    /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: T | null, details: ChangeDetails<RadioGroupValueChangeReason>) => void;
    /** Disables every radio like native ones: they can't be focused or changed, and the value isn't submitted. */
    disabled?: boolean;
    /** Keeps the items focusable and the value submitted, but stops changes. */
    readOnly?: boolean;
    /** Blocks form submission until an item is checked, with the browser's own message. */
    required?: boolean;
    /** The name the value submits under. Without one, the group submits nothing. */
    name?: string;
    /** The id of a form to belong to, when the group isn't inside that form. */
    form?: string;
    /**
     * Whether arrow keys wrap from the last item to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /** Checks radios from anywhere. Create one with `createRadioGroupController()`. */
    controller?: RadioGroupController<T>;
} & PrimitiveOptions;
type ItemProps = {
    /** What the group's value becomes when this item is checked. */
    value: string;
    /** Skips the item, like a disabled native radio: arrow keys pass it and it can't be focused or checked. */
    disabled?: boolean;
};
type IndicatorProps = {
    /** The value of the item the indicator belongs to. Set for you inside an item. */
    value?: string;
    /**
     * Whether the indicator stays in the page while its item is unchecked.
     * @defaultValue false
     */
    keepMounted?: boolean;
};
/**
 * The props the `root` slot of a radio item takes: its `value` and `disabled`.
 * @stable
 */
type RadioProps = ItemProps;
/**
 * The props the `indicator` slot of `radioGroup` takes, inside a radio item.
 * @stable
 */
type RadioIndicatorProps = Omit<IndicatorProps, "value">;
/**
 * The state the `root` slot of `radioGroup` hands `render` functions and
 * state-based class names.
 * @stable
 */
type RadioGroupState = {
    /** The checked item's value. */
    value: string | null;
    /** Whether the group is disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether the group is read-only: arrow keys still move focus, but nothing changes the checked item. */
    readOnly: boolean;
    /** Whether a form won't submit until an item is checked. */
    required: boolean;
};
/**
 * The state a radio item hands `render` functions and state-based class names.
 * @stable
 */
type RadioState = {
    /** Whether this item is checked. */
    checked: boolean;
    /** Whether this item is disabled, by itself, its group or a `<fieldset>`. */
    disabled: boolean;
    /** Whether the group is read-only. */
    readOnly: boolean;
    /** Whether the group is required. */
    required: boolean;
};
/**
 * The state the `indicator` slot of `radioGroup` hands `render` functions and
 * state-based class names.
 * @stable
 */
type RadioIndicatorState = RadioState;
declare const radioGroupPrimitive: ((initialOptions: {
    /** The checked radio's value. Pass it to control the group. `null` checks nothing. */
    value?: string | null | undefined;
    /** The radio checked at first, when uncontrolled. A form reset returns to it. */
    defaultValue?: string | null | undefined;
    /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: ((value: string | null, details: ChangeDetails<RadioGroupValueChangeReason>) => void) | undefined;
    /** Disables every radio like native ones: they can't be focused or changed, and the value isn't submitted. */
    disabled?: boolean;
    /** Keeps the items focusable and the value submitted, but stops changes. */
    readOnly?: boolean;
    /** Blocks form submission until an item is checked, with the browser's own message. */
    required?: boolean;
    /** The name the value submits under. Without one, the group submits nothing. */
    name?: string;
    /** The id of a form to belong to, when the group isn't inside that form. */
    form?: string;
    /**
     * Whether arrow keys wrap from the last item to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /** Checks radios from anywhere. Create one with `createRadioGroupController()`. */
    controller?: {
        /** The checked radio's value. */
        getValue: () => string | null;
        /** Checks a radio, as a user would. Disabled radios and read-only groups ignore it. */
        setValue: (value: string | null, details?: Details) => boolean;
        /** Moves focus to the checked radio, or the first one. */
        focus: () => void;
    } | undefined;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: RadioGroupOptions;
        state: import("./radio-api.js").RadioGroupStore;
        api: RadioGroupApi;
        slots: {
            group: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").BaseSlotProps, NoInfer<{
                value: string | null;
                disabled: boolean;
                readOnly: boolean;
                required: boolean;
            }>>;
            root: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<RadioState>>;
            input: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, {}>;
            indicator: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<IndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<RadioState>>;
        };
    };
    name: string;
    id: string;
    get: () => import("./radio-api.js").RadioGroupStore;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: RadioGroupApi;
    part: <S extends "group" | "input" | "root" | "indicator">(slot: S, props?: import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").BaseSlotProps, NoInfer<{
            value: string | null;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
        }>>;
        root: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<RadioState>>;
        input: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, {}>;
        indicator: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<IndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<RadioState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<import("./radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").BaseSlotProps, NoInfer<{
            value: string | null;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
        }>>;
        root: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<RadioState>>;
        input: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, {}>;
        indicator: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<IndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<RadioState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<RadioGroupApi>) => void;
    preview(next: {
        /** The checked radio's value. Pass it to control the group. `null` checks nothing. */
        value?: string | null | undefined;
        /** The radio checked at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: string | null | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string | null, details: ChangeDetails<RadioGroupValueChangeReason>) => void) | undefined;
        /** Disables every radio like native ones: they can't be focused or changed, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the items focusable and the value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until an item is checked, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the group submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the group isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /** Checks radios from anywhere. Create one with `createRadioGroupController()`. */
        controller?: {
            /** The checked radio's value. */
            getValue: () => string | null;
            /** Checks a radio, as a user would. Disabled radios and read-only groups ignore it. */
            setValue: (value: string | null, details?: Details) => boolean;
            /** Moves focus to the checked radio, or the first one. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): import("./radio-api.js").RadioGroupStore | undefined;
    readonly derives: boolean;
    view<T>(state: import("./radio-api.js").RadioGroupStore, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The checked radio's value. Pass it to control the group. `null` checks nothing. */
        value?: string | null | undefined;
        /** The radio checked at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: string | null | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string | null, details: ChangeDetails<RadioGroupValueChangeReason>) => void) | undefined;
        /** Disables every radio like native ones: they can't be focused or changed, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the items focusable and the value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until an item is checked, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the group submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the group isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /** Checks radios from anywhere. Create one with `createRadioGroupController()`. */
        controller?: {
            /** The checked radio's value. */
            getValue: () => string | null;
            /** Checks a radio, as a user would. Disabled radios and read-only groups ignore it. */
            setValue: (value: string | null, details?: Details) => boolean;
            /** Moves focus to the checked radio, or the first one. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /** The checked radio's value. Pass it to control the group. `null` checks nothing. */
        value?: string | null | undefined;
        /** The radio checked at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: string | null | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string | null, details: ChangeDetails<RadioGroupValueChangeReason>) => void) | undefined;
        /** Disables every radio like native ones: they can't be focused or changed, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the items focusable and the value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until an item is checked, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the group submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the group isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /** Checks radios from anywhere. Create one with `createRadioGroupController()`. */
        controller?: {
            /** The checked radio's value. */
            getValue: () => string | null;
            /** Checks a radio, as a user would. Disabled radios and read-only groups ignore it. */
            setValue: (value: string | null, details?: Details) => boolean;
            /** Moves focus to the checked radio, or the first one. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }) => import("./radio-api.js").RadioGroupStore;
    follow(current: () => {
        /** The checked radio's value. Pass it to control the group. `null` checks nothing. */
        value?: string | null | undefined;
        /** The radio checked at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: string | null | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string | null, details: ChangeDetails<RadioGroupValueChangeReason>) => void) | undefined;
        /** Disables every radio like native ones: they can't be focused or changed, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the items focusable and the value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until an item is checked, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the group submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the group isn't inside that form. */
        form?: string;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /** Checks radios from anywhere. Create one with `createRadioGroupController()`. */
        controller?: {
            /** The checked radio's value. */
            getValue: () => string | null;
            /** Checks a radio, as a user would. Disabled radios and read-only groups ignore it. */
            setValue: (value: string | null, details?: Details) => boolean;
            /** Moves focus to the checked radio, or the first one. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: import("./radio-api.js").RadioGroupStore, before?: RadioGroupOptions | undefined) => Partial<import("./radio-api.js").RadioGroupStore> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        group: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, import("../../index.js").BaseSlotProps, NoInfer<{
            value: string | null;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
        }>>;
        root: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<RadioState>>;
        input: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, {}>;
        indicator: import("../../index.js").SlotDefinition<import("./radio-api.js").RadioGroupStore, RadioGroupApi, NoInfer<IndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<RadioState>>;
    };
};
/**
 * The type of `radioGroup`.
 * @stable
 */
interface RadioGroupPrimitive extends WithGeneric<typeof radioGroupPrimitive, RadioGroupGeneric> {
}
/**
 * The radio group primitive, with the slots `group`, `root`, `input`,
 * `indicator`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const radioGroup: RadioGroupPrimitive;
export { createRadioGroupController, radioGroup, type RadioGroupApi, type RadioGroupChangeOptions, type RadioGroupController, type RadioGroupOptions, type RadioGroupPrimitive, type RadioGroupState, type RadioGroupValueChangeReason, type RadioIndicatorProps, type RadioIndicatorState, type RadioProps, type RadioState, };

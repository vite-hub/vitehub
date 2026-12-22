import type { CheckedState } from "../../foundation/forms/toggle-control.js";
import type { ChangeDetails, ChangeOptions } from "../../foundation/kernel/details.js";
import type { PrimitiveContext, PrimitiveGeneric, PrimitiveOptions, WithGeneric } from "../../foundation/kernel/primitive-types.js";
/**
 * The state of a checkbox that controls a group: checked when every value is
 * selected, unchecked when none is, and indeterminate in between.
 */
declare function groupChecked(selected: readonly string[], all: readonly string[]): boolean | "indeterminate";
/**
 * Why a checkbox group's value wants to change.
 * @stable
 */
type CheckboxGroupValueChangeReason = "item-press" | "reset" | "restore" | "imperative";
/**
 * Options for every write method on a controller.
 * @stable
 */
type CheckboxGroupChangeOptions = ChangeOptions<CheckboxGroupValueChangeReason>;
type Details = CheckboxGroupChangeOptions;
/**
 * Checks and inspects a checkbox group from outside it. Pass it as the `controller` option.
 * @stable
 */
declare function createCheckboxGroupController<T extends string = string>(): {
    /** The checked values. */
    getValue: () => T[];
    /** Sets the checked values, as a user would. A disabled group ignores it. */
    setValue: (value: T[], details?: Details) => boolean;
    /** Moves focus to the first enabled checkbox. */
    focus: () => void;
};
/**
 * A controller from `createCheckboxGroupController()`. Pass it as the
 * `controller` option.
 * @stable
 */
type CheckboxGroupController<T extends string = string> = ReturnType<typeof createCheckboxGroupController<T>>;
/**
 * The options `checkboxGroup` takes. A component takes them as props on its
 * root.
 * @stable
 */
type CheckboxGroupOptions<T extends string = string> = {
    /** The checked checkboxes' values. Pass it to control the group. */
    value?: T[];
    /**
     * The values checked at first, when uncontrolled. A form reset returns to them.
     * @defaultValue []
     */
    defaultValue?: T[];
    /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: T[], details: ChangeDetails<CheckboxGroupValueChangeReason>) => void;
    /**
     * Every value a parent checkbox checks. Without it, the parent checks the
     * checkboxes in the group. Pass it to render the parent right on the server.
     */
    allValues?: T[];
    /** Disables every checkbox in the group, and leaves them out of the form. */
    disabled?: boolean;
    /** Makes every checkbox in the group read-only: focusable and submitted, but presses don't change it. */
    readOnly?: boolean;
    /** Blocks form submission until at least one checkbox is checked, with the browser's own message. */
    required?: boolean;
    /** The name every checkbox in the group submits under. */
    name?: string;
    /** The id of a form to belong to, when the group isn't inside that form. */
    form?: string;
    /** Checks values from anywhere. Create one with `createCheckboxGroupController()`. */
    controller?: CheckboxGroupController<T>;
} & PrimitiveOptions;
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type CheckboxGroupState = {
    /** The checked values. */
    value: string[];
    /** Whether the group is disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether the group is read-only: its checkboxes stay focusable and submitted, but presses don't change them. */
    readOnly: boolean;
    /** Whether a form won't submit until at least one of its checkboxes is checked. */
    required: boolean;
};
type GroupState = {
    value: string[];
    initial: string[];
    allValues: string[] | undefined;
    disabled: boolean;
    readOnly: boolean;
    required: boolean;
    name: string | undefined;
    form: string | undefined;
    formDisabled: boolean;
    children: string[];
    enabled: string[];
    ids: string;
};
declare function checkboxGroupApiBody(context: PrimitiveContext<CheckboxGroupOptions, GroupState, string>): {
    id: string;
    getValue: () => string[];
    setValue: (value: string[], { reason, event }?: Details) => boolean;
    focus: () => void | undefined;
    name: () => string | undefined;
    form: () => string | undefined;
    disabled: () => boolean;
    readOnly: () => boolean;
    checked: (value: string) => boolean;
    parentChecked: () => boolean | "indeterminate";
    setChild(value: string, checked: boolean, details: {
        reason: CheckboxGroupValueChangeReason;
        event?: Event;
    }): boolean;
    allEnabledChecked(): boolean;
    formOwner: () => HTMLFormElement | null;
    setAll(checked: boolean, { reason, event, }?: {
        reason?: CheckboxGroupValueChangeReason;
        event?: Event;
    }): boolean;
    childIds: () => string;
    register(value: string, el: HTMLElement, isDisabled: () => boolean): () => void;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    internal: {
        parentCheckedIn: (value: readonly string[]) => boolean | "indeterminate";
        items: () => {
            value: string;
            element: HTMLElement | undefined;
            disabled: boolean;
        }[];
        reset(): void;
        restore(saved: string): void;
        setFormDisabled(formDisabled: boolean): void;
        refreshChildren: () => void;
        anchor: () => HTMLElement | undefined;
    };
};
/**
 * `checkboxGroup`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface CheckboxGroupApi extends ReturnType<typeof checkboxGroupApiBody> {
}
interface CheckboxGroupGeneric extends PrimitiveGeneric {
    T: string;
    options: CheckboxGroupOptions<this["T"] & string>;
}
declare const checkboxGroupPrimitive: ((initialOptions: {
    /** The checked checkboxes' values. Pass it to control the group. */
    value?: string[] | undefined;
    /**
     * The values checked at first, when uncontrolled. A form reset returns to them.
     * @defaultValue []
     */
    defaultValue?: string[] | undefined;
    /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: ((value: string[], details: ChangeDetails<CheckboxGroupValueChangeReason>) => void) | undefined;
    /**
     * Every value a parent checkbox checks. Without it, the parent checks the
     * checkboxes in the group. Pass it to render the parent right on the server.
     */
    allValues?: string[] | undefined;
    /** Disables every checkbox in the group, and leaves them out of the form. */
    disabled?: boolean;
    /** Makes every checkbox in the group read-only: focusable and submitted, but presses don't change it. */
    readOnly?: boolean;
    /** Blocks form submission until at least one checkbox is checked, with the browser's own message. */
    required?: boolean;
    /** The name every checkbox in the group submits under. */
    name?: string;
    /** The id of a form to belong to, when the group isn't inside that form. */
    form?: string;
    /** Checks values from anywhere. Create one with `createCheckboxGroupController()`. */
    controller?: {
        /** The checked values. */
        getValue: () => string[];
        /** Sets the checked values, as a user would. A disabled group ignores it. */
        setValue: (value: string[], details?: Details) => boolean;
        /** Moves focus to the first enabled checkbox. */
        focus: () => void;
    } | undefined;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: CheckboxGroupOptions<string>;
        state: GroupState;
        api: CheckboxGroupApi;
        slots: {
            group: import("../../index.js").SlotDefinition<GroupState, CheckboxGroupApi, import("../../index.js").BaseSlotProps, NoInfer<CheckboxGroupState>>;
            "group-input": import("../../index.js").SlotDefinition<GroupState, CheckboxGroupApi, import("../../index.js").BaseSlotProps, {}>;
        };
    };
    name: string;
    id: string;
    get: () => GroupState;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: CheckboxGroupApi;
    part: <S extends "group" | "group-input">(slot: S, props?: import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<GroupState, CheckboxGroupApi, import("../../index.js").BaseSlotProps, NoInfer<CheckboxGroupState>>;
        "group-input": import("../../index.js").SlotDefinition<GroupState, CheckboxGroupApi, import("../../index.js").BaseSlotProps, {}>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<GroupState, CheckboxGroupApi, import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<GroupState, CheckboxGroupApi, import("../../index.js").BaseSlotProps, NoInfer<CheckboxGroupState>>;
        "group-input": import("../../index.js").SlotDefinition<GroupState, CheckboxGroupApi, import("../../index.js").BaseSlotProps, {}>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<CheckboxGroupApi>) => void;
    preview(next: {
        /** The checked checkboxes' values. Pass it to control the group. */
        value?: string[] | undefined;
        /**
         * The values checked at first, when uncontrolled. A form reset returns to them.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<CheckboxGroupValueChangeReason>) => void) | undefined;
        /**
         * Every value a parent checkbox checks. Without it, the parent checks the
         * checkboxes in the group. Pass it to render the parent right on the server.
         */
        allValues?: string[] | undefined;
        /** Disables every checkbox in the group, and leaves them out of the form. */
        disabled?: boolean;
        /** Makes every checkbox in the group read-only: focusable and submitted, but presses don't change it. */
        readOnly?: boolean;
        /** Blocks form submission until at least one checkbox is checked, with the browser's own message. */
        required?: boolean;
        /** The name every checkbox in the group submits under. */
        name?: string;
        /** The id of a form to belong to, when the group isn't inside that form. */
        form?: string;
        /** Checks values from anywhere. Create one with `createCheckboxGroupController()`. */
        controller?: {
            /** The checked values. */
            getValue: () => string[];
            /** Sets the checked values, as a user would. A disabled group ignores it. */
            setValue: (value: string[], details?: Details) => boolean;
            /** Moves focus to the first enabled checkbox. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): GroupState | undefined;
    readonly derives: boolean;
    view<T>(state: GroupState, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The checked checkboxes' values. Pass it to control the group. */
        value?: string[] | undefined;
        /**
         * The values checked at first, when uncontrolled. A form reset returns to them.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<CheckboxGroupValueChangeReason>) => void) | undefined;
        /**
         * Every value a parent checkbox checks. Without it, the parent checks the
         * checkboxes in the group. Pass it to render the parent right on the server.
         */
        allValues?: string[] | undefined;
        /** Disables every checkbox in the group, and leaves them out of the form. */
        disabled?: boolean;
        /** Makes every checkbox in the group read-only: focusable and submitted, but presses don't change it. */
        readOnly?: boolean;
        /** Blocks form submission until at least one checkbox is checked, with the browser's own message. */
        required?: boolean;
        /** The name every checkbox in the group submits under. */
        name?: string;
        /** The id of a form to belong to, when the group isn't inside that form. */
        form?: string;
        /** Checks values from anywhere. Create one with `createCheckboxGroupController()`. */
        controller?: {
            /** The checked values. */
            getValue: () => string[];
            /** Sets the checked values, as a user would. A disabled group ignores it. */
            setValue: (value: string[], details?: Details) => boolean;
            /** Moves focus to the first enabled checkbox. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /** The checked checkboxes' values. Pass it to control the group. */
        value?: string[] | undefined;
        /**
         * The values checked at first, when uncontrolled. A form reset returns to them.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<CheckboxGroupValueChangeReason>) => void) | undefined;
        /**
         * Every value a parent checkbox checks. Without it, the parent checks the
         * checkboxes in the group. Pass it to render the parent right on the server.
         */
        allValues?: string[] | undefined;
        /** Disables every checkbox in the group, and leaves them out of the form. */
        disabled?: boolean;
        /** Makes every checkbox in the group read-only: focusable and submitted, but presses don't change it. */
        readOnly?: boolean;
        /** Blocks form submission until at least one checkbox is checked, with the browser's own message. */
        required?: boolean;
        /** The name every checkbox in the group submits under. */
        name?: string;
        /** The id of a form to belong to, when the group isn't inside that form. */
        form?: string;
        /** Checks values from anywhere. Create one with `createCheckboxGroupController()`. */
        controller?: {
            /** The checked values. */
            getValue: () => string[];
            /** Sets the checked values, as a user would. A disabled group ignores it. */
            setValue: (value: string[], details?: Details) => boolean;
            /** Moves focus to the first enabled checkbox. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }) => GroupState;
    follow(current: () => {
        /** The checked checkboxes' values. Pass it to control the group. */
        value?: string[] | undefined;
        /**
         * The values checked at first, when uncontrolled. A form reset returns to them.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when a user or a form reset wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<CheckboxGroupValueChangeReason>) => void) | undefined;
        /**
         * Every value a parent checkbox checks. Without it, the parent checks the
         * checkboxes in the group. Pass it to render the parent right on the server.
         */
        allValues?: string[] | undefined;
        /** Disables every checkbox in the group, and leaves them out of the form. */
        disabled?: boolean;
        /** Makes every checkbox in the group read-only: focusable and submitted, but presses don't change it. */
        readOnly?: boolean;
        /** Blocks form submission until at least one checkbox is checked, with the browser's own message. */
        required?: boolean;
        /** The name every checkbox in the group submits under. */
        name?: string;
        /** The id of a form to belong to, when the group isn't inside that form. */
        form?: string;
        /** Checks values from anywhere. Create one with `createCheckboxGroupController()`. */
        controller?: {
            /** The checked values. */
            getValue: () => string[];
            /** Sets the checked values, as a user would. A disabled group ignores it. */
            setValue: (value: string[], details?: Details) => boolean;
            /** Moves focus to the first enabled checkbox. */
            focus: () => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: GroupState, before?: CheckboxGroupOptions<string> | undefined) => Partial<GroupState> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        group: import("../../index.js").SlotDefinition<GroupState, CheckboxGroupApi, import("../../index.js").BaseSlotProps, NoInfer<CheckboxGroupState>>;
        "group-input": import("../../index.js").SlotDefinition<GroupState, CheckboxGroupApi, import("../../index.js").BaseSlotProps, {}>;
    };
};
/**
 * The type of `checkboxGroup`.
 * @stable
 */
interface CheckboxGroupPrimitive extends WithGeneric<typeof checkboxGroupPrimitive, CheckboxGroupGeneric> {
}
/**
 * The checkbox group primitive, with the slots `group`, `group-input`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const checkboxGroup: CheckboxGroupPrimitive;
export { checkboxGroup, type CheckboxGroupApi, type CheckboxGroupChangeOptions, type CheckboxGroupController, type CheckboxGroupGeneric, type CheckboxGroupOptions, type CheckboxGroupPrimitive, type CheckboxGroupState, type CheckboxGroupValueChangeReason, type CheckedState, createCheckboxGroupController, groupChecked, };

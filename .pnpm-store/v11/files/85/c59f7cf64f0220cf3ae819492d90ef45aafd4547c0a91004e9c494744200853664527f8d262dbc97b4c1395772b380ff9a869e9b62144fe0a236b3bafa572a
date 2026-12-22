import type { CheckboxGroupApi, CheckedState } from "./checkbox-group.js";
import type { Named, PrimitiveContext, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
import { type CheckboxChangeOptions, type CheckboxState, type ToggleOptions, type ToggleState } from "../../foundation/forms/toggle-control.js";
type Details = CheckboxChangeOptions;
/**
 * Toggles and inspects a checkbox from outside it. Pass it as the `controller` option.
 * @stable
 */
declare function createCheckboxController(): {
    /** Checks it, or unchecks it. An indeterminate checkbox becomes checked. */
    toggle: (details?: Details) => boolean;
    /** Whether it's checked: `true`, `false` or `"indeterminate"`. */
    getChecked: () => CheckedState;
    /** Sets whether it's checked, as a user would. */
    setChecked: (checked: CheckedState, details?: Details) => boolean;
    /** Moves focus to it. */
    focus: () => void;
};
/**
 * A controller from `createCheckboxController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type CheckboxController = ReturnType<typeof createCheckboxController>;
/**
 * The options `checkbox` takes. A component takes them as props on its root.
 * @stable
 */
type CheckboxOptions = ToggleOptions<CheckedState> & {
    /** Toggles it from anywhere. Create one with `createCheckboxController()`. */
    controller?: CheckboxController;
    /**
     * Makes it the parent of its group: it checks or unchecks every checkbox in
     * the group, and shows checked, unchecked or indeterminate from them.
     * @defaultValue false
     */
    parent?: boolean;
} & PrimitiveOptions;
/** What adapters pass on top: the group a checkbox belongs to, found from context. */
type CheckboxInternalOptions = CheckboxOptions & {
    group?: () => CheckboxGroupApi | undefined;
    groupValue?: readonly string[];
};
/**
 * The props the `indicator` slot of `checkbox` takes.
 * @stable
 */
type CheckboxIndicatorProps = {
    /**
     * Whether the indicator stays in the page while unchecked, so it can be styled
     * or animated in both states.
     * @defaultValue false
     */
    keepMounted?: boolean;
};
/**
 * The state the `indicator` slot of `checkbox` hands `render` functions and
 * state-based class names.
 * @stable
 */
type CheckboxIndicatorState = CheckboxState;
type CheckboxToggleState = ToggleState & {
    exiting: boolean;
    controls: string | undefined;
};
declare function checkboxApiBody(context: PrimitiveContext<CheckboxInternalOptions, CheckboxToggleState, string>): {
    isChanged: () => boolean;
    internal: {
        joinGroup(el: HTMLElement): () => void;
        finishExit(): void;
        write: (checked: CheckedState) => boolean;
        restore(saved: string): void;
        reset(): void;
        setFormDisabled(formDisabled: boolean): void;
        setElement(el: HTMLElement): void;
        root: () => HTMLElement | undefined;
    };
    getChecked: () => CheckedState;
    setChecked: (checked: CheckedState, details?: CheckboxChangeOptions) => boolean;
    toggle(details?: CheckboxChangeOptions): boolean;
    focus: () => void | undefined;
    form: () => HTMLFormElement | null | undefined;
};
/**
 * `checkbox`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface CheckboxApi extends ReturnType<typeof checkboxApiBody> {
}
declare const checkboxPrimitive: ((initialOptions: ToggleOptions<CheckedState> & {
    /** Toggles it from anywhere. Create one with `createCheckboxController()`. */
    controller?: CheckboxController;
    /**
     * Makes it the parent of its group: it checks or unchecks every checkbox in
     * the group, and shows checked, unchecked or indeterminate from them.
     * @defaultValue false
     */
    parent?: boolean;
} & PrimitiveOptions & {
    group?: () => CheckboxGroupApi | undefined;
    groupValue?: readonly string[];
} & {
    id: string;
}) => {
    types: {
        options: CheckboxInternalOptions;
        state: CheckboxToggleState;
        api: CheckboxApi;
        slots: {
            root: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, import("../../index.js").BaseSlotProps, NoInfer<CheckboxState>>;
            input: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, import("../../index.js").BaseSlotProps, {}>;
            indicator: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, NoInfer<CheckboxIndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<CheckboxState>>;
        };
    };
    name: string;
    id: string;
    get: () => CheckboxToggleState;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: CheckboxApi;
    part: <S extends "input" | "root" | "indicator">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, import("../../index.js").BaseSlotProps, NoInfer<CheckboxState>>;
        input: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, import("../../index.js").BaseSlotProps, {}>;
        indicator: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, NoInfer<CheckboxIndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<CheckboxState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<CheckboxToggleState, CheckboxApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, import("../../index.js").BaseSlotProps, NoInfer<CheckboxState>>;
        input: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, import("../../index.js").BaseSlotProps, {}>;
        indicator: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, NoInfer<CheckboxIndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<CheckboxState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<CheckboxApi>) => void;
    preview(next: ToggleOptions<CheckedState> & {
        /** Toggles it from anywhere. Create one with `createCheckboxController()`. */
        controller?: CheckboxController;
        /**
         * Makes it the parent of its group: it checks or unchecks every checkbox in
         * the group, and shows checked, unchecked or indeterminate from them.
         * @defaultValue false
         */
        parent?: boolean;
    } & PrimitiveOptions & {
        group?: () => CheckboxGroupApi | undefined;
        groupValue?: readonly string[];
    } & {
        id: string;
    }, rendering?: boolean): CheckboxToggleState | undefined;
    readonly derives: boolean;
    view<T>(state: CheckboxToggleState, read: () => T, around?: Record<string, object>): T;
    setOptions(next: ToggleOptions<CheckedState> & {
        /** Toggles it from anywhere. Create one with `createCheckboxController()`. */
        controller?: CheckboxController;
        /**
         * Makes it the parent of its group: it checks or unchecks every checkbox in
         * the group, and shows checked, unchecked or indeterminate from them.
         * @defaultValue false
         */
        parent?: boolean;
    } & PrimitiveOptions & {
        group?: () => CheckboxGroupApi | undefined;
        groupValue?: readonly string[];
    } & {
        id: string;
    }): void;
    startState: (next: ToggleOptions<CheckedState> & {
        /** Toggles it from anywhere. Create one with `createCheckboxController()`. */
        controller?: CheckboxController;
        /**
         * Makes it the parent of its group: it checks or unchecks every checkbox in
         * the group, and shows checked, unchecked or indeterminate from them.
         * @defaultValue false
         */
        parent?: boolean;
    } & PrimitiveOptions & {
        group?: () => CheckboxGroupApi | undefined;
        groupValue?: readonly string[];
    } & {
        id: string;
    }) => CheckboxToggleState;
    follow(current: () => ToggleOptions<CheckedState> & {
        /** Toggles it from anywhere. Create one with `createCheckboxController()`. */
        controller?: CheckboxController;
        /**
         * Makes it the parent of its group: it checks or unchecks every checkbox in
         * the group, and shows checked, unchecked or indeterminate from them.
         * @defaultValue false
         */
        parent?: boolean;
    } & PrimitiveOptions & {
        group?: () => CheckboxGroupApi | undefined;
        groupValue?: readonly string[];
    } & {
        id: string;
    }): (state?: CheckboxToggleState, before?: CheckboxInternalOptions | undefined) => Partial<CheckboxToggleState> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, import("../../index.js").BaseSlotProps, NoInfer<CheckboxState>>;
        input: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, import("../../index.js").BaseSlotProps, {}>;
        indicator: import("../../index.js").SlotDefinition<CheckboxToggleState, CheckboxApi, NoInfer<CheckboxIndicatorProps> & import("../../index.js").BaseSlotProps, NoInfer<CheckboxState>>;
    };
};
/**
 * The type of `checkbox`.
 * @stable
 */
interface CheckboxPrimitive extends Named<typeof checkboxPrimitive> {
}
/**
 * The checkbox primitive, with the slots `root`, `input`, `indicator`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const checkbox: CheckboxPrimitive;
export { checkbox, type CheckboxApi, type CheckboxController, type CheckboxIndicatorProps, type CheckboxIndicatorState, type CheckboxOptions, type CheckboxPrimitive, createCheckboxController, };
export { checkboxGroup, type CheckboxGroupApi, type CheckboxGroupChangeOptions, type CheckboxGroupController, type CheckboxGroupOptions, type CheckboxGroupPrimitive, type CheckboxGroupState, type CheckboxGroupValueChangeReason, type CheckedState, createCheckboxGroupController, } from "./checkbox-group.js";
export type { CheckboxCheckedChangeReason, CheckboxChangeOptions, CheckboxState, } from "../../foundation/forms/toggle-control.js";

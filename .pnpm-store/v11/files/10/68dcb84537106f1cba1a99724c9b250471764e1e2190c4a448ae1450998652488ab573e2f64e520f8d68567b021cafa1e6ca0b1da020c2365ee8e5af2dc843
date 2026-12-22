import { type RovingScope } from "../../foundation/focus/roving-scope.js";
import { type ChangeDetails, type ChangeOptions } from "../../foundation/kernel/details.js";
import type { PrimitiveContext, PrimitiveGeneric, PrimitiveOptions, WithGeneric } from "../../foundation/kernel/primitive-types.js";
/**
 * Why the pressed toggles changed: a toggle was pressed, or a controller or `api` call changed them.
 * @stable
 */
type ToggleGroupValueChangeReason = "item-press" | "imperative";
/**
 * Options for every write method on a controller.
 * @stable
 */
type ToggleGroupChangeOptions = ChangeOptions<ToggleGroupValueChangeReason>;
/**
 * Presses and inspects toggles from outside the group: a keyboard shortcut, a
 * "Reset formatting" button or a test. Pass it as the `controller` option.
 * @stable
 */
declare function createToggleGroupController<T extends string = string>(): {
    /** The pressed toggles' values, in the order they appear. */
    getValue: () => T[];
    /** Sets the pressed toggles. Only the first counts unless `multiple` is set. Returns false when canceled. */
    setValue: (value: T[], options?: ToggleGroupChangeOptions) => boolean;
    /** Whether a toggle is pressed. */
    isPressed: (value: T) => boolean;
    /** Presses a toggle, or unpresses a pressed one, as a user would. Disabled toggles and `deselectable={false}` refuse it. */
    toggle: (value: T, options?: ToggleGroupChangeOptions) => boolean;
    /** Moves focus to a toggle, or to the one that holds the group's tab stop. */
    focus: (value?: T) => void;
};
/**
 * A controller from `createToggleGroupController()`. Pass it as the
 * `controller` option.
 * @stable
 */
type ToggleGroupController<T extends string = string> = ReturnType<typeof createToggleGroupController<T>>;
/**
 * Which way the toggles run, which picks the arrow keys that move between
 * them.
 * @stable
 */
type ToggleGroupOrientation = "horizontal" | "vertical";
/**
 * The options `toggleGroup` takes. A component takes them as props on its
 * root.
 * @stable
 */
type ToggleGroupOptions<T extends string = string> = {
    /** The pressed toggles' values. Pass it to control the group. */
    value?: T[];
    /**
     * The toggles pressed at first, when uncontrolled.
     * @defaultValue []
     */
    defaultValue?: T[];
    /** Runs when a toggle wants to be pressed or unpressed. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: T[], details: ChangeDetails<ToggleGroupValueChangeReason>) => void;
    /**
     * Whether several toggles can be pressed at once. Otherwise pressing one unpresses the others.
     * @defaultValue false
     */
    multiple?: boolean;
    /**
     * Whether the pressed toggle can be unpressed when only one may be pressed.
     * With `false`, one toggle stays pressed once any is, though `setValue([])`
     * still clears it. Ignored with `multiple`.
     * @defaultValue true
     */
    deselectable?: boolean;
    /**
     * Stops every toggle from being pressed. They stay focusable with
     * `aria-disabled`, so the group keeps its tab stop and stays discoverable.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Which arrow keys move between toggles: left and right, or up and down.
     * @defaultValue "horizontal"
     */
    orientation?: ToggleGroupOrientation;
    /**
     * Whether arrow keys wrap from the last toggle to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /** Presses toggles from anywhere. Create one with `createToggleGroupController()`. */
    controller?: ToggleGroupController<T>;
} & PrimitiveOptions;
/**
 * What adapters pass on top: the toolbar the group sits in, whose arrow keys
 * and tab stop its toggles join.
 */
type ToggleGroupInternalOptions<T extends string = string> = ToggleGroupOptions<T> & {
    toolbar?: () => RovingScope | undefined;
};
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type ToggleGroupState<T extends string = string> = {
    /** The pressed toggles' values. */
    value: T[];
    /** Whether several toggles can be pressed at once. */
    multiple: boolean;
    /** Whether the whole group is disabled, by its `disabled` option or a disabled fieldset around it. */
    disabled: boolean;
    /** The group's `orientation` option, or `"horizontal"` when it's unset or invalid. */
    orientation: ToggleGroupOrientation;
};
type State = {
    value: string[];
    multiple: boolean;
    deselectable: boolean;
    disabled: boolean;
    formDisabled: boolean;
    orientation: ToggleGroupOrientation;
    stop: string | null;
    scopeDisabled: boolean;
};
type Item = {
    key: string;
    el: HTMLElement;
    disabled: () => boolean;
    hear?: (pressed: boolean, options: {
        reason?: "press";
        event?: Event;
    }) => boolean;
};
/** The value after pressing or unpressing one toggle, in document order. */
declare function nextValue(value: readonly string[], key: string, pressed: boolean, { multiple, order }: {
    multiple: boolean;
    order: readonly string[];
}): string[];
declare function toggleGroupApiBody(context: PrimitiveContext<ToggleGroupInternalOptions, State, string>): {
    getValue: () => string[];
    setValue(value: string[], { reason, event }?: ToggleGroupChangeOptions): boolean;
    isPressed: (key: string) => boolean;
    toggle: (value: string, details?: ToggleGroupChangeOptions) => boolean;
    focus(value?: string): void;
    internal: {
        allows: (key: string, pressed: boolean) => boolean;
        press: (key: string, pressed: boolean, details: ToggleGroupChangeOptions) => boolean;
        disabled: () => boolean;
        orientation: () => ToggleGroupOrientation;
        subscribe: (listener: import("../../index.js").Listener) => () => void;
        scope: () => RovingScope;
        inToolbar: () => boolean;
        elementOf: (key: string) => HTMLElement | undefined;
        items: () => {
            value: string;
            element: HTMLElement;
            disabled: boolean;
        }[];
        register(key: string, rovingKey: string, el: HTMLElement, disabled: () => boolean, hear?: Item["hear"]): () => void;
    };
};
/**
 * `toggleGroup`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface ToggleGroupApi extends ReturnType<typeof toggleGroupApiBody> {
}
interface ToggleGroupGeneric extends PrimitiveGeneric {
    T: string;
    options: ToggleGroupInternalOptions<this["T"] & string>;
    state: ToggleGroupStates<this["T"] & string>;
}
type ToggleGroupStates<T extends string> = {
    group: ToggleGroupState<T>;
};
declare const toggleGroupPrimitive: ((initialOptions: {
    /** The pressed toggles' values. Pass it to control the group. */
    value?: string[] | undefined;
    /**
     * The toggles pressed at first, when uncontrolled.
     * @defaultValue []
     */
    defaultValue?: string[] | undefined;
    /** Runs when a toggle wants to be pressed or unpressed. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: ((value: string[], details: ChangeDetails<ToggleGroupValueChangeReason>) => void) | undefined;
    /**
     * Whether several toggles can be pressed at once. Otherwise pressing one unpresses the others.
     * @defaultValue false
     */
    multiple?: boolean;
    /**
     * Whether the pressed toggle can be unpressed when only one may be pressed.
     * With `false`, one toggle stays pressed once any is, though `setValue([])`
     * still clears it. Ignored with `multiple`.
     * @defaultValue true
     */
    deselectable?: boolean;
    /**
     * Stops every toggle from being pressed. They stay focusable with
     * `aria-disabled`, so the group keeps its tab stop and stays discoverable.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Which arrow keys move between toggles: left and right, or up and down.
     * @defaultValue "horizontal"
     */
    orientation?: ToggleGroupOrientation;
    /**
     * Whether arrow keys wrap from the last toggle to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /** Presses toggles from anywhere. Create one with `createToggleGroupController()`. */
    controller?: {
        /** The pressed toggles' values, in the order they appear. */
        getValue: () => string[];
        /** Sets the pressed toggles. Only the first counts unless `multiple` is set. Returns false when canceled. */
        setValue: (value: string[], options?: ToggleGroupChangeOptions) => boolean;
        /** Whether a toggle is pressed. */
        isPressed: (value: string) => boolean;
        /** Presses a toggle, or unpresses a pressed one, as a user would. Disabled toggles and `deselectable={false}` refuse it. */
        toggle: (value: string, options?: ToggleGroupChangeOptions) => boolean;
        /** Moves focus to a toggle, or to the one that holds the group's tab stop. */
        focus: (value?: string | undefined) => void;
    } | undefined;
} & PrimitiveOptions & {
    toolbar?: () => RovingScope | undefined;
} & {
    id: string;
}) => {
    types: {
        options: ToggleGroupInternalOptions<string>;
        state: State;
        api: ToggleGroupApi;
        slots: {
            group: import("../../index.js").SlotDefinition<State, ToggleGroupApi, import("../../index.js").BaseSlotProps, NoInfer<ToggleGroupState<string>>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: ToggleGroupApi;
    part: <S extends "group">(slot: S, props?: import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<State, ToggleGroupApi, import("../../index.js").BaseSlotProps, NoInfer<ToggleGroupState<string>>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, ToggleGroupApi, import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<State, ToggleGroupApi, import("../../index.js").BaseSlotProps, NoInfer<ToggleGroupState<string>>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<ToggleGroupApi>) => void;
    preview(next: {
        /** The pressed toggles' values. Pass it to control the group. */
        value?: string[] | undefined;
        /**
         * The toggles pressed at first, when uncontrolled.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when a toggle wants to be pressed or unpressed. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<ToggleGroupValueChangeReason>) => void) | undefined;
        /**
         * Whether several toggles can be pressed at once. Otherwise pressing one unpresses the others.
         * @defaultValue false
         */
        multiple?: boolean;
        /**
         * Whether the pressed toggle can be unpressed when only one may be pressed.
         * With `false`, one toggle stays pressed once any is, though `setValue([])`
         * still clears it. Ignored with `multiple`.
         * @defaultValue true
         */
        deselectable?: boolean;
        /**
         * Stops every toggle from being pressed. They stay focusable with
         * `aria-disabled`, so the group keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Which arrow keys move between toggles: left and right, or up and down.
         * @defaultValue "horizontal"
         */
        orientation?: ToggleGroupOrientation;
        /**
         * Whether arrow keys wrap from the last toggle to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /** Presses toggles from anywhere. Create one with `createToggleGroupController()`. */
        controller?: {
            /** The pressed toggles' values, in the order they appear. */
            getValue: () => string[];
            /** Sets the pressed toggles. Only the first counts unless `multiple` is set. Returns false when canceled. */
            setValue: (value: string[], options?: ToggleGroupChangeOptions) => boolean;
            /** Whether a toggle is pressed. */
            isPressed: (value: string) => boolean;
            /** Presses a toggle, or unpresses a pressed one, as a user would. Disabled toggles and `deselectable={false}` refuse it. */
            toggle: (value: string, options?: ToggleGroupChangeOptions) => boolean;
            /** Moves focus to a toggle, or to the one that holds the group's tab stop. */
            focus: (value?: string | undefined) => void;
        } | undefined;
    } & PrimitiveOptions & {
        toolbar?: () => RovingScope | undefined;
    } & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The pressed toggles' values. Pass it to control the group. */
        value?: string[] | undefined;
        /**
         * The toggles pressed at first, when uncontrolled.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when a toggle wants to be pressed or unpressed. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<ToggleGroupValueChangeReason>) => void) | undefined;
        /**
         * Whether several toggles can be pressed at once. Otherwise pressing one unpresses the others.
         * @defaultValue false
         */
        multiple?: boolean;
        /**
         * Whether the pressed toggle can be unpressed when only one may be pressed.
         * With `false`, one toggle stays pressed once any is, though `setValue([])`
         * still clears it. Ignored with `multiple`.
         * @defaultValue true
         */
        deselectable?: boolean;
        /**
         * Stops every toggle from being pressed. They stay focusable with
         * `aria-disabled`, so the group keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Which arrow keys move between toggles: left and right, or up and down.
         * @defaultValue "horizontal"
         */
        orientation?: ToggleGroupOrientation;
        /**
         * Whether arrow keys wrap from the last toggle to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /** Presses toggles from anywhere. Create one with `createToggleGroupController()`. */
        controller?: {
            /** The pressed toggles' values, in the order they appear. */
            getValue: () => string[];
            /** Sets the pressed toggles. Only the first counts unless `multiple` is set. Returns false when canceled. */
            setValue: (value: string[], options?: ToggleGroupChangeOptions) => boolean;
            /** Whether a toggle is pressed. */
            isPressed: (value: string) => boolean;
            /** Presses a toggle, or unpresses a pressed one, as a user would. Disabled toggles and `deselectable={false}` refuse it. */
            toggle: (value: string, options?: ToggleGroupChangeOptions) => boolean;
            /** Moves focus to a toggle, or to the one that holds the group's tab stop. */
            focus: (value?: string | undefined) => void;
        } | undefined;
    } & PrimitiveOptions & {
        toolbar?: () => RovingScope | undefined;
    } & {
        id: string;
    }): void;
    startState: (next: {
        /** The pressed toggles' values. Pass it to control the group. */
        value?: string[] | undefined;
        /**
         * The toggles pressed at first, when uncontrolled.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when a toggle wants to be pressed or unpressed. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<ToggleGroupValueChangeReason>) => void) | undefined;
        /**
         * Whether several toggles can be pressed at once. Otherwise pressing one unpresses the others.
         * @defaultValue false
         */
        multiple?: boolean;
        /**
         * Whether the pressed toggle can be unpressed when only one may be pressed.
         * With `false`, one toggle stays pressed once any is, though `setValue([])`
         * still clears it. Ignored with `multiple`.
         * @defaultValue true
         */
        deselectable?: boolean;
        /**
         * Stops every toggle from being pressed. They stay focusable with
         * `aria-disabled`, so the group keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Which arrow keys move between toggles: left and right, or up and down.
         * @defaultValue "horizontal"
         */
        orientation?: ToggleGroupOrientation;
        /**
         * Whether arrow keys wrap from the last toggle to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /** Presses toggles from anywhere. Create one with `createToggleGroupController()`. */
        controller?: {
            /** The pressed toggles' values, in the order they appear. */
            getValue: () => string[];
            /** Sets the pressed toggles. Only the first counts unless `multiple` is set. Returns false when canceled. */
            setValue: (value: string[], options?: ToggleGroupChangeOptions) => boolean;
            /** Whether a toggle is pressed. */
            isPressed: (value: string) => boolean;
            /** Presses a toggle, or unpresses a pressed one, as a user would. Disabled toggles and `deselectable={false}` refuse it. */
            toggle: (value: string, options?: ToggleGroupChangeOptions) => boolean;
            /** Moves focus to a toggle, or to the one that holds the group's tab stop. */
            focus: (value?: string | undefined) => void;
        } | undefined;
    } & PrimitiveOptions & {
        toolbar?: () => RovingScope | undefined;
    } & {
        id: string;
    }) => State;
    follow(current: () => {
        /** The pressed toggles' values. Pass it to control the group. */
        value?: string[] | undefined;
        /**
         * The toggles pressed at first, when uncontrolled.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when a toggle wants to be pressed or unpressed. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<ToggleGroupValueChangeReason>) => void) | undefined;
        /**
         * Whether several toggles can be pressed at once. Otherwise pressing one unpresses the others.
         * @defaultValue false
         */
        multiple?: boolean;
        /**
         * Whether the pressed toggle can be unpressed when only one may be pressed.
         * With `false`, one toggle stays pressed once any is, though `setValue([])`
         * still clears it. Ignored with `multiple`.
         * @defaultValue true
         */
        deselectable?: boolean;
        /**
         * Stops every toggle from being pressed. They stay focusable with
         * `aria-disabled`, so the group keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Which arrow keys move between toggles: left and right, or up and down.
         * @defaultValue "horizontal"
         */
        orientation?: ToggleGroupOrientation;
        /**
         * Whether arrow keys wrap from the last toggle to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /** Presses toggles from anywhere. Create one with `createToggleGroupController()`. */
        controller?: {
            /** The pressed toggles' values, in the order they appear. */
            getValue: () => string[];
            /** Sets the pressed toggles. Only the first counts unless `multiple` is set. Returns false when canceled. */
            setValue: (value: string[], options?: ToggleGroupChangeOptions) => boolean;
            /** Whether a toggle is pressed. */
            isPressed: (value: string) => boolean;
            /** Presses a toggle, or unpresses a pressed one, as a user would. Disabled toggles and `deselectable={false}` refuse it. */
            toggle: (value: string, options?: ToggleGroupChangeOptions) => boolean;
            /** Moves focus to a toggle, or to the one that holds the group's tab stop. */
            focus: (value?: string | undefined) => void;
        } | undefined;
    } & PrimitiveOptions & {
        toolbar?: () => RovingScope | undefined;
    } & {
        id: string;
    }): (state?: State, before?: ToggleGroupInternalOptions<string> | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        group: import("../../index.js").SlotDefinition<State, ToggleGroupApi, import("../../index.js").BaseSlotProps, NoInfer<ToggleGroupState<string>>>;
    };
};
/**
 * The type of `toggleGroup`.
 * @stable
 */
interface ToggleGroupPrimitive extends WithGeneric<typeof toggleGroupPrimitive, ToggleGroupGeneric> {
}
/**
 * The toggle group primitive, with the slots `group`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const toggleGroup: ToggleGroupPrimitive;
export { createToggleGroupController, nextValue, toggleGroup, type ToggleGroupApi, type ToggleGroupChangeOptions, type ToggleGroupController, type ToggleGroupGeneric, type ToggleGroupInternalOptions, type ToggleGroupOptions, type ToggleGroupOrientation, type ToggleGroupPrimitive, type ToggleGroupState, type ToggleGroupValueChangeReason, };

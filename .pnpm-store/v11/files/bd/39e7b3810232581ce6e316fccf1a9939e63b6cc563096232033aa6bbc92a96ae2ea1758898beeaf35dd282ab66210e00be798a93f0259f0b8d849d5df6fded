import { type ButtonElement } from "../../foundation/platform/button.js";
import type { RovingScope } from "../../foundation/focus/roving-scope.js";
import { type ItemIconProps, type ItemIconState } from "../../foundation/lists/item-icon.js";
import { type ChangeDetails, type ChangeOptions } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveContext, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
import type { ToggleGroupApi, ToggleGroupOrientation } from "./toggle-group.js";
/**
 * Why a toggle wants to be pressed or unpressed: a press, or a controller or `api` call.
 * @stable
 */
type TogglePressedChangeReason = "press" | "imperative";
/**
 * Options for every write method on a controller.
 * @stable
 */
type ToggleChangeOptions = ChangeOptions<TogglePressedChangeReason>;
/**
 * Presses and inspects a toggle from outside it. Pass it as the `controller` option.
 * @stable
 */
declare function createToggleController(): {
    /** Whether it's pressed. Inside a group, it follows the group's value. */
    isPressed: () => boolean;
    /** Presses or unpresses it, as a user would. A disabled toggle ignores it. Returns false when canceled. */
    setPressed: (pressed: boolean, options?: ToggleChangeOptions) => boolean;
    /** Presses it, or unpresses it. */
    toggle: (options?: ToggleChangeOptions) => boolean;
    /** Moves focus to it. */
    focus: () => void;
};
/**
 * A controller from `createToggleController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type ToggleController = ReturnType<typeof createToggleController>;
/**
 * Whether a toggle is pressed: `true`, `false` or `"mixed"`, for partly
 * pressed.
 * @stable
 */
type TogglePressedState = boolean | "mixed";
/**
 * The options `toggle` takes. A component takes them as props on its root.
 * @stable
 */
type ToggleOptions = {
    /**
     * Whether it's pressed. Pass it to control the toggle. `"mixed"` shows it as
     * partly pressed, like Bold over text that's only partly bold, and a press
     * asks for `true`. Inside a group, the group's value decides.
     */
    pressed?: TogglePressedState;
    /**
     * Whether it's pressed at first, when uncontrolled.
     * @defaultValue false
     */
    defaultPressed?: TogglePressedState;
    /**
     * Runs when a press wants to change it. `details.reason` says why, and
     * `details.cancel()` stops it. Inside a group, it runs before the group's
     * `onValueChange`, and canceling it cancels the group's change too.
     */
    onPressedChange?: (pressed: boolean, details: ChangeDetails<TogglePressedChangeReason>) => void;
    /** Identifies the toggle inside a group, whose value lists the pressed toggles' values. Defaults to a generated id. */
    value?: string;
    /**
     * Stops presses. Alone, the toggle is natively disabled, unless
     * `focusableWhenDisabled` is set. Inside a group or a toolbar, it stays
     * focusable with `aria-disabled`, so arrow keys still reach it.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Keeps a disabled toggle in the tab order with `aria-disabled` instead of
     * the native attribute. Toggles in a group or a toolbar always are.
     * @defaultValue false
     */
    focusableWhenDisabled?: boolean;
    /** Presses it from anywhere. Create one with `createToggleController()`. */
    controller?: ToggleController;
} & PrimitiveOptions;
/**
 * What adapters pass on top, found from context: the group a toggle belongs
 * to, or the toolbar it sits in outside a group.
 */
type ToggleInternalOptions = ToggleOptions & {
    group?: () => ToggleGroupApi | undefined;
    groupValue?: readonly string[];
    toolbar?: () => RovingScope | undefined;
};
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type ToggleState = {
    /** Whether it's pressed. False while mixed. Inside a group, it follows the group's value. */
    pressed: boolean;
    /** Whether it's `"mixed"`, partly pressed. A press makes it pressed. */
    mixed: boolean;
    /** Whether it's disabled, by itself, its group or a fieldset around it. */
    disabled: boolean;
};
/**
 * The props the `icon` slot of `toggle` takes.
 * @stable
 */
type ToggleIconProps = ItemIconProps;
/**
 * The state the `icon` slot of `toggle` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ToggleIconState = ItemIconState;
type State = {
    pressed: TogglePressedState;
    disabled: boolean;
    formDisabled: boolean;
    focusableWhenDisabled: boolean;
    element: ButtonElement;
    roving: boolean;
    groupDisabled: boolean;
    tabStop: boolean;
    orientation: ToggleGroupOrientation | undefined;
};
declare function toggleApiBody(context: PrimitiveContext<ToggleInternalOptions, State, string>): {
    isPressed: () => boolean;
    setPressed: (pressed: boolean, details?: ToggleChangeOptions) => boolean;
    toggle: (details?: ToggleChangeOptions) => boolean;
    focus: () => void | undefined;
    internal: {
        write: (pressed: TogglePressedState) => boolean;
        pressed: () => TogglePressedState;
        join(el: HTMLElement): () => void;
        keydown(event: KeyboardEvent, el: HTMLElement): void;
    };
};
/**
 * `toggle`'s api, which its slots and controller call. Adapters
 * expose it as `api`.
 * @stable
 */
interface ToggleApi extends ReturnType<typeof toggleApiBody> {
}
declare const togglePrimitive: ((initialOptions: {
    /**
     * Whether it's pressed. Pass it to control the toggle. `"mixed"` shows it as
     * partly pressed, like Bold over text that's only partly bold, and a press
     * asks for `true`. Inside a group, the group's value decides.
     */
    pressed?: TogglePressedState;
    /**
     * Whether it's pressed at first, when uncontrolled.
     * @defaultValue false
     */
    defaultPressed?: TogglePressedState;
    /**
     * Runs when a press wants to change it. `details.reason` says why, and
     * `details.cancel()` stops it. Inside a group, it runs before the group's
     * `onValueChange`, and canceling it cancels the group's change too.
     */
    onPressedChange?: (pressed: boolean, details: ChangeDetails<TogglePressedChangeReason>) => void;
    /** Identifies the toggle inside a group, whose value lists the pressed toggles' values. Defaults to a generated id. */
    value?: string;
    /**
     * Stops presses. Alone, the toggle is natively disabled, unless
     * `focusableWhenDisabled` is set. Inside a group or a toolbar, it stays
     * focusable with `aria-disabled`, so arrow keys still reach it.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Keeps a disabled toggle in the tab order with `aria-disabled` instead of
     * the native attribute. Toggles in a group or a toolbar always are.
     * @defaultValue false
     */
    focusableWhenDisabled?: boolean;
    /** Presses it from anywhere. Create one with `createToggleController()`. */
    controller?: ToggleController;
} & PrimitiveOptions & {
    group?: () => ToggleGroupApi | undefined;
    groupValue?: readonly string[];
    toolbar?: () => RovingScope | undefined;
} & {
    id: string;
} & {
    id: string;
}) => {
    types: {
        options: {
            /**
             * Whether it's pressed. Pass it to control the toggle. `"mixed"` shows it as
             * partly pressed, like Bold over text that's only partly bold, and a press
             * asks for `true`. Inside a group, the group's value decides.
             */
            pressed?: TogglePressedState;
            /**
             * Whether it's pressed at first, when uncontrolled.
             * @defaultValue false
             */
            defaultPressed?: TogglePressedState;
            /**
             * Runs when a press wants to change it. `details.reason` says why, and
             * `details.cancel()` stops it. Inside a group, it runs before the group's
             * `onValueChange`, and canceling it cancels the group's change too.
             */
            onPressedChange?: (pressed: boolean, details: ChangeDetails<TogglePressedChangeReason>) => void;
            /** Identifies the toggle inside a group, whose value lists the pressed toggles' values. Defaults to a generated id. */
            value?: string;
            /**
             * Stops presses. Alone, the toggle is natively disabled, unless
             * `focusableWhenDisabled` is set. Inside a group or a toolbar, it stays
             * focusable with `aria-disabled`, so arrow keys still reach it.
             * @defaultValue false
             */
            disabled?: boolean;
            /**
             * Keeps a disabled toggle in the tab order with `aria-disabled` instead of
             * the native attribute. Toggles in a group or a toolbar always are.
             * @defaultValue false
             */
            focusableWhenDisabled?: boolean;
            /** Presses it from anywhere. Create one with `createToggleController()`. */
            controller?: ToggleController;
        } & PrimitiveOptions & {
            group?: () => ToggleGroupApi | undefined;
            groupValue?: readonly string[];
            toolbar?: () => RovingScope | undefined;
        } & {
            id: string;
        };
        state: State;
        api: ToggleApi;
        slots: {
            root: import("../../index.js").SlotDefinition<State, ToggleApi, import("../../index.js").BaseSlotProps, NoInfer<ToggleState>>;
            icon: import("../../index.js").SlotDefinition<State, ToggleApi, NoInfer<ItemIconProps & {
                item?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<{
                mirror: boolean;
            }>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: ToggleApi;
    part: <S extends "root" | "icon">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, ToggleApi, import("../../index.js").BaseSlotProps, NoInfer<ToggleState>>;
        icon: import("../../index.js").SlotDefinition<State, ToggleApi, NoInfer<ItemIconProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            mirror: boolean;
        }>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, ToggleApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, ToggleApi, import("../../index.js").BaseSlotProps, NoInfer<ToggleState>>;
        icon: import("../../index.js").SlotDefinition<State, ToggleApi, NoInfer<ItemIconProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            mirror: boolean;
        }>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<ToggleApi>) => void;
    preview(next: {
        /**
         * Whether it's pressed. Pass it to control the toggle. `"mixed"` shows it as
         * partly pressed, like Bold over text that's only partly bold, and a press
         * asks for `true`. Inside a group, the group's value decides.
         */
        pressed?: TogglePressedState;
        /**
         * Whether it's pressed at first, when uncontrolled.
         * @defaultValue false
         */
        defaultPressed?: TogglePressedState;
        /**
         * Runs when a press wants to change it. `details.reason` says why, and
         * `details.cancel()` stops it. Inside a group, it runs before the group's
         * `onValueChange`, and canceling it cancels the group's change too.
         */
        onPressedChange?: (pressed: boolean, details: ChangeDetails<TogglePressedChangeReason>) => void;
        /** Identifies the toggle inside a group, whose value lists the pressed toggles' values. Defaults to a generated id. */
        value?: string;
        /**
         * Stops presses. Alone, the toggle is natively disabled, unless
         * `focusableWhenDisabled` is set. Inside a group or a toolbar, it stays
         * focusable with `aria-disabled`, so arrow keys still reach it.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Keeps a disabled toggle in the tab order with `aria-disabled` instead of
         * the native attribute. Toggles in a group or a toolbar always are.
         * @defaultValue false
         */
        focusableWhenDisabled?: boolean;
        /** Presses it from anywhere. Create one with `createToggleController()`. */
        controller?: ToggleController;
    } & PrimitiveOptions & {
        group?: () => ToggleGroupApi | undefined;
        groupValue?: readonly string[];
        toolbar?: () => RovingScope | undefined;
    } & {
        id: string;
    } & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * Whether it's pressed. Pass it to control the toggle. `"mixed"` shows it as
         * partly pressed, like Bold over text that's only partly bold, and a press
         * asks for `true`. Inside a group, the group's value decides.
         */
        pressed?: TogglePressedState;
        /**
         * Whether it's pressed at first, when uncontrolled.
         * @defaultValue false
         */
        defaultPressed?: TogglePressedState;
        /**
         * Runs when a press wants to change it. `details.reason` says why, and
         * `details.cancel()` stops it. Inside a group, it runs before the group's
         * `onValueChange`, and canceling it cancels the group's change too.
         */
        onPressedChange?: (pressed: boolean, details: ChangeDetails<TogglePressedChangeReason>) => void;
        /** Identifies the toggle inside a group, whose value lists the pressed toggles' values. Defaults to a generated id. */
        value?: string;
        /**
         * Stops presses. Alone, the toggle is natively disabled, unless
         * `focusableWhenDisabled` is set. Inside a group or a toolbar, it stays
         * focusable with `aria-disabled`, so arrow keys still reach it.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Keeps a disabled toggle in the tab order with `aria-disabled` instead of
         * the native attribute. Toggles in a group or a toolbar always are.
         * @defaultValue false
         */
        focusableWhenDisabled?: boolean;
        /** Presses it from anywhere. Create one with `createToggleController()`. */
        controller?: ToggleController;
    } & PrimitiveOptions & {
        group?: () => ToggleGroupApi | undefined;
        groupValue?: readonly string[];
        toolbar?: () => RovingScope | undefined;
    } & {
        id: string;
    } & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * Whether it's pressed. Pass it to control the toggle. `"mixed"` shows it as
         * partly pressed, like Bold over text that's only partly bold, and a press
         * asks for `true`. Inside a group, the group's value decides.
         */
        pressed?: TogglePressedState;
        /**
         * Whether it's pressed at first, when uncontrolled.
         * @defaultValue false
         */
        defaultPressed?: TogglePressedState;
        /**
         * Runs when a press wants to change it. `details.reason` says why, and
         * `details.cancel()` stops it. Inside a group, it runs before the group's
         * `onValueChange`, and canceling it cancels the group's change too.
         */
        onPressedChange?: (pressed: boolean, details: ChangeDetails<TogglePressedChangeReason>) => void;
        /** Identifies the toggle inside a group, whose value lists the pressed toggles' values. Defaults to a generated id. */
        value?: string;
        /**
         * Stops presses. Alone, the toggle is natively disabled, unless
         * `focusableWhenDisabled` is set. Inside a group or a toolbar, it stays
         * focusable with `aria-disabled`, so arrow keys still reach it.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Keeps a disabled toggle in the tab order with `aria-disabled` instead of
         * the native attribute. Toggles in a group or a toolbar always are.
         * @defaultValue false
         */
        focusableWhenDisabled?: boolean;
        /** Presses it from anywhere. Create one with `createToggleController()`. */
        controller?: ToggleController;
    } & PrimitiveOptions & {
        group?: () => ToggleGroupApi | undefined;
        groupValue?: readonly string[];
        toolbar?: () => RovingScope | undefined;
    } & {
        id: string;
    } & {
        id: string;
    }) => State;
    follow(current: () => {
        /**
         * Whether it's pressed. Pass it to control the toggle. `"mixed"` shows it as
         * partly pressed, like Bold over text that's only partly bold, and a press
         * asks for `true`. Inside a group, the group's value decides.
         */
        pressed?: TogglePressedState;
        /**
         * Whether it's pressed at first, when uncontrolled.
         * @defaultValue false
         */
        defaultPressed?: TogglePressedState;
        /**
         * Runs when a press wants to change it. `details.reason` says why, and
         * `details.cancel()` stops it. Inside a group, it runs before the group's
         * `onValueChange`, and canceling it cancels the group's change too.
         */
        onPressedChange?: (pressed: boolean, details: ChangeDetails<TogglePressedChangeReason>) => void;
        /** Identifies the toggle inside a group, whose value lists the pressed toggles' values. Defaults to a generated id. */
        value?: string;
        /**
         * Stops presses. Alone, the toggle is natively disabled, unless
         * `focusableWhenDisabled` is set. Inside a group or a toolbar, it stays
         * focusable with `aria-disabled`, so arrow keys still reach it.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Keeps a disabled toggle in the tab order with `aria-disabled` instead of
         * the native attribute. Toggles in a group or a toolbar always are.
         * @defaultValue false
         */
        focusableWhenDisabled?: boolean;
        /** Presses it from anywhere. Create one with `createToggleController()`. */
        controller?: ToggleController;
    } & PrimitiveOptions & {
        group?: () => ToggleGroupApi | undefined;
        groupValue?: readonly string[];
        toolbar?: () => RovingScope | undefined;
    } & {
        id: string;
    } & {
        id: string;
    }): (state?: State, before?: ({
        /**
         * Whether it's pressed. Pass it to control the toggle. `"mixed"` shows it as
         * partly pressed, like Bold over text that's only partly bold, and a press
         * asks for `true`. Inside a group, the group's value decides.
         */
        pressed?: TogglePressedState;
        /**
         * Whether it's pressed at first, when uncontrolled.
         * @defaultValue false
         */
        defaultPressed?: TogglePressedState;
        /**
         * Runs when a press wants to change it. `details.reason` says why, and
         * `details.cancel()` stops it. Inside a group, it runs before the group's
         * `onValueChange`, and canceling it cancels the group's change too.
         */
        onPressedChange?: (pressed: boolean, details: ChangeDetails<TogglePressedChangeReason>) => void;
        /** Identifies the toggle inside a group, whose value lists the pressed toggles' values. Defaults to a generated id. */
        value?: string;
        /**
         * Stops presses. Alone, the toggle is natively disabled, unless
         * `focusableWhenDisabled` is set. Inside a group or a toolbar, it stays
         * focusable with `aria-disabled`, so arrow keys still reach it.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Keeps a disabled toggle in the tab order with `aria-disabled` instead of
         * the native attribute. Toggles in a group or a toolbar always are.
         * @defaultValue false
         */
        focusableWhenDisabled?: boolean;
        /** Presses it from anywhere. Create one with `createToggleController()`. */
        controller?: ToggleController;
    } & PrimitiveOptions & {
        group?: () => ToggleGroupApi | undefined;
        groupValue?: readonly string[];
        toolbar?: () => RovingScope | undefined;
    } & {
        id: string;
    }) | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, ToggleApi, import("../../index.js").BaseSlotProps, NoInfer<ToggleState>>;
        icon: import("../../index.js").SlotDefinition<State, ToggleApi, NoInfer<ItemIconProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            mirror: boolean;
        }>>;
    };
};
/**
 * The type of `toggle`.
 * @stable
 */
interface TogglePrimitive extends Named<typeof togglePrimitive> {
}
/**
 * The toggle primitive, with the slots `root`, `icon`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const toggle: TogglePrimitive;
export { createToggleController, toggle, type ToggleApi, type ToggleChangeOptions, type ToggleController, type ToggleIconProps, type ToggleIconState, type ToggleOptions, type TogglePressedChangeReason, type TogglePressedState, type TogglePrimitive, type ToggleState, };
export { createToggleGroupController, toggleGroup, type ToggleGroupApi, type ToggleGroupChangeOptions, type ToggleGroupController, type ToggleGroupOptions, type ToggleGroupOrientation, type ToggleGroupPrimitive, type ToggleGroupState, type ToggleGroupValueChangeReason, } from "./toggle-group.js";

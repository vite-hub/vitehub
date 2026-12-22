import { type ActionDetails } from "../../foundation/kernel/action.js";
import { type ButtonElement } from "../../foundation/platform/button.js";
import type { Named, PrimitiveContext, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * The options `button` takes. A component takes them as props on its root.
 * @stable
 */
type ButtonOptions = {
    /**
     * Stops presses. The button is natively disabled, so it leaves the tab order
     * and its form doesn't submit through it, unless `focusableWhenDisabled` is set.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Keeps a disabled button in the tab order with `aria-disabled` instead of
     * the native attribute, so it can hold focus while it becomes disabled and
     * host a tooltip that says why. Presses still do nothing.
     * @defaultValue false
     */
    focusableWhenDisabled?: boolean;
    /**
     * What a native button does in a form: `"submit"` submits it and `"reset"`
     * resets it. Ignored when the button renders as something else.
     * @defaultValue "button"
     */
    type?: "button" | "submit" | "reset";
    /**
     * What screen readers hear once the button has been pending for a second, so a slow action
     * doesn't pass in silence. Set it in the page's language. An empty string says nothing.
     * @defaultValue "Loading"
     */
    pendingAnnouncement?: string;
} & PrimitiveOptions;
/**
 * What a Button's action receives after the event: how the button was pressed.
 * @experimental
 */
type ButtonActionDetails = ActionDetails;
/**
 * What adapters pass on top: the action a press runs, for adapters whose
 * handler isn't the element's own click listener, like web components.
 */
type ButtonInternalOptions = ButtonOptions & {
    action?: (event: Event | undefined, details: ButtonActionDetails) => unknown;
};
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type ButtonState = {
    /** Whether it's disabled, by the `disabled` option or a disabled fieldset around it. A running press shows in `pending` instead. */
    disabled: boolean;
    /** Whether the Promise the last press returned is still running. Presses do nothing meanwhile. */
    pending: boolean;
    /** Why the last press failed: what its handler threw, or its Promise rejected with. Cleared by the next press. */
    error: unknown;
};
type State = {
    disabled: boolean;
    formDisabled: boolean;
    focusableWhenDisabled: boolean;
    type: "button" | "submit" | "reset";
    element: ButtonElement;
    pending: boolean;
    error: unknown;
};
declare function buttonApiBody(context: PrimitiveContext<ButtonInternalOptions, State, string>): {
    internal: {
        press(event?: Event, action?: (details: ButtonActionDetails) => unknown): void;
    };
};
/**
 * `button`'s api, which its slots and controller call. Adapters
 * expose it as `api`.
 * @stable
 */
interface ButtonApi extends ReturnType<typeof buttonApiBody> {
}
declare const buttonPrimitive: ((initialOptions: {
    /**
     * Stops presses. The button is natively disabled, so it leaves the tab order
     * and its form doesn't submit through it, unless `focusableWhenDisabled` is set.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Keeps a disabled button in the tab order with `aria-disabled` instead of
     * the native attribute, so it can hold focus while it becomes disabled and
     * host a tooltip that says why. Presses still do nothing.
     * @defaultValue false
     */
    focusableWhenDisabled?: boolean;
    /**
     * What a native button does in a form: `"submit"` submits it and `"reset"`
     * resets it. Ignored when the button renders as something else.
     * @defaultValue "button"
     */
    type?: "button" | "submit" | "reset";
    /**
     * What screen readers hear once the button has been pending for a second, so a slow action
     * doesn't pass in silence. Set it in the page's language. An empty string says nothing.
     * @defaultValue "Loading"
     */
    pendingAnnouncement?: string;
} & PrimitiveOptions & {
    action?: (event: Event | undefined, details: ButtonActionDetails) => unknown;
} & {
    id: string;
}) => {
    types: {
        options: ButtonInternalOptions;
        state: State;
        api: ButtonApi;
        slots: {
            root: import("../../index.js").SlotDefinition<State, ButtonApi, import("../../index.js").BaseSlotProps, NoInfer<ButtonState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: ButtonApi;
    part: <S extends "root">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, ButtonApi, import("../../index.js").BaseSlotProps, NoInfer<ButtonState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, ButtonApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, ButtonApi, import("../../index.js").BaseSlotProps, NoInfer<ButtonState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<ButtonApi>) => void;
    preview(next: {
        /**
         * Stops presses. The button is natively disabled, so it leaves the tab order
         * and its form doesn't submit through it, unless `focusableWhenDisabled` is set.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Keeps a disabled button in the tab order with `aria-disabled` instead of
         * the native attribute, so it can hold focus while it becomes disabled and
         * host a tooltip that says why. Presses still do nothing.
         * @defaultValue false
         */
        focusableWhenDisabled?: boolean;
        /**
         * What a native button does in a form: `"submit"` submits it and `"reset"`
         * resets it. Ignored when the button renders as something else.
         * @defaultValue "button"
         */
        type?: "button" | "submit" | "reset";
        /**
         * What screen readers hear once the button has been pending for a second, so a slow action
         * doesn't pass in silence. Set it in the page's language. An empty string says nothing.
         * @defaultValue "Loading"
         */
        pendingAnnouncement?: string;
    } & PrimitiveOptions & {
        action?: (event: Event | undefined, details: ButtonActionDetails) => unknown;
    } & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * Stops presses. The button is natively disabled, so it leaves the tab order
         * and its form doesn't submit through it, unless `focusableWhenDisabled` is set.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Keeps a disabled button in the tab order with `aria-disabled` instead of
         * the native attribute, so it can hold focus while it becomes disabled and
         * host a tooltip that says why. Presses still do nothing.
         * @defaultValue false
         */
        focusableWhenDisabled?: boolean;
        /**
         * What a native button does in a form: `"submit"` submits it and `"reset"`
         * resets it. Ignored when the button renders as something else.
         * @defaultValue "button"
         */
        type?: "button" | "submit" | "reset";
        /**
         * What screen readers hear once the button has been pending for a second, so a slow action
         * doesn't pass in silence. Set it in the page's language. An empty string says nothing.
         * @defaultValue "Loading"
         */
        pendingAnnouncement?: string;
    } & PrimitiveOptions & {
        action?: (event: Event | undefined, details: ButtonActionDetails) => unknown;
    } & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * Stops presses. The button is natively disabled, so it leaves the tab order
         * and its form doesn't submit through it, unless `focusableWhenDisabled` is set.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Keeps a disabled button in the tab order with `aria-disabled` instead of
         * the native attribute, so it can hold focus while it becomes disabled and
         * host a tooltip that says why. Presses still do nothing.
         * @defaultValue false
         */
        focusableWhenDisabled?: boolean;
        /**
         * What a native button does in a form: `"submit"` submits it and `"reset"`
         * resets it. Ignored when the button renders as something else.
         * @defaultValue "button"
         */
        type?: "button" | "submit" | "reset";
        /**
         * What screen readers hear once the button has been pending for a second, so a slow action
         * doesn't pass in silence. Set it in the page's language. An empty string says nothing.
         * @defaultValue "Loading"
         */
        pendingAnnouncement?: string;
    } & PrimitiveOptions & {
        action?: (event: Event | undefined, details: ButtonActionDetails) => unknown;
    } & {
        id: string;
    }) => State;
    follow(current: () => {
        /**
         * Stops presses. The button is natively disabled, so it leaves the tab order
         * and its form doesn't submit through it, unless `focusableWhenDisabled` is set.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Keeps a disabled button in the tab order with `aria-disabled` instead of
         * the native attribute, so it can hold focus while it becomes disabled and
         * host a tooltip that says why. Presses still do nothing.
         * @defaultValue false
         */
        focusableWhenDisabled?: boolean;
        /**
         * What a native button does in a form: `"submit"` submits it and `"reset"`
         * resets it. Ignored when the button renders as something else.
         * @defaultValue "button"
         */
        type?: "button" | "submit" | "reset";
        /**
         * What screen readers hear once the button has been pending for a second, so a slow action
         * doesn't pass in silence. Set it in the page's language. An empty string says nothing.
         * @defaultValue "Loading"
         */
        pendingAnnouncement?: string;
    } & PrimitiveOptions & {
        action?: (event: Event | undefined, details: ButtonActionDetails) => unknown;
    } & {
        id: string;
    }): (state?: State, before?: ButtonInternalOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, ButtonApi, import("../../index.js").BaseSlotProps, NoInfer<ButtonState>>;
    };
};
/**
 * The type of `button`.
 * @stable
 */
interface ButtonPrimitive extends Named<typeof buttonPrimitive> {
}
/**
 * The button primitive, with the slots `root`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const button: ButtonPrimitive;
export { button, type ButtonActionDetails, type ButtonApi, type ButtonOptions, type ButtonPrimitive, type ButtonState, };

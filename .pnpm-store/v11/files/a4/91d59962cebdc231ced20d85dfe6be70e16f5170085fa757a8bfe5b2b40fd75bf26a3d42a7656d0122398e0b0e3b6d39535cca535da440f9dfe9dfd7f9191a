import { toggleControl, type CheckboxChangeOptions, type CheckboxCheckedChangeReason, type CheckboxState, type ToggleOptions } from "../../foundation/forms/toggle-control.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Why the switch checked change happened, as `reason` in its change details:
 * `"imperative"`, `"reset"`, `"press"`, `"restore"`.
 * @stable
 */
type SwitchCheckedChangeReason = CheckboxCheckedChangeReason;
type Details = CheckboxChangeOptions;
/**
 * Toggles and inspects a switch from outside it. Pass it as the `controller` option.
 * @stable
 */
declare function createSwitchController(): {
    /** Turns it on, or off. */
    toggle: (details?: Details) => boolean;
    /** Whether it's on. */
    getChecked: () => boolean;
    /** Turns it on or off, as a user would. */
    setChecked: (checked: boolean, details?: Details) => boolean;
    /** Moves focus to it. */
    focus: () => void;
};
/**
 * A controller from `createSwitchController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type SwitchController = ReturnType<typeof createSwitchController>;
/**
 * The options `switchPrimitive` takes. A component takes them as props on its
 * root.
 * @stable
 */
type SwitchOptions = ToggleOptions<boolean> & {
    /** Toggles it from anywhere. Create one with `createSwitchController()`. */
    controller?: SwitchController;
} & PrimitiveOptions;
/**
 * The state the `root` slot of `switchPrimitive` hands `render` functions and
 * state-based class names.
 * @stable
 */
type SwitchState = Omit<CheckboxState, "indeterminate">;
/**
 * The state the `thumb` slot of `switchPrimitive` hands `render` functions and
 * state-based class names.
 * @stable
 */
type SwitchThumbState = SwitchState;
/**
 * `switchPrimitive`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
type SwitchApi = ReturnType<typeof toggleControl<boolean>>;
declare const switchDefinition: ((initialOptions: ToggleOptions<boolean> & {
    /** Toggles it from anywhere. Create one with `createSwitchController()`. */
    controller?: SwitchController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: SwitchOptions;
        state: import("../../foundation/forms/index.js").ToggleState;
        api: {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        };
        slots: {
            thumb: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
                getChecked: () => boolean;
                setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
                toggle(details?: CheckboxChangeOptions): boolean;
                focus: () => void | undefined;
                form: () => HTMLFormElement | null | undefined;
                internal: {
                    write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                    restore(saved: string): void;
                    reset(): void;
                    setFormDisabled(formDisabled: boolean): void;
                    setElement(el: HTMLElement): void;
                    root: () => HTMLElement | undefined;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<SwitchState>>;
            root: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
                getChecked: () => boolean;
                setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
                toggle(details?: CheckboxChangeOptions): boolean;
                focus: () => void | undefined;
                form: () => HTMLFormElement | null | undefined;
                internal: {
                    write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                    restore(saved: string): void;
                    reset(): void;
                    setFormDisabled(formDisabled: boolean): void;
                    setElement(el: HTMLElement): void;
                    root: () => HTMLElement | undefined;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<{
                checked: boolean;
                disabled: boolean;
                readOnly: boolean;
                required: boolean;
            }>>;
            input: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
                getChecked: () => boolean;
                setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
                toggle(details?: CheckboxChangeOptions): boolean;
                focus: () => void | undefined;
                form: () => HTMLFormElement | null | undefined;
                internal: {
                    write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                    restore(saved: string): void;
                    reset(): void;
                    setFormDisabled(formDisabled: boolean): void;
                    setElement(el: HTMLElement): void;
                    root: () => HTMLElement | undefined;
                };
            }, import("../../index.js").BaseSlotProps, {}>;
        };
    };
    name: string;
    id: string;
    get: () => import("../../foundation/forms/index.js").ToggleState;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        getChecked: () => boolean;
        setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
        toggle(details?: CheckboxChangeOptions): boolean;
        focus: () => void | undefined;
        form: () => HTMLFormElement | null | undefined;
        internal: {
            write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
            restore(saved: string): void;
            reset(): void;
            setFormDisabled(formDisabled: boolean): void;
            setElement(el: HTMLElement): void;
            root: () => HTMLElement | undefined;
        };
    };
    part: <S extends "input" | "root" | "thumb">(slot: S, props?: import("../../index.js").SlotProps<{
        thumb: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<SwitchState>>;
        root: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<{
            checked: boolean;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
        }>>;
        input: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<import("../../foundation/forms/index.js").ToggleState, {
        getChecked: () => boolean;
        setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
        toggle(details?: CheckboxChangeOptions): boolean;
        focus: () => void | undefined;
        form: () => HTMLFormElement | null | undefined;
        internal: {
            write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
            restore(saved: string): void;
            reset(): void;
            setFormDisabled(formDisabled: boolean): void;
            setElement(el: HTMLElement): void;
            root: () => HTMLElement | undefined;
        };
    }, import("../../index.js").SlotProps<{
        thumb: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<SwitchState>>;
        root: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<{
            checked: boolean;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
        }>>;
        input: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        getChecked: () => boolean;
        setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
        toggle(details?: CheckboxChangeOptions): boolean;
        focus: () => void | undefined;
        form: () => HTMLFormElement | null | undefined;
        internal: {
            write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
            restore(saved: string): void;
            reset(): void;
            setFormDisabled(formDisabled: boolean): void;
            setElement(el: HTMLElement): void;
            root: () => HTMLElement | undefined;
        };
    }>) => void;
    preview(next: ToggleOptions<boolean> & {
        /** Toggles it from anywhere. Create one with `createSwitchController()`. */
        controller?: SwitchController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): import("../../foundation/forms/index.js").ToggleState | undefined;
    readonly derives: boolean;
    view<T>(state: import("../../foundation/forms/index.js").ToggleState, read: () => T, around?: Record<string, object>): T;
    setOptions(next: ToggleOptions<boolean> & {
        /** Toggles it from anywhere. Create one with `createSwitchController()`. */
        controller?: SwitchController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: ToggleOptions<boolean> & {
        /** Toggles it from anywhere. Create one with `createSwitchController()`. */
        controller?: SwitchController;
    } & PrimitiveOptions & {
        id: string;
    }) => import("../../foundation/forms/index.js").ToggleState;
    follow(current: () => ToggleOptions<boolean> & {
        /** Toggles it from anywhere. Create one with `createSwitchController()`. */
        controller?: SwitchController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: import("../../foundation/forms/index.js").ToggleState, before?: SwitchOptions | undefined) => Partial<import("../../foundation/forms/index.js").ToggleState> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        thumb: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<SwitchState>>;
        root: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<{
            checked: boolean;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
        }>>;
        input: import("../../index.js").SlotDefinition<import("../../foundation/forms/index.js").ToggleState, {
            getChecked: () => boolean;
            setChecked: (checked: boolean, details?: CheckboxChangeOptions) => boolean;
            toggle(details?: CheckboxChangeOptions): boolean;
            focus: () => void | undefined;
            form: () => HTMLFormElement | null | undefined;
            internal: {
                write: (checked: import("../checkbox/checkbox-group.js").CheckedState) => boolean;
                restore(saved: string): void;
                reset(): void;
                setFormDisabled(formDisabled: boolean): void;
                setElement(el: HTMLElement): void;
                root: () => HTMLElement | undefined;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
    };
};
/**
 * The type of `switchPrimitive`.
 * @stable
 */
interface SwitchPrimitive extends Named<typeof switchDefinition> {
}
/**
 * The switch primitive, with the slots `thumb`, `root`, `input`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const switchPrimitive: SwitchPrimitive;
export { createSwitchController, type SwitchApi, type SwitchCheckedChangeReason, type SwitchController, type SwitchOptions, switchPrimitive, type SwitchPrimitive, type SwitchState, type SwitchThumbState, };

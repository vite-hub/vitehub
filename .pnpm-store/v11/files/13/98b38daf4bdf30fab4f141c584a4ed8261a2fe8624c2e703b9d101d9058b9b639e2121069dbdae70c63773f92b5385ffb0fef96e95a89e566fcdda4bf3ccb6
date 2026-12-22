import { type ValidityKey } from "./field-control.js";
import { type FieldStore } from "./field-attrs.js";
import { type FieldSetState } from "./field-set.js";
import type { Named, PrimitiveContext, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * The options `field` takes. A component takes them as props on its root.
 * @stable
 */
type FieldOptions = {
    /** The name the control submits under, when the control doesn't set its own. */
    name?: string;
    /** Disables the control, and marks every part. */
    disabled?: boolean;
    /**
     * Whether the field shows as invalid, when your code decides, like a form
     * library or an error from the server. `true` shows its errors now, `false`
     * shows none whatever the browser thinks. Leave it out to show the browser's
     * own validation once a submit finds the field invalid.
     */
    invalid?: boolean;
} & PrimitiveOptions;
/**
 * The props the `error` slot of `field` takes.
 * @stable
 */
type FieldErrorProps = {
    /**
     * When this error shows. `true` shows it always and `false` never. A
     * validity flag, like `"valueMissing"`, shows it only for that problem of
     * the browser's own validation. Without it, any problem shows it.
     */
    match?: boolean | ValidityKey;
};
type FieldControlProps = {
    describedBy?: string;
    label?: string;
};
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type FieldState = {
    /** Whether the field is disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether the control is required, read from its `required` or `aria-required`. */
    required: boolean;
    /** Whether focus is inside the control. */
    focused: boolean;
    /** Whether the field shows as invalid: `invalid` when you pass it, else the browser's validation once shown. */
    invalid: boolean;
    /** Whether the browser's validation passes, once shown. Always false while you pass `invalid`. */
    valid: boolean;
};
/**
 * What a FieldDescription's `render` and class name functions receive: its
 * Field's state, or only `disabled` when it describes a FieldSet.
 * @stable
 */
type FieldDescriptionState = FieldSetState & Partial<FieldState>;
/**
 * The state the `error` slot of `field` hands `render` functions and
 * state-based class names.
 * @stable
 */
type FieldErrorState = FieldState & {
    /** The browser's message for the current problem. Children you pass show instead. */
    message: string;
};
declare function fieldApiBody(context: PrimitiveContext<FieldOptions, FieldStore, string>): {
    id: string;
    shown: () => boolean;
    disabled: () => boolean;
    invalid: () => boolean;
    control: () => HTMLElement | undefined;
    activate(event?: Event): void;
    internal: {
        errorId: (state: FieldStore, key: string) => string;
        descriptionId: (key: string) => string;
        bindRoot(el: HTMLElement): () => void;
        register(list: "labels" | "descriptions" | "errors", partId: string): () => void;
        holdError(el: HTMLElement, key: string): () => void;
        message: () => string;
        hasControlPart: () => boolean;
        announce(el: HTMLElement): () => void;
        adopt(el: HTMLElement): void;
    };
};
/**
 * `field`'s api, which its slots call. Adapters expose it as `api`.
 * @stable
 */
interface FieldApi extends ReturnType<typeof fieldApiBody> {
}
declare const fieldPrimitive: ((initialOptions: {
    /** The name the control submits under, when the control doesn't set its own. */
    name?: string;
    /** Disables the control, and marks every part. */
    disabled?: boolean;
    /**
     * Whether the field shows as invalid, when your code decides, like a form
     * library or an error from the server. `true` shows its errors now, `false`
     * shows none whatever the browser thinks. Leave it out to show the browser's
     * own validation once a submit finds the field invalid.
     */
    invalid?: boolean;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: FieldOptions;
        state: FieldStore;
        api: FieldApi;
        slots: {
            root: import("../../index.js").SlotDefinition<FieldStore, FieldApi, import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
            label: import("../../index.js").SlotDefinition<FieldStore, FieldApi, import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
            description: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<{
                value?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
            error: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<FieldErrorProps & {
                value?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<FieldErrorState>>;
            control: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<FieldControlProps> & import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        };
    };
    name: string;
    id: string;
    get: () => FieldStore;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: FieldApi;
    part: <S extends "label" | "error" | "root" | "control" | "description">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<FieldStore, FieldApi, import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        label: import("../../index.js").SlotDefinition<FieldStore, FieldApi, import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        description: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<{
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        error: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<FieldErrorProps & {
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FieldErrorState>>;
        control: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<FieldControlProps> & import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<FieldStore, FieldApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<FieldStore, FieldApi, import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        label: import("../../index.js").SlotDefinition<FieldStore, FieldApi, import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        description: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<{
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        error: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<FieldErrorProps & {
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FieldErrorState>>;
        control: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<FieldControlProps> & import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<FieldApi>) => void;
    preview(next: {
        /** The name the control submits under, when the control doesn't set its own. */
        name?: string;
        /** Disables the control, and marks every part. */
        disabled?: boolean;
        /**
         * Whether the field shows as invalid, when your code decides, like a form
         * library or an error from the server. `true` shows its errors now, `false`
         * shows none whatever the browser thinks. Leave it out to show the browser's
         * own validation once a submit finds the field invalid.
         */
        invalid?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): FieldStore | undefined;
    readonly derives: boolean;
    view<T>(state: FieldStore, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The name the control submits under, when the control doesn't set its own. */
        name?: string;
        /** Disables the control, and marks every part. */
        disabled?: boolean;
        /**
         * Whether the field shows as invalid, when your code decides, like a form
         * library or an error from the server. `true` shows its errors now, `false`
         * shows none whatever the browser thinks. Leave it out to show the browser's
         * own validation once a submit finds the field invalid.
         */
        invalid?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /** The name the control submits under, when the control doesn't set its own. */
        name?: string;
        /** Disables the control, and marks every part. */
        disabled?: boolean;
        /**
         * Whether the field shows as invalid, when your code decides, like a form
         * library or an error from the server. `true` shows its errors now, `false`
         * shows none whatever the browser thinks. Leave it out to show the browser's
         * own validation once a submit finds the field invalid.
         */
        invalid?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }) => FieldStore;
    follow(current: () => {
        /** The name the control submits under, when the control doesn't set its own. */
        name?: string;
        /** Disables the control, and marks every part. */
        disabled?: boolean;
        /**
         * Whether the field shows as invalid, when your code decides, like a form
         * library or an error from the server. `true` shows its errors now, `false`
         * shows none whatever the browser thinks. Leave it out to show the browser's
         * own validation once a submit finds the field invalid.
         */
        invalid?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: FieldStore, before?: FieldOptions | undefined) => Partial<FieldStore> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<FieldStore, FieldApi, import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        label: import("../../index.js").SlotDefinition<FieldStore, FieldApi, import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        description: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<{
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
        error: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<FieldErrorProps & {
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FieldErrorState>>;
        control: import("../../index.js").SlotDefinition<FieldStore, FieldApi, NoInfer<FieldControlProps> & import("../../index.js").BaseSlotProps, NoInfer<FieldState>>;
    };
};
/**
 * The type of `field`.
 * @stable
 */
interface FieldPrimitive extends Named<typeof fieldPrimitive> {
}
/**
 * The field primitive, with the slots `root`, `label`, `description`, `error`,
 * `control`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const field: FieldPrimitive;
export { field, type FieldApi, type FieldDescriptionState, type FieldErrorProps, type FieldErrorState, type FieldOptions, type FieldPrimitive, type FieldState, };
export { fieldGroup, type FieldGroupPrimitive, fieldSet, type FieldSetOptions, type FieldSetPrimitive, type FieldSetState, } from "./field-set.js";
export type { ValidityKey } from "./field-control.js";

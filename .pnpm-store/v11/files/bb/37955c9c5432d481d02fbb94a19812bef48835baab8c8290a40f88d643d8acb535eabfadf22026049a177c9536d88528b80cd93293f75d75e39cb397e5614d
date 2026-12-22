import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * The options `fieldSet` takes. A component takes them as props on its root.
 * @stable
 */
type FieldSetOptions = {
    /**
     * Disables every control inside it, except those in its legend, and leaves
     * them out of the form.
     */
    disabled?: boolean;
} & PrimitiveOptions;
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type FieldSetState = {
    /** Whether the field set is disabled, by itself or by a field set around it. */
    disabled: boolean;
};
type State = {
    disabled: boolean;
    inherited: boolean;
    legends: string[];
    descriptions: string[];
};
declare function registerById(el: HTMLElement, register: (id: string) => () => void): () => void;
declare const fieldSetPrimitive: ((initialOptions: {
    /**
     * Disables every control inside it, except those in its legend, and leaves
     * them out of the form.
     */
    disabled?: boolean;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: FieldSetOptions;
        state: State;
        api: {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        };
        slots: {
            set: import("../../index.js").SlotDefinition<State, {
                descriptionId: (key: string) => string;
                register(list: "legends" | "descriptions", partId: string): () => void;
            }, import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
            legend: import("../../index.js").SlotDefinition<State, {
                descriptionId: (key: string) => string;
                register(list: "legends" | "descriptions", partId: string): () => void;
            }, import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
            description: import("../../index.js").SlotDefinition<State, {
                descriptionId: (key: string) => string;
                register(list: "legends" | "descriptions", partId: string): () => void;
            }, NoInfer<{
                value?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        descriptionId: (key: string) => string;
        register(list: "legends" | "descriptions", partId: string): () => void;
    };
    part: <S extends "legend" | "set" | "description">(slot: S, props?: import("../../index.js").SlotProps<{
        set: import("../../index.js").SlotDefinition<State, {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        }, import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
        legend: import("../../index.js").SlotDefinition<State, {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        }, import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
        description: import("../../index.js").SlotDefinition<State, {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        }, NoInfer<{
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, {
        descriptionId: (key: string) => string;
        register(list: "legends" | "descriptions", partId: string): () => void;
    }, import("../../index.js").SlotProps<{
        set: import("../../index.js").SlotDefinition<State, {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        }, import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
        legend: import("../../index.js").SlotDefinition<State, {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        }, import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
        description: import("../../index.js").SlotDefinition<State, {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        }, NoInfer<{
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        descriptionId: (key: string) => string;
        register(list: "legends" | "descriptions", partId: string): () => void;
    }>) => void;
    preview(next: {
        /**
         * Disables every control inside it, except those in its legend, and leaves
         * them out of the form.
         */
        disabled?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * Disables every control inside it, except those in its legend, and leaves
         * them out of the form.
         */
        disabled?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * Disables every control inside it, except those in its legend, and leaves
         * them out of the form.
         */
        disabled?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }) => State;
    follow(current: () => {
        /**
         * Disables every control inside it, except those in its legend, and leaves
         * them out of the form.
         */
        disabled?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: State, before?: FieldSetOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        set: import("../../index.js").SlotDefinition<State, {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        }, import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
        legend: import("../../index.js").SlotDefinition<State, {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        }, import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
        description: import("../../index.js").SlotDefinition<State, {
            descriptionId: (key: string) => string;
            register(list: "legends" | "descriptions", partId: string): () => void;
        }, NoInfer<{
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FieldSetState>>;
    };
};
/**
 * The type of `fieldSet`.
 * @stable
 */
interface FieldSetPrimitive extends Named<typeof fieldSetPrimitive> {
}
/**
 * The field set primitive, with the slots `set`, `legend`, `description`.
 * Its parts are Field parts, so its slots read `field-set`, `field-legend`,
 * and `field-description` for a description of the whole group.
 * @stable
 */
declare const fieldSet: FieldSetPrimitive;
declare const fieldGroupPrimitive: ((initialOptions: {
    id: string;
}) => {
    types: {
        options: {};
        state: {};
        api: {};
        slots: {
            group: import("../../index.js").SlotDefinition<{}, {}, import("../../index.js").BaseSlotProps, {}>;
        };
    };
    name: string;
    id: string;
    get: () => {};
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {};
    part: <S extends "group">(slot: S, props?: import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<{}, {}, import("../../index.js").BaseSlotProps, {}>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<{}, {}, import("../../index.js").SlotProps<{
        group: import("../../index.js").SlotDefinition<{}, {}, import("../../index.js").BaseSlotProps, {}>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{}>) => void;
    preview(next: {
        id: string;
    }, rendering?: boolean): {} | undefined;
    readonly derives: boolean;
    view<T>(state: {}, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        id: string;
    }): void;
    startState: (next: {
        id: string;
    }) => {};
    follow(current: () => {
        id: string;
    }): (state?: {}, before?: {} | undefined) => Partial<{}> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        group: import("../../index.js").SlotDefinition<{}, {}, import("../../index.js").BaseSlotProps, {}>;
    };
};
/**
 * The type of `fieldGroup`.
 * @stable
 */
interface FieldGroupPrimitive extends Named<typeof fieldGroupPrimitive> {
}
/**
 * The field group primitive, with the slots `group`.
 * A FieldGroup only lays fields out, so it has no role and no state. A
 * FieldSet is what names a group of controls and disables it.
 * @stable
 */
declare const fieldGroup: FieldGroupPrimitive;
export { fieldGroup, type FieldGroupPrimitive, fieldSet, type FieldSetOptions, type FieldSetPrimitive, type FieldSetState, registerById, };

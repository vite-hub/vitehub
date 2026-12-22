import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Which way the line runs.
 * @stable
 */
type SeparatorOrientation = "horizontal" | "vertical";
/**
 * The options `separator` takes. A component takes them as props.
 * @stable
 */
type SeparatorOptions = {
    /**
     * Which way the line runs. A vertical separator divides items in a row.
     * @defaultValue "horizontal"
     */
    orientation?: SeparatorOrientation;
    /**
     * Hides the separator from assistive technology with `role="none"`, for a
     * line that's only visual. Leave it off when the separator divides content
     * a screen reader should hear as separate, like groups of menu items.
     * @defaultValue false
     */
    decorative?: boolean;
} & PrimitiveOptions;
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type SeparatorState = {
    /** Which way the line runs. */
    orientation: SeparatorOrientation;
};
declare const separatorPrimitive: ((initialOptions: {
    /**
     * Which way the line runs. A vertical separator divides items in a row.
     * @defaultValue "horizontal"
     */
    orientation?: SeparatorOrientation;
    /**
     * Hides the separator from assistive technology with `role="none"`, for a
     * line that's only visual. Leave it off when the separator divides content
     * a screen reader should hear as separate, like groups of menu items.
     * @defaultValue false
     */
    decorative?: boolean;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: SeparatorOptions;
        state: {
            orientation: SeparatorOrientation;
            decorative: boolean;
        };
        api: {};
        slots: {
            root: import("../../index.js").SlotDefinition<{
                orientation: SeparatorOrientation;
                decorative: boolean;
            }, {}, import("../../index.js").BaseSlotProps, NoInfer<SeparatorState>>;
        };
    };
    name: string;
    id: string;
    get: () => {
        orientation: SeparatorOrientation;
        decorative: boolean;
    };
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {};
    part: <S extends "root">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            orientation: SeparatorOrientation;
            decorative: boolean;
        }, {}, import("../../index.js").BaseSlotProps, NoInfer<SeparatorState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<{
        orientation: SeparatorOrientation;
        decorative: boolean;
    }, {}, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            orientation: SeparatorOrientation;
            decorative: boolean;
        }, {}, import("../../index.js").BaseSlotProps, NoInfer<SeparatorState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{}>) => void;
    preview(next: {
        /**
         * Which way the line runs. A vertical separator divides items in a row.
         * @defaultValue "horizontal"
         */
        orientation?: SeparatorOrientation;
        /**
         * Hides the separator from assistive technology with `role="none"`, for a
         * line that's only visual. Leave it off when the separator divides content
         * a screen reader should hear as separate, like groups of menu items.
         * @defaultValue false
         */
        decorative?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): {
        orientation: SeparatorOrientation;
        decorative: boolean;
    } | undefined;
    readonly derives: boolean;
    view<T>(state: {
        orientation: SeparatorOrientation;
        decorative: boolean;
    }, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * Which way the line runs. A vertical separator divides items in a row.
         * @defaultValue "horizontal"
         */
        orientation?: SeparatorOrientation;
        /**
         * Hides the separator from assistive technology with `role="none"`, for a
         * line that's only visual. Leave it off when the separator divides content
         * a screen reader should hear as separate, like groups of menu items.
         * @defaultValue false
         */
        decorative?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * Which way the line runs. A vertical separator divides items in a row.
         * @defaultValue "horizontal"
         */
        orientation?: SeparatorOrientation;
        /**
         * Hides the separator from assistive technology with `role="none"`, for a
         * line that's only visual. Leave it off when the separator divides content
         * a screen reader should hear as separate, like groups of menu items.
         * @defaultValue false
         */
        decorative?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }) => {
        orientation: SeparatorOrientation;
        decorative: boolean;
    };
    follow(current: () => {
        /**
         * Which way the line runs. A vertical separator divides items in a row.
         * @defaultValue "horizontal"
         */
        orientation?: SeparatorOrientation;
        /**
         * Hides the separator from assistive technology with `role="none"`, for a
         * line that's only visual. Leave it off when the separator divides content
         * a screen reader should hear as separate, like groups of menu items.
         * @defaultValue false
         */
        decorative?: boolean;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: {
        orientation: SeparatorOrientation;
        decorative: boolean;
    }, before?: SeparatorOptions | undefined) => Partial<{
        orientation: SeparatorOrientation;
        decorative: boolean;
    }> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<{
            orientation: SeparatorOrientation;
            decorative: boolean;
        }, {}, import("../../index.js").BaseSlotProps, NoInfer<SeparatorState>>;
    };
};
/**
 * The type of `separator`.
 * @stable
 */
interface SeparatorPrimitive extends Named<typeof separatorPrimitive> {
}
/**
 * The separator primitive, with the slot `root`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const separator: SeparatorPrimitive;
export { separator, type SeparatorOptions, type SeparatorOrientation, type SeparatorPrimitive, type SeparatorState, };

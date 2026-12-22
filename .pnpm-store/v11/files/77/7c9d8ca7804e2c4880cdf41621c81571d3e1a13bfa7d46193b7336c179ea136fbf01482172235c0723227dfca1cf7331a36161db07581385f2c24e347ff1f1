import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * The options `label` takes. A component takes them as props.
 * @experimental
 */
type LabelOptions = PrimitiveOptions;
declare const labelPrimitive: ((initialOptions: PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: PrimitiveOptions;
        state: {};
        api: {};
        slots: {
            root: import("../../index.js").SlotDefinition<{}, {}, import("../../index.js").BaseSlotProps, {}>;
        };
    };
    name: string;
    id: string;
    get: () => {};
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {};
    part: <S extends "root">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{}, {}, import("../../index.js").BaseSlotProps, {}>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<{}, {}, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{}, {}, import("../../index.js").BaseSlotProps, {}>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{}>) => void;
    preview(next: PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): {} | undefined;
    readonly derives: boolean;
    view<T>(state: {}, read: () => T, around?: Record<string, object>): T;
    setOptions(next: PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: PrimitiveOptions & {
        id: string;
    }) => {};
    follow(current: () => PrimitiveOptions & {
        id: string;
    }): (state?: {}, before?: PrimitiveOptions | undefined) => Partial<{}> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<{}, {}, import("../../index.js").BaseSlotProps, {}>;
    };
};
/**
 * The type of `label`.
 * @experimental
 */
interface LabelPrimitive extends Named<typeof labelPrimitive> {
}
/**
 * The label primitive, with the slot `root`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @experimental
 */
declare const label: LabelPrimitive;
export { label, type LabelOptions, type LabelPrimitive };

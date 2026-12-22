import { type GaugeOptions, type GaugeSettings } from "../../foundation/gauge/gauge.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Whether the task's progress is unknown, under way, or done.
 * @stable
 */
type ProgressStatus = "indeterminate" | "progressing" | "complete";
/**
 * The options `progress` takes. A component takes them as props on its root.
 * @stable
 */
type ProgressOptions = GaugeOptions & {
    /**
     * How far the task has come, between `min` and `max`. Null means it's under
     * way but how far is unknown, and the bar is indeterminate.
     * @defaultValue null
     */
    value?: number | null;
} & PrimitiveOptions;
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type ProgressState = {
    /** The value, or null while indeterminate. */
    value: number | null;
    /** Where the value sits between `min` and `max`, from 0 to 100, or null while indeterminate. */
    percent: number | null;
    /** Whether the progress is unknown, under way, or done. */
    status: ProgressStatus;
};
/**
 * What the Value part's render functions receive.
 * @stable
 */
type ProgressValueState = ProgressState & {
    /** The formatted value, like "40%". Empty while indeterminate. */
    text: string;
};
type State = GaugeSettings & {
    value: number | null;
    labels: number;
    bound: boolean;
};
declare const progressPrimitive: ((initialOptions: GaugeOptions & {
    /**
     * How far the task has come, between `min` and `max`. Null means it's under
     * way but how far is unknown, and the bar is indeterminate.
     * @defaultValue null
     */
    value?: number | null;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: ProgressOptions;
        state: State;
        api: {
            internal: {
                label: () => () => void;
            };
        };
        slots: {
            root: import("../../index.js").SlotDefinition<State, {
                internal: {
                    label: () => () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
            track: import("../../index.js").SlotDefinition<State, {
                internal: {
                    label: () => () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
            indicator: import("../../index.js").SlotDefinition<State, {
                internal: {
                    label: () => () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
            label: import("../../index.js").SlotDefinition<State, {
                internal: {
                    label: () => () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
            value: import("../../index.js").SlotDefinition<State, {
                internal: {
                    label: () => () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<ProgressValueState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        internal: {
            label: () => () => void;
        };
    };
    part: <S extends "value" | "label" | "track" | "root" | "indicator">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        track: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        indicator: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        label: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        value: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressValueState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, {
        internal: {
            label: () => () => void;
        };
    }, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        track: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        indicator: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        label: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        value: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressValueState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        internal: {
            label: () => () => void;
        };
    }>) => void;
    preview(next: GaugeOptions & {
        /**
         * How far the task has come, between `min` and `max`. Null means it's under
         * way but how far is unknown, and the bar is indeterminate.
         * @defaultValue null
         */
        value?: number | null;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: GaugeOptions & {
        /**
         * How far the task has come, between `min` and `max`. Null means it's under
         * way but how far is unknown, and the bar is indeterminate.
         * @defaultValue null
         */
        value?: number | null;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: GaugeOptions & {
        /**
         * How far the task has come, between `min` and `max`. Null means it's under
         * way but how far is unknown, and the bar is indeterminate.
         * @defaultValue null
         */
        value?: number | null;
    } & PrimitiveOptions & {
        id: string;
    }) => State;
    follow(current: () => GaugeOptions & {
        /**
         * How far the task has come, between `min` and `max`. Null means it's under
         * way but how far is unknown, and the bar is indeterminate.
         * @defaultValue null
         */
        value?: number | null;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: State, before?: ProgressOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        track: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        indicator: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        label: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressState>>;
        value: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ProgressValueState>>;
    };
};
/**
 * The type of `progress`.
 * @stable
 */
interface ProgressPrimitive extends Named<typeof progressPrimitive> {
}
/**
 * The progress primitive, with the slots `root`, `track`, `indicator`,
 * `label`, `value`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const progress: ProgressPrimitive;
export { progress, type ProgressOptions, type ProgressPrimitive, type ProgressState, type ProgressStatus, type ProgressValueState, };
export type { GaugeLabelDetails, NumberFormat, } from "../../foundation/gauge/gauge.js";

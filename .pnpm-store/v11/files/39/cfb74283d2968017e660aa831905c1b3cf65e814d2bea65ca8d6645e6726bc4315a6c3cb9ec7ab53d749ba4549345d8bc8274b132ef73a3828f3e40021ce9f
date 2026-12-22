import { type GaugeLabelDetails, type GaugeOptions, type GaugeSettings } from "../../foundation/gauge/gauge.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * What `getValueLabel` receives after the value.
 * @stable
 */
type MeterLabelDetails = GaugeLabelDetails<number>;
/**
 * The options `meter` takes. A component takes them as props on its root.
 * @stable
 */
type MeterOptions = GaugeOptions<number> & {
    /**
     * The reading, between `min` and `max`. Outside them, the fill, the percentage
     * and `aria-valuenow` are clamped, while the state keeps the value as given. A
     * meter always has a value, since there's no busy state.
     */
    value: number;
} & PrimitiveOptions;
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type MeterState = {
    /** The value, as given. */
    value: number;
    /** Where the value sits between `min` and `max`, from 0 to 100. */
    percent: number;
};
/**
 * What the Value part's render functions receive.
 * @stable
 */
type MeterValueState = MeterState & {
    /** The formatted value, like "40%". */
    text: string;
};
type State = GaugeSettings & {
    value: number;
    labels: number;
    bound: boolean;
};
declare const meterPrimitive: ((initialOptions: GaugeOptions<number> & {
    /**
     * The reading, between `min` and `max`. Outside them, the fill, the percentage
     * and `aria-valuenow` are clamped, while the state keeps the value as given. A
     * meter always has a value, since there's no busy state.
     */
    value: number;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: MeterOptions;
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
            }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
            track: import("../../index.js").SlotDefinition<State, {
                internal: {
                    label: () => () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
            indicator: import("../../index.js").SlotDefinition<State, {
                internal: {
                    label: () => () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
            label: import("../../index.js").SlotDefinition<State, {
                internal: {
                    label: () => () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
            value: import("../../index.js").SlotDefinition<State, {
                internal: {
                    label: () => () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<MeterValueState>>;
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
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        track: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        indicator: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        label: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        value: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterValueState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, {
        internal: {
            label: () => () => void;
        };
    }, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        track: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        indicator: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        label: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        value: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterValueState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        internal: {
            label: () => () => void;
        };
    }>) => void;
    preview(next: GaugeOptions<number> & {
        /**
         * The reading, between `min` and `max`. Outside them, the fill, the percentage
         * and `aria-valuenow` are clamped, while the state keeps the value as given. A
         * meter always has a value, since there's no busy state.
         */
        value: number;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: GaugeOptions<number> & {
        /**
         * The reading, between `min` and `max`. Outside them, the fill, the percentage
         * and `aria-valuenow` are clamped, while the state keeps the value as given. A
         * meter always has a value, since there's no busy state.
         */
        value: number;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: GaugeOptions<number> & {
        /**
         * The reading, between `min` and `max`. Outside them, the fill, the percentage
         * and `aria-valuenow` are clamped, while the state keeps the value as given. A
         * meter always has a value, since there's no busy state.
         */
        value: number;
    } & PrimitiveOptions & {
        id: string;
    }) => State;
    follow(current: () => GaugeOptions<number> & {
        /**
         * The reading, between `min` and `max`. Outside them, the fill, the percentage
         * and `aria-valuenow` are clamped, while the state keeps the value as given. A
         * meter always has a value, since there's no busy state.
         */
        value: number;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: State, before?: MeterOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        track: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        indicator: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        label: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterState>>;
        value: import("../../index.js").SlotDefinition<State, {
            internal: {
                label: () => () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<MeterValueState>>;
    };
};
/**
 * The type of `meter`.
 * @stable
 */
interface MeterPrimitive extends Named<typeof meterPrimitive> {
}
/**
 * The meter primitive, with the slots `root`, `track`, `indicator`, `label`,
 * `value`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const meter: MeterPrimitive;
export { meter, type MeterLabelDetails, type MeterOptions, type MeterPrimitive, type MeterState, type MeterValueState, };
export type { NumberFormat } from "../../foundation/gauge/gauge.js";

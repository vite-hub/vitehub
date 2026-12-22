import type { ChangeDetails, ChangeOptions } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
import type { ListHighlightDetails } from "../../foundation/lists/listbox.js";
import type { NumberFormat } from "../../foundation/number/format.js";
import { type WaterfallApi, type WaterfallStore } from "./waterfall-api.js";
import type { WaterfallTickData } from "./waterfall-time.js";
/**
 * One span of a trace: a request, a function call or any step with a start
 * and a duration, and the spans it started.
 * @experimental
 */
type WaterfallDataItem = {
    /** Identifies the span. Unique in the waterfall. */
    value: string;
    /** What its row shows, and what typeahead matches. */
    label: string;
    /** When it starts, in milliseconds, on the same clock as every other span. */
    start: number;
    /** How long it lasts, in milliseconds. */
    duration: number;
    /** The spans it started. Leave it out for a span with none. */
    children?: WaterfallDataItem[];
};
/**
 * The spans of a trace, as `items` takes them.
 * @experimental
 */
type WaterfallData = WaterfallDataItem[];
/**
 * One row that shows when only the expanded spans are open, for a waterfall
 * that renders only the rows in view.
 * @experimental
 */
type WaterfallDataRow = {
    /** The span this row shows, the same object you passed in. */
    item: WaterfallDataItem;
    /** The value of the span it's nested in, or `null` at the top level. */
    parent: string | null;
    /** Its depth, 1 at the top level. */
    level: number;
    /** Its place among the rows that show, from 0. */
    index: number;
};
/**
 * Why spans expanded or collapsed: an indicator was clicked, an arrow key
 * opened or closed it, or a controller changed it.
 * @experimental
 */
type WaterfallExpandedChangeReason = "trigger-press" | "list-navigation" | "imperative";
/**
 * Why the selected span changed: a row was clicked, Enter or Space was
 * pressed on it, or a controller changed it.
 * @experimental
 */
type WaterfallValueChangeReason = "item-press" | "imperative";
/**
 * What `getBarLabel` receives besides the span: its start and duration as
 * `format` and the locale show them.
 * @experimental
 */
type WaterfallBarLabelDetails = {
    /** When the span starts, formatted, like "120 ms". */
    start: string;
    /** How long it lasts, formatted, like "340 ms". */
    duration: string;
};
/**
 * Options for every write method on a controller.
 * @experimental
 */
type WaterfallChangeOptions<Reason extends string = string> = ChangeOptions<Reason>;
/**
 * Drives a waterfall from outside it: "Expand all" and "Collapse all"
 * buttons, a link to a span, or a test. Pass it as the `controller` option.
 * @experimental
 */
declare function createWaterfallController(): {
    /** The selected span's value, or `null`. */
    getValue: () => string | null;
    /** Selects a span, or nothing with `null`. Returns false when canceled. */
    setValue: (value: string | null, options?: WaterfallChangeOptions<WaterfallValueChangeReason>) => boolean;
    /** The values of the expanded spans. */
    getExpanded: () => string[];
    /** Expands exactly these spans. Returns false when canceled. */
    setExpanded: (expanded: string[], options?: WaterfallChangeOptions<WaterfallExpandedChangeReason>) => boolean;
    /** Whether a span is expanded. */
    isExpanded: (value: string) => boolean;
    /** Expands a span. */
    expand: (value: string, options?: WaterfallChangeOptions<WaterfallExpandedChangeReason>) => boolean;
    /** Collapses a span. Focus inside it moves to its row. */
    collapse: (value: string, options?: WaterfallChangeOptions<WaterfallExpandedChangeReason>) => boolean;
    /** Expands a collapsed span, or collapses an expanded one. */
    toggle: (value: string, options?: WaterfallChangeOptions<WaterfallExpandedChangeReason>) => boolean;
    /** Expands every span with children. */
    expandAll: (options?: WaterfallChangeOptions<WaterfallExpandedChangeReason>) => boolean;
    /** Collapses every span. */
    collapseAll: (options?: WaterfallChangeOptions<WaterfallExpandedChangeReason>) => boolean;
    /** Expands a span's ancestors and focuses its row, through `onHighlight` when it isn't rendered. */
    reveal: (value: string) => void;
    /** Focuses a span's row, or the row with the tab stop. */
    focus: (value?: string) => void;
};
/**
 * A controller from `createWaterfallController()`. Pass it as the `controller` option.
 * @experimental
 */
type WaterfallController = ReturnType<typeof createWaterfallController>;
/**
 * The options `waterfall` takes. A component takes them as props on its root.
 * @experimental
 */
type WaterfallOptions = {
    /** The spans, each with a `value`, a `label`, a `start`, a `duration` and the spans it started as `children`. */
    items: WaterfallData;
    /**
     * The stretch of time the axis shows, as `[start, end]` in milliseconds.
     * Bars outside it shrink to its edges. Change it to zoom or pan.
     * @defaultValue From the earliest start to the latest end
     */
    range?: [number, number];
    /** The selected span's value. Pass it to control the selection. `null` selects nothing. */
    value?: string | null;
    /** The span selected at first, when uncontrolled. */
    defaultValue?: string | null;
    /** Runs when the selection wants to change. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: string | null, details: ChangeDetails<WaterfallValueChangeReason>) => void;
    /** The expanded spans' values. Pass it to control which spans show their children. */
    expanded?: string[];
    /** The spans expanded at first, when uncontrolled. */
    defaultExpanded?: string[];
    /** Runs when spans want to expand or collapse. `details.reason` says why, and `details.cancel()` stops it. */
    onExpandedChange?: (expanded: string[], details: ChangeDetails<WaterfallExpandedChangeReason>) => void;
    /**
     * Runs when the keyboard moves focus to a row, with its place among the
     * rows that show, from 0. A waterfall that renders only the rows in view
     * scrolls that row into view here, so it can take focus once it renders.
     */
    onHighlight?: (value: string, details: ListHighlightDetails) => void;
    /**
     * How times read on the axis and to screen readers: `Intl.NumberFormat`
     * options for a number of milliseconds, or a function of it.
     * @defaultValue Milliseconds, seconds or minutes, whichever reads best
     */
    format?: NumberFormat;
    /**
     * The locale times are formatted in. Defaults to the page's `lang`, or the
     * browser's language without one, once the page is interactive. Server
     * markup uses English until then, so it never disagrees with the client.
     */
    locale?: string;
    /**
     * What screen readers hear for a span's bar. Set it in the page's language.
     * @defaultValue "Starts at 120 ms, lasts 340 ms"
     */
    getBarLabel?: (item: WaterfallDataItem, details: WaterfallBarLabelDetails) => string;
    /** Drives the waterfall from anywhere. Create one with `createWaterfallController()`. */
    controller?: WaterfallController;
} & PrimitiveOptions;
/**
 * The props the `row` slot of `waterfall` takes.
 * @experimental
 */
type WaterfallRowProps = {
    /** The value of the span the row shows. */
    value: string;
};
type RowPartProps = {
    /** @internal The value of the row the part is in. Parts read it from the row. */
    value?: string;
};
/**
 * The props the `row-header`, `indicator`, `cell` and `bar` slots of
 * `waterfall` take. They read their span from the row around them.
 * @experimental
 */
type WaterfallRowPartProps = Omit<RowPartProps, "value">;
/**
 * The props the `axis` slot of `waterfall` takes.
 * @experimental
 */
type WaterfallAxisProps = {
    /**
     * The most ticks the axis shows. Ticks fall on round times, so it may show fewer.
     * @defaultValue 6
     */
    maxTicks?: number;
};
/**
 * The props the `tick` and `mark` slots of `waterfall` take.
 * @experimental
 */
type WaterfallTimeProps = {
    /** The moment it marks, in milliseconds. */
    time: number;
};
/**
 * What the root's `render` functions and state-based class names receive.
 * @experimental
 */
type WaterfallState = {
    /** The stretch of time the axis shows, as `[start, end]` in milliseconds. */
    range: [number, number];
};
/**
 * What a row's `render` functions and state-based class names receive. Its
 * header, indicator, cells and bar get the same.
 * @experimental
 */
type WaterfallRowState = {
    /** Whether it's a span with children that's expanded. */
    expanded: boolean;
    /** Whether it's the selected span. */
    selected: boolean;
    /** Whether its span has children. */
    branch: boolean;
    /** Its depth, 1 at the top level. */
    level: number;
};
/**
 * What the axis's `render` functions and state-based class names receive.
 * @experimental
 */
type WaterfallAxisState = {
    /** The ticks it shows, at round times inside the range. */
    ticks: WaterfallTickData[];
};
/**
 * What a tick's or a mark's `render` functions and state-based class names receive.
 * @experimental
 */
type WaterfallTimeState = {
    /** The moment it marks, in milliseconds. */
    time: number;
    /** The time as `format` and the locale show it. */
    label: string;
    /** Where it sits between the range's start and end, from 0 to 100. */
    position: number;
    /** Whether its time is outside the range, so it doesn't show on the axis. */
    outside: boolean;
};
declare const waterfallPrimitive: ((initialOptions: {
    /** The spans, each with a `value`, a `label`, a `start`, a `duration` and the spans it started as `children`. */
    items: WaterfallData;
    /**
     * The stretch of time the axis shows, as `[start, end]` in milliseconds.
     * Bars outside it shrink to its edges. Change it to zoom or pan.
     * @defaultValue From the earliest start to the latest end
     */
    range?: [number, number];
    /** The selected span's value. Pass it to control the selection. `null` selects nothing. */
    value?: string | null;
    /** The span selected at first, when uncontrolled. */
    defaultValue?: string | null;
    /** Runs when the selection wants to change. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: string | null, details: ChangeDetails<WaterfallValueChangeReason>) => void;
    /** The expanded spans' values. Pass it to control which spans show their children. */
    expanded?: string[];
    /** The spans expanded at first, when uncontrolled. */
    defaultExpanded?: string[];
    /** Runs when spans want to expand or collapse. `details.reason` says why, and `details.cancel()` stops it. */
    onExpandedChange?: (expanded: string[], details: ChangeDetails<WaterfallExpandedChangeReason>) => void;
    /**
     * Runs when the keyboard moves focus to a row, with its place among the
     * rows that show, from 0. A waterfall that renders only the rows in view
     * scrolls that row into view here, so it can take focus once it renders.
     */
    onHighlight?: (value: string, details: ListHighlightDetails) => void;
    /**
     * How times read on the axis and to screen readers: `Intl.NumberFormat`
     * options for a number of milliseconds, or a function of it.
     * @defaultValue Milliseconds, seconds or minutes, whichever reads best
     */
    format?: NumberFormat;
    /**
     * The locale times are formatted in. Defaults to the page's `lang`, or the
     * browser's language without one, once the page is interactive. Server
     * markup uses English until then, so it never disagrees with the client.
     */
    locale?: string;
    /**
     * What screen readers hear for a span's bar. Set it in the page's language.
     * @defaultValue "Starts at 120 ms, lasts 340 ms"
     */
    getBarLabel?: (item: WaterfallDataItem, details: WaterfallBarLabelDetails) => string;
    /** Drives the waterfall from anywhere. Create one with `createWaterfallController()`. */
    controller?: WaterfallController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: WaterfallOptions;
        state: WaterfallStore;
        api: WaterfallApi;
        slots: {
            root: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, NoInfer<WaterfallState>>;
            "header-row": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, {}>;
            "column-header": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, {}>;
            axis: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallAxisProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallAxisState>>;
            tick: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallTimeProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallTimeState>>;
            mark: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallTimeProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallTimeState>>;
            row: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallRowProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
            "row-header": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
            indicator: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
            cell: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps & {
                id?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
            bar: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        };
    };
    name: string;
    id: string;
    get: () => WaterfallStore;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: WaterfallApi;
    part: <S extends "cell" | "row" | "mark" | "root" | "indicator" | "header-row" | "column-header" | "axis" | "tick" | "row-header" | "bar">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, NoInfer<WaterfallState>>;
        "header-row": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, {}>;
        "column-header": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, {}>;
        axis: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallAxisProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallAxisState>>;
        tick: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallTimeProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallTimeState>>;
        mark: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallTimeProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallTimeState>>;
        row: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallRowProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        "row-header": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        indicator: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        cell: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps & {
            id?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        bar: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<WaterfallStore, WaterfallApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, NoInfer<WaterfallState>>;
        "header-row": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, {}>;
        "column-header": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, {}>;
        axis: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallAxisProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallAxisState>>;
        tick: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallTimeProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallTimeState>>;
        mark: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallTimeProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallTimeState>>;
        row: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallRowProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        "row-header": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        indicator: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        cell: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps & {
            id?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        bar: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<WaterfallApi>) => void;
    preview(next: {
        /** The spans, each with a `value`, a `label`, a `start`, a `duration` and the spans it started as `children`. */
        items: WaterfallData;
        /**
         * The stretch of time the axis shows, as `[start, end]` in milliseconds.
         * Bars outside it shrink to its edges. Change it to zoom or pan.
         * @defaultValue From the earliest start to the latest end
         */
        range?: [number, number];
        /** The selected span's value. Pass it to control the selection. `null` selects nothing. */
        value?: string | null;
        /** The span selected at first, when uncontrolled. */
        defaultValue?: string | null;
        /** Runs when the selection wants to change. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: (value: string | null, details: ChangeDetails<WaterfallValueChangeReason>) => void;
        /** The expanded spans' values. Pass it to control which spans show their children. */
        expanded?: string[];
        /** The spans expanded at first, when uncontrolled. */
        defaultExpanded?: string[];
        /** Runs when spans want to expand or collapse. `details.reason` says why, and `details.cancel()` stops it. */
        onExpandedChange?: (expanded: string[], details: ChangeDetails<WaterfallExpandedChangeReason>) => void;
        /**
         * Runs when the keyboard moves focus to a row, with its place among the
         * rows that show, from 0. A waterfall that renders only the rows in view
         * scrolls that row into view here, so it can take focus once it renders.
         */
        onHighlight?: (value: string, details: ListHighlightDetails) => void;
        /**
         * How times read on the axis and to screen readers: `Intl.NumberFormat`
         * options for a number of milliseconds, or a function of it.
         * @defaultValue Milliseconds, seconds or minutes, whichever reads best
         */
        format?: NumberFormat;
        /**
         * The locale times are formatted in. Defaults to the page's `lang`, or the
         * browser's language without one, once the page is interactive. Server
         * markup uses English until then, so it never disagrees with the client.
         */
        locale?: string;
        /**
         * What screen readers hear for a span's bar. Set it in the page's language.
         * @defaultValue "Starts at 120 ms, lasts 340 ms"
         */
        getBarLabel?: (item: WaterfallDataItem, details: WaterfallBarLabelDetails) => string;
        /** Drives the waterfall from anywhere. Create one with `createWaterfallController()`. */
        controller?: WaterfallController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): WaterfallStore | undefined;
    readonly derives: boolean;
    view<T>(state: WaterfallStore, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The spans, each with a `value`, a `label`, a `start`, a `duration` and the spans it started as `children`. */
        items: WaterfallData;
        /**
         * The stretch of time the axis shows, as `[start, end]` in milliseconds.
         * Bars outside it shrink to its edges. Change it to zoom or pan.
         * @defaultValue From the earliest start to the latest end
         */
        range?: [number, number];
        /** The selected span's value. Pass it to control the selection. `null` selects nothing. */
        value?: string | null;
        /** The span selected at first, when uncontrolled. */
        defaultValue?: string | null;
        /** Runs when the selection wants to change. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: (value: string | null, details: ChangeDetails<WaterfallValueChangeReason>) => void;
        /** The expanded spans' values. Pass it to control which spans show their children. */
        expanded?: string[];
        /** The spans expanded at first, when uncontrolled. */
        defaultExpanded?: string[];
        /** Runs when spans want to expand or collapse. `details.reason` says why, and `details.cancel()` stops it. */
        onExpandedChange?: (expanded: string[], details: ChangeDetails<WaterfallExpandedChangeReason>) => void;
        /**
         * Runs when the keyboard moves focus to a row, with its place among the
         * rows that show, from 0. A waterfall that renders only the rows in view
         * scrolls that row into view here, so it can take focus once it renders.
         */
        onHighlight?: (value: string, details: ListHighlightDetails) => void;
        /**
         * How times read on the axis and to screen readers: `Intl.NumberFormat`
         * options for a number of milliseconds, or a function of it.
         * @defaultValue Milliseconds, seconds or minutes, whichever reads best
         */
        format?: NumberFormat;
        /**
         * The locale times are formatted in. Defaults to the page's `lang`, or the
         * browser's language without one, once the page is interactive. Server
         * markup uses English until then, so it never disagrees with the client.
         */
        locale?: string;
        /**
         * What screen readers hear for a span's bar. Set it in the page's language.
         * @defaultValue "Starts at 120 ms, lasts 340 ms"
         */
        getBarLabel?: (item: WaterfallDataItem, details: WaterfallBarLabelDetails) => string;
        /** Drives the waterfall from anywhere. Create one with `createWaterfallController()`. */
        controller?: WaterfallController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /** The spans, each with a `value`, a `label`, a `start`, a `duration` and the spans it started as `children`. */
        items: WaterfallData;
        /**
         * The stretch of time the axis shows, as `[start, end]` in milliseconds.
         * Bars outside it shrink to its edges. Change it to zoom or pan.
         * @defaultValue From the earliest start to the latest end
         */
        range?: [number, number];
        /** The selected span's value. Pass it to control the selection. `null` selects nothing. */
        value?: string | null;
        /** The span selected at first, when uncontrolled. */
        defaultValue?: string | null;
        /** Runs when the selection wants to change. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: (value: string | null, details: ChangeDetails<WaterfallValueChangeReason>) => void;
        /** The expanded spans' values. Pass it to control which spans show their children. */
        expanded?: string[];
        /** The spans expanded at first, when uncontrolled. */
        defaultExpanded?: string[];
        /** Runs when spans want to expand or collapse. `details.reason` says why, and `details.cancel()` stops it. */
        onExpandedChange?: (expanded: string[], details: ChangeDetails<WaterfallExpandedChangeReason>) => void;
        /**
         * Runs when the keyboard moves focus to a row, with its place among the
         * rows that show, from 0. A waterfall that renders only the rows in view
         * scrolls that row into view here, so it can take focus once it renders.
         */
        onHighlight?: (value: string, details: ListHighlightDetails) => void;
        /**
         * How times read on the axis and to screen readers: `Intl.NumberFormat`
         * options for a number of milliseconds, or a function of it.
         * @defaultValue Milliseconds, seconds or minutes, whichever reads best
         */
        format?: NumberFormat;
        /**
         * The locale times are formatted in. Defaults to the page's `lang`, or the
         * browser's language without one, once the page is interactive. Server
         * markup uses English until then, so it never disagrees with the client.
         */
        locale?: string;
        /**
         * What screen readers hear for a span's bar. Set it in the page's language.
         * @defaultValue "Starts at 120 ms, lasts 340 ms"
         */
        getBarLabel?: (item: WaterfallDataItem, details: WaterfallBarLabelDetails) => string;
        /** Drives the waterfall from anywhere. Create one with `createWaterfallController()`. */
        controller?: WaterfallController;
    } & PrimitiveOptions & {
        id: string;
    }) => WaterfallStore;
    follow(current: () => {
        /** The spans, each with a `value`, a `label`, a `start`, a `duration` and the spans it started as `children`. */
        items: WaterfallData;
        /**
         * The stretch of time the axis shows, as `[start, end]` in milliseconds.
         * Bars outside it shrink to its edges. Change it to zoom or pan.
         * @defaultValue From the earliest start to the latest end
         */
        range?: [number, number];
        /** The selected span's value. Pass it to control the selection. `null` selects nothing. */
        value?: string | null;
        /** The span selected at first, when uncontrolled. */
        defaultValue?: string | null;
        /** Runs when the selection wants to change. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: (value: string | null, details: ChangeDetails<WaterfallValueChangeReason>) => void;
        /** The expanded spans' values. Pass it to control which spans show their children. */
        expanded?: string[];
        /** The spans expanded at first, when uncontrolled. */
        defaultExpanded?: string[];
        /** Runs when spans want to expand or collapse. `details.reason` says why, and `details.cancel()` stops it. */
        onExpandedChange?: (expanded: string[], details: ChangeDetails<WaterfallExpandedChangeReason>) => void;
        /**
         * Runs when the keyboard moves focus to a row, with its place among the
         * rows that show, from 0. A waterfall that renders only the rows in view
         * scrolls that row into view here, so it can take focus once it renders.
         */
        onHighlight?: (value: string, details: ListHighlightDetails) => void;
        /**
         * How times read on the axis and to screen readers: `Intl.NumberFormat`
         * options for a number of milliseconds, or a function of it.
         * @defaultValue Milliseconds, seconds or minutes, whichever reads best
         */
        format?: NumberFormat;
        /**
         * The locale times are formatted in. Defaults to the page's `lang`, or the
         * browser's language without one, once the page is interactive. Server
         * markup uses English until then, so it never disagrees with the client.
         */
        locale?: string;
        /**
         * What screen readers hear for a span's bar. Set it in the page's language.
         * @defaultValue "Starts at 120 ms, lasts 340 ms"
         */
        getBarLabel?: (item: WaterfallDataItem, details: WaterfallBarLabelDetails) => string;
        /** Drives the waterfall from anywhere. Create one with `createWaterfallController()`. */
        controller?: WaterfallController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: WaterfallStore, before?: WaterfallOptions | undefined) => Partial<WaterfallStore> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, NoInfer<WaterfallState>>;
        "header-row": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, {}>;
        "column-header": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, import("../../index.js").BaseSlotProps, {}>;
        axis: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallAxisProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallAxisState>>;
        tick: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallTimeProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallTimeState>>;
        mark: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallTimeProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallTimeState>>;
        row: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<WaterfallRowProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        "row-header": import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        indicator: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        cell: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps & {
            id?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
        bar: import("../../index.js").SlotDefinition<WaterfallStore, WaterfallApi, NoInfer<RowPartProps> & import("../../index.js").BaseSlotProps, NoInfer<WaterfallRowState>>;
    };
};
/**
 * The type of `waterfall`.
 * @experimental
 */
interface WaterfallPrimitive extends Named<typeof waterfallPrimitive> {
}
/**
 * The waterfall primitive: a tree of spans laid out on a shared time axis, as
 * a WAI-ARIA treegrid. Slots: `root`, `header-row`, `column-header`, `axis`,
 * `tick`, `mark`, `row`, `row-header`, `indicator`, `cell` and `bar`.
 * @experimental
 */
declare const waterfall: WaterfallPrimitive;
export { createWaterfallController, waterfall, type WaterfallAxisProps, type WaterfallAxisState, type WaterfallBarLabelDetails, type WaterfallChangeOptions, type WaterfallController, type WaterfallData, type WaterfallDataItem, type WaterfallDataRow, type WaterfallExpandedChangeReason, type WaterfallOptions, type WaterfallPrimitive, type WaterfallRowPartProps, type WaterfallRowProps, type WaterfallRowState, type WaterfallState, type WaterfallTimeProps, type WaterfallTimeState, type WaterfallValueChangeReason, };
export { visibleWaterfallRows } from "./waterfall-api.js";
export type { WaterfallApi } from "./waterfall-api.js";
export type { WaterfallTickData } from "./waterfall-time.js";
export type { ListHighlightDetails } from "../../foundation/lists/listbox.js";
export type { NumberFormat } from "../../foundation/number/format.js";

import type { ChangeDetails, ChangeOptions, CommitDetails } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
import { type State } from "./resizable-api.js";
import { type ResizableSize } from "./resizable-layout.js";
import type { ResizableStorage } from "./resizable-storage.js";
/**
 * Why a group's layout wants to change.
 * @stable
 */
type ResizableLayoutChangeReason = "drag" | "step-key" | "collapse" | "handle-reset" | "resize" | "imperative";
/**
 * What `onLayoutChange` receives after the layout.
 * @stable
 */
type ResizableLayoutChangeDetails = ChangeDetails<ResizableLayoutChangeReason>;
/**
 * What `onLayoutCommit` receives after the layout.
 * @stable
 */
type ResizableLayoutCommitDetails = CommitDetails<ResizableLayoutChangeReason>;
/**
 * Options for every write method on a controller.
 * @stable
 */
type ResizableChangeOptions = ChangeOptions<ResizableLayoutChangeReason>;
/**
 * Resizes and inspects a group from outside it. Pass it as the `controller` option.
 * @stable
 */
declare function createResizableController(): {
    /** Each panel's size in percent, in order. */
    getLayout: () => number[];
    /** Sets every panel's size at once, in percent. It's fitted to the panels' bounds and adds up to 100. Returns whether anything changed. */
    setLayout: (layout: number[], options?: ResizableChangeOptions) => boolean;
    /** Collapses a collapsible panel, by its id or its index. Returns whether it collapsed. */
    collapse: (panel: string | number, options?: ResizableChangeOptions) => boolean;
    /** Expands a collapsed panel to the size it had before it collapsed, or its minimum. Returns whether it expanded. */
    expand: (panel: string | number, options?: ResizableChangeOptions) => boolean;
    /** Resizes one panel, by its id or its index, like `resize("sidebar", "240px")`. Its neighbours give or take the difference. */
    resize: (panel: string | number, size: ResizableSize, options?: ResizableChangeOptions) => boolean;
    /** Whether a panel is collapsed. */
    isCollapsed: (panel: string | number) => boolean;
};
/**
 * A controller from `createResizableController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type ResizableController = ReturnType<typeof createResizableController>;
/**
 * The options `resizable` takes. A component takes them as props on its root.
 * @stable
 */
type ResizableOptions = {
    /** Each panel's size in percent, in panel order, like `[25, 75]`. Pass it to control the group. */
    layout?: number[];
    /** The layout at first, when uncontrolled. Panels' own `defaultSize` is what a server renders, so prefer that with server rendering. */
    defaultLayout?: number[];
    /** Runs while the layout changes: on every frame of a drag and every key. `details.cancel()` keeps the layout. */
    onLayoutChange?: (layout: number[], details: ResizableLayoutChangeDetails) => void;
    /** Runs once an interaction that changed the layout ends: the pointer lifts, the key comes up, or a panel collapses. For saving. */
    onLayoutCommit?: (layout: number[], details: ResizableLayoutCommitDetails) => void;
    /**
     * The direction panels are laid out in. Horizontal panels sit side by side, vertical ones stack.
     * @defaultValue "horizontal"
     */
    orientation?: "horizontal" | "vertical";
    /** Stops every handle: no drags, no keys, and handles leave the tab order. */
    disabled?: boolean;
    /**
     * How far an arrow key moves a handle, in percent.
     * @defaultValue 1
     */
    step?: number;
    /**
     * How far Shift with an arrow key moves a handle, in percent.
     * @defaultValue 10
     */
    largeStep?: number;
    /** Saves the layout when an interaction completes and restores it on the next visit, under this key. Give panels an `id` so it survives changes elsewhere on the page. */
    autoSaveId?: string;
    /**
     * Where `autoSaveId` saves: anything with `getItem` and `setItem`, like a cookie store a server can read.
     * @defaultValue localStorage
     */
    storage?: ResizableStorage;
    /** Resizes the group from anywhere. Create one with `createResizableController()`. */
    controller?: ResizableController;
} & PrimitiveOptions;
/**
 * The props the `panel` slot of `resizable` takes.
 * @stable
 */
type ResizablePanelProps = {
    /** Identifies the panel for the controller, `aria-controls` and saved layouts. It's the element's id. Generated when left out. */
    id?: string;
    /** Where the panel starts, in percent or with a unit, like `30` or `"240px"`. Without one, panels share what's left evenly. A server renders this size. */
    defaultSize?: ResizableSize;
    /**
     * The smallest the panel gets while open.
     * @defaultValue 0
     */
    minSize?: ResizableSize;
    /**
     * The largest the panel gets.
     * @defaultValue 100
     */
    maxSize?: ResizableSize;
    /** Lets the panel collapse below its minimum to `collapsedSize`: by dragging past half the way there, with Enter or a double-click on its handle, or through the controller. */
    collapsible?: boolean;
    /**
     * The size a collapsible panel collapses to. At 0, its content leaves the tab order and the accessibility tree.
     * @defaultValue 0
     */
    collapsedSize?: ResizableSize;
};
/**
 * The props the `handle` slot of `resizable` takes.
 * @stable
 */
type ResizableHandleProps = {
    /** Stops this handle: no drags and no keys, and it leaves the tab order. */
    disabled?: boolean;
};
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type ResizableState = {
    /** The direction panels are laid out in. */
    orientation: "horizontal" | "vertical";
    /** Whether the group is disabled. */
    disabled: boolean;
    /** Whether a handle is being dragged. */
    dragging: boolean;
    /** Each panel's size in percent. Reading it renders on every frame of a drag. */
    layout: number[];
};
/**
 * The state the `panel` slot of `resizable` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ResizablePanelState = {
    /** The direction panels are laid out in. */
    orientation: "horizontal" | "vertical";
    /** The panel's size in percent. Reading it renders on every frame of a drag. */
    size: number;
    /** Whether the panel is down at its `collapsedSize`, below its minimum. */
    collapsed: boolean;
    /** Whether the panel can collapse. */
    collapsible: boolean;
};
/**
 * The state the `handle` slot of `resizable` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ResizableHandleState = {
    /** The direction panels are laid out in. The separator itself runs across it. */
    orientation: "horizontal" | "vertical";
    /** Whether the handle can't move. */
    disabled: boolean;
    /** Whether the handle is being dragged. */
    dragging: boolean;
    /** Whether the pointer is over the handle or within its hit area. */
    hovering: boolean;
};
declare const resizablePrimitive: ((initialOptions: {
    /** Each panel's size in percent, in panel order, like `[25, 75]`. Pass it to control the group. */
    layout?: number[];
    /** The layout at first, when uncontrolled. Panels' own `defaultSize` is what a server renders, so prefer that with server rendering. */
    defaultLayout?: number[];
    /** Runs while the layout changes: on every frame of a drag and every key. `details.cancel()` keeps the layout. */
    onLayoutChange?: (layout: number[], details: ResizableLayoutChangeDetails) => void;
    /** Runs once an interaction that changed the layout ends: the pointer lifts, the key comes up, or a panel collapses. For saving. */
    onLayoutCommit?: (layout: number[], details: ResizableLayoutCommitDetails) => void;
    /**
     * The direction panels are laid out in. Horizontal panels sit side by side, vertical ones stack.
     * @defaultValue "horizontal"
     */
    orientation?: "horizontal" | "vertical";
    /** Stops every handle: no drags, no keys, and handles leave the tab order. */
    disabled?: boolean;
    /**
     * How far an arrow key moves a handle, in percent.
     * @defaultValue 1
     */
    step?: number;
    /**
     * How far Shift with an arrow key moves a handle, in percent.
     * @defaultValue 10
     */
    largeStep?: number;
    /** Saves the layout when an interaction completes and restores it on the next visit, under this key. Give panels an `id` so it survives changes elsewhere on the page. */
    autoSaveId?: string;
    /**
     * Where `autoSaveId` saves: anything with `getItem` and `setItem`, like a cookie store a server can read.
     * @defaultValue localStorage
     */
    storage?: ResizableStorage;
    /** Resizes the group from anywhere. Create one with `createResizableController()`. */
    controller?: ResizableController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: ResizableOptions;
        state: State;
        api: import("./resizable-api.js").ResizableApi;
        slots: {
            root: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, import("../../index.js").BaseSlotProps, NoInfer<ResizableState>>;
            panel: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, NoInfer<ResizablePanelProps> & import("../../index.js").BaseSlotProps, NoInfer<ResizablePanelState>>;
            handle: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, NoInfer<ResizableHandleProps> & import("../../index.js").BaseSlotProps, NoInfer<ResizableHandleState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: import("./resizable-api.js").ResizableApi;
    part: <S extends "root" | "handle" | "panel">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, import("../../index.js").BaseSlotProps, NoInfer<ResizableState>>;
        panel: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, NoInfer<ResizablePanelProps> & import("../../index.js").BaseSlotProps, NoInfer<ResizablePanelState>>;
        handle: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, NoInfer<ResizableHandleProps> & import("../../index.js").BaseSlotProps, NoInfer<ResizableHandleState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, import("./resizable-api.js").ResizableApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, import("../../index.js").BaseSlotProps, NoInfer<ResizableState>>;
        panel: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, NoInfer<ResizablePanelProps> & import("../../index.js").BaseSlotProps, NoInfer<ResizablePanelState>>;
        handle: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, NoInfer<ResizableHandleProps> & import("../../index.js").BaseSlotProps, NoInfer<ResizableHandleState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<import("./resizable-api.js").ResizableApi>) => void;
    preview(next: {
        /** Each panel's size in percent, in panel order, like `[25, 75]`. Pass it to control the group. */
        layout?: number[];
        /** The layout at first, when uncontrolled. Panels' own `defaultSize` is what a server renders, so prefer that with server rendering. */
        defaultLayout?: number[];
        /** Runs while the layout changes: on every frame of a drag and every key. `details.cancel()` keeps the layout. */
        onLayoutChange?: (layout: number[], details: ResizableLayoutChangeDetails) => void;
        /** Runs once an interaction that changed the layout ends: the pointer lifts, the key comes up, or a panel collapses. For saving. */
        onLayoutCommit?: (layout: number[], details: ResizableLayoutCommitDetails) => void;
        /**
         * The direction panels are laid out in. Horizontal panels sit side by side, vertical ones stack.
         * @defaultValue "horizontal"
         */
        orientation?: "horizontal" | "vertical";
        /** Stops every handle: no drags, no keys, and handles leave the tab order. */
        disabled?: boolean;
        /**
         * How far an arrow key moves a handle, in percent.
         * @defaultValue 1
         */
        step?: number;
        /**
         * How far Shift with an arrow key moves a handle, in percent.
         * @defaultValue 10
         */
        largeStep?: number;
        /** Saves the layout when an interaction completes and restores it on the next visit, under this key. Give panels an `id` so it survives changes elsewhere on the page. */
        autoSaveId?: string;
        /**
         * Where `autoSaveId` saves: anything with `getItem` and `setItem`, like a cookie store a server can read.
         * @defaultValue localStorage
         */
        storage?: ResizableStorage;
        /** Resizes the group from anywhere. Create one with `createResizableController()`. */
        controller?: ResizableController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** Each panel's size in percent, in panel order, like `[25, 75]`. Pass it to control the group. */
        layout?: number[];
        /** The layout at first, when uncontrolled. Panels' own `defaultSize` is what a server renders, so prefer that with server rendering. */
        defaultLayout?: number[];
        /** Runs while the layout changes: on every frame of a drag and every key. `details.cancel()` keeps the layout. */
        onLayoutChange?: (layout: number[], details: ResizableLayoutChangeDetails) => void;
        /** Runs once an interaction that changed the layout ends: the pointer lifts, the key comes up, or a panel collapses. For saving. */
        onLayoutCommit?: (layout: number[], details: ResizableLayoutCommitDetails) => void;
        /**
         * The direction panels are laid out in. Horizontal panels sit side by side, vertical ones stack.
         * @defaultValue "horizontal"
         */
        orientation?: "horizontal" | "vertical";
        /** Stops every handle: no drags, no keys, and handles leave the tab order. */
        disabled?: boolean;
        /**
         * How far an arrow key moves a handle, in percent.
         * @defaultValue 1
         */
        step?: number;
        /**
         * How far Shift with an arrow key moves a handle, in percent.
         * @defaultValue 10
         */
        largeStep?: number;
        /** Saves the layout when an interaction completes and restores it on the next visit, under this key. Give panels an `id` so it survives changes elsewhere on the page. */
        autoSaveId?: string;
        /**
         * Where `autoSaveId` saves: anything with `getItem` and `setItem`, like a cookie store a server can read.
         * @defaultValue localStorage
         */
        storage?: ResizableStorage;
        /** Resizes the group from anywhere. Create one with `createResizableController()`. */
        controller?: ResizableController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /** Each panel's size in percent, in panel order, like `[25, 75]`. Pass it to control the group. */
        layout?: number[];
        /** The layout at first, when uncontrolled. Panels' own `defaultSize` is what a server renders, so prefer that with server rendering. */
        defaultLayout?: number[];
        /** Runs while the layout changes: on every frame of a drag and every key. `details.cancel()` keeps the layout. */
        onLayoutChange?: (layout: number[], details: ResizableLayoutChangeDetails) => void;
        /** Runs once an interaction that changed the layout ends: the pointer lifts, the key comes up, or a panel collapses. For saving. */
        onLayoutCommit?: (layout: number[], details: ResizableLayoutCommitDetails) => void;
        /**
         * The direction panels are laid out in. Horizontal panels sit side by side, vertical ones stack.
         * @defaultValue "horizontal"
         */
        orientation?: "horizontal" | "vertical";
        /** Stops every handle: no drags, no keys, and handles leave the tab order. */
        disabled?: boolean;
        /**
         * How far an arrow key moves a handle, in percent.
         * @defaultValue 1
         */
        step?: number;
        /**
         * How far Shift with an arrow key moves a handle, in percent.
         * @defaultValue 10
         */
        largeStep?: number;
        /** Saves the layout when an interaction completes and restores it on the next visit, under this key. Give panels an `id` so it survives changes elsewhere on the page. */
        autoSaveId?: string;
        /**
         * Where `autoSaveId` saves: anything with `getItem` and `setItem`, like a cookie store a server can read.
         * @defaultValue localStorage
         */
        storage?: ResizableStorage;
        /** Resizes the group from anywhere. Create one with `createResizableController()`. */
        controller?: ResizableController;
    } & PrimitiveOptions & {
        id: string;
    }) => State;
    follow(current: () => {
        /** Each panel's size in percent, in panel order, like `[25, 75]`. Pass it to control the group. */
        layout?: number[];
        /** The layout at first, when uncontrolled. Panels' own `defaultSize` is what a server renders, so prefer that with server rendering. */
        defaultLayout?: number[];
        /** Runs while the layout changes: on every frame of a drag and every key. `details.cancel()` keeps the layout. */
        onLayoutChange?: (layout: number[], details: ResizableLayoutChangeDetails) => void;
        /** Runs once an interaction that changed the layout ends: the pointer lifts, the key comes up, or a panel collapses. For saving. */
        onLayoutCommit?: (layout: number[], details: ResizableLayoutCommitDetails) => void;
        /**
         * The direction panels are laid out in. Horizontal panels sit side by side, vertical ones stack.
         * @defaultValue "horizontal"
         */
        orientation?: "horizontal" | "vertical";
        /** Stops every handle: no drags, no keys, and handles leave the tab order. */
        disabled?: boolean;
        /**
         * How far an arrow key moves a handle, in percent.
         * @defaultValue 1
         */
        step?: number;
        /**
         * How far Shift with an arrow key moves a handle, in percent.
         * @defaultValue 10
         */
        largeStep?: number;
        /** Saves the layout when an interaction completes and restores it on the next visit, under this key. Give panels an `id` so it survives changes elsewhere on the page. */
        autoSaveId?: string;
        /**
         * Where `autoSaveId` saves: anything with `getItem` and `setItem`, like a cookie store a server can read.
         * @defaultValue localStorage
         */
        storage?: ResizableStorage;
        /** Resizes the group from anywhere. Create one with `createResizableController()`. */
        controller?: ResizableController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: State, before?: ResizableOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, import("../../index.js").BaseSlotProps, NoInfer<ResizableState>>;
        panel: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, NoInfer<ResizablePanelProps> & import("../../index.js").BaseSlotProps, NoInfer<ResizablePanelState>>;
        handle: import("../../index.js").SlotDefinition<State, import("./resizable-api.js").ResizableApi, NoInfer<ResizableHandleProps> & import("../../index.js").BaseSlotProps, NoInfer<ResizableHandleState>>;
    };
};
/**
 * The type of `resizable`.
 * @stable
 */
interface ResizablePrimitive extends Named<typeof resizablePrimitive> {
}
/**
 * The resizable primitive, with the slots `root`, `panel`, `handle`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const resizable: ResizablePrimitive;
export { createResizableController, resizable, type ResizableChangeOptions, type ResizableController, type ResizableHandleProps, type ResizableHandleState, type ResizableLayoutChangeDetails, type ResizableLayoutChangeReason, type ResizableLayoutCommitDetails, type ResizableOptions, type ResizablePanelProps, type ResizablePanelState, type ResizablePrimitive, type ResizableState, };
export type { ResizableApi } from "./resizable-api.js";
export type { ResizableSize } from "./resizable-layout.js";
export type { ResizableStorage } from "./resizable-storage.js";
export { storageKey as resizableStorageKey } from "./resizable-storage.js";

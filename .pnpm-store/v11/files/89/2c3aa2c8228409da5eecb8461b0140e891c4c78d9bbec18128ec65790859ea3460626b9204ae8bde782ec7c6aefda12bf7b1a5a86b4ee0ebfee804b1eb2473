import type { Named, PrimitiveContext, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Moves focus to an event from outside the timeline, like a "Jump to
 * current step" button. Pass it as the `controller` option.
 * @experimental
 */
declare function createTimelineController(): {
    /** Moves focus to an event by its `value`, or to the event that holds the tab stop. */
    focus: (value?: string) => void;
};
/**
 * A controller from `createTimelineController()`. Pass it as the
 * `controller` option.
 * @experimental
 */
type TimelineController = ReturnType<typeof createTimelineController>;
/**
 * Which way the events run, which picks the arrow keys that move between them.
 * @experimental
 */
type TimelineOrientation = "horizontal" | "vertical";
/**
 * Where an event stands in a process: done, the one in progress, or still to
 * come.
 * @experimental
 */
type TimelineStatus = "complete" | "current" | "upcoming";
/**
 * The options `timeline` takes. A component takes them as props on its root.
 * @experimental
 */
type TimelineOptions = {
    /**
     * Which arrow keys move between events: up and down, or left and right.
     * @defaultValue "vertical"
     */
    orientation?: TimelineOrientation;
    /**
     * Whether arrow keys wrap from the last event to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Whether the events are a feed that loads more as people scroll, rather
     * than a list. Each event becomes an article with its position, and Page
     * Down and Page Up move between them from anywhere inside one.
     * @defaultValue false
     */
    feed?: boolean;
    /**
     * Whether a feed is loading or changing events, which sets `aria-busy` so
     * screen readers wait until it's done. Only a feed reads it.
     * @defaultValue false
     */
    busy?: boolean;
    /** Focuses an event from anywhere. Create one with `createTimelineController()`. */
    controller?: TimelineController;
} & PrimitiveOptions;
/**
 * The props the `item` slot of `timeline` takes.
 * @experimental
 */
type TimelineItemProps = {
    /** Names the event for the controller's `focus()`. Generated when left out. */
    value?: string;
    /** Where the event stands in a process. The `"current"` one sets `aria-current="step"` and takes the tab stop first. */
    status?: TimelineStatus;
};
type PartProps = {
    /** @internal The event's value, from the item it sits in. */
    value?: string;
    /** @internal The event's status, from the item it sits in. */
    status?: TimelineStatus;
};
/**
 * The state the `root` slot of `timeline` hands `render` functions and
 * state-based class names.
 * @experimental
 */
type TimelineState = {
    /** Which way the events run. */
    orientation: TimelineOrientation;
    /** Whether the events are a feed rather than a list. */
    feed: boolean;
    /** Whether a feed is loading or changing events. */
    busy: boolean;
};
/**
 * The state the `item` slot of `timeline` hands `render` functions and
 * state-based class names.
 * @experimental
 */
type TimelineItemState = {
    /** Where the event stands in a process, or `undefined` when it has no status. */
    status: TimelineStatus | undefined;
    /** Which way the events run. */
    orientation: TimelineOrientation;
};
/**
 * The state the `marker` slot of `timeline` hands `render` functions and
 * state-based class names: its event's.
 * @experimental
 */
type TimelineMarkerState = TimelineItemState;
/**
 * The state the `connector` slot of `timeline` hands `render` functions and
 * state-based class names: its event's.
 * @experimental
 */
type TimelineConnectorState = TimelineItemState;
/**
 * The state the `time` slot of `timeline` hands `render` functions and
 * state-based class names: its event's.
 * @experimental
 */
type TimelineTimeState = TimelineItemState;
/**
 * The state the `title` slot of `timeline` hands `render` functions and
 * state-based class names: its event's.
 * @experimental
 */
type TimelineTitleState = TimelineItemState;
/**
 * The state the `description` slot of `timeline` hands `render` functions
 * and state-based class names: its event's.
 * @experimental
 */
type TimelineDescriptionState = TimelineItemState;
type State = {
    orientation: TimelineOrientation;
    feed: boolean;
    busy: boolean;
    stop: string | null;
    first: string | null;
    last: string | null;
    positions: Record<string, number>;
    size: number;
    titles: readonly string[];
    times: readonly string[];
    descriptions: readonly string[];
    bound: boolean;
};
declare function timelineApiBody(context: PrimitiveContext<TimelineOptions, State, string>): {
    focus: (value?: string) => void;
    internal: {
        roving: {
            bind(el: HTMLElement, part: import("../../index.js").RovingFocusItem<TimelineItemProps>): () => void;
            tabIndex(state: State, part: import("../../index.js").RovingFocusItem<TimelineItemProps>): "0" | "-1";
            keydown(event: KeyboardEvent, el: HTMLElement): {
                key: string;
                from: string;
                shift: boolean;
            } | undefined;
            items: () => {
                key: string;
                props: TimelineItemProps;
                el: HTMLElement;
            }[];
            focus(itemKey?: string): void;
            remember(itemKey: string): void;
            check: () => void;
            stopFor: (preferred: (item: import("../../index.js").RovingFocusItem<TimelineItemProps>) => boolean) => string | null | undefined;
        };
        measure: () => void;
        keydown: (event: KeyboardEvent, el: HTMLElement) => void;
    };
};
/**
 * `timeline`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @experimental
 */
interface TimelineApi extends ReturnType<typeof timelineApiBody> {
}
declare const timelinePrimitive: ((initialOptions: {
    /**
     * Which arrow keys move between events: up and down, or left and right.
     * @defaultValue "vertical"
     */
    orientation?: TimelineOrientation;
    /**
     * Whether arrow keys wrap from the last event to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Whether the events are a feed that loads more as people scroll, rather
     * than a list. Each event becomes an article with its position, and Page
     * Down and Page Up move between them from anywhere inside one.
     * @defaultValue false
     */
    feed?: boolean;
    /**
     * Whether a feed is loading or changing events, which sets `aria-busy` so
     * screen readers wait until it's done. Only a feed reads it.
     * @defaultValue false
     */
    busy?: boolean;
    /** Focuses an event from anywhere. Create one with `createTimelineController()`. */
    controller?: TimelineController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: TimelineOptions;
        state: State;
        api: TimelineApi;
        slots: {
            root: import("../../index.js").SlotDefinition<State, TimelineApi, import("../../index.js").BaseSlotProps, NoInfer<TimelineState>>;
            item: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<TimelineItemProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
            marker: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
            connector: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
            time: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
            title: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
            description: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: TimelineApi;
    part: <S extends "time" | "title" | "marker" | "root" | "item" | "description" | "connector">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, TimelineApi, import("../../index.js").BaseSlotProps, NoInfer<TimelineState>>;
        item: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<TimelineItemProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        marker: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        connector: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        time: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        title: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        description: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, TimelineApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, TimelineApi, import("../../index.js").BaseSlotProps, NoInfer<TimelineState>>;
        item: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<TimelineItemProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        marker: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        connector: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        time: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        title: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        description: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<TimelineApi>) => void;
    preview(next: {
        /**
         * Which arrow keys move between events: up and down, or left and right.
         * @defaultValue "vertical"
         */
        orientation?: TimelineOrientation;
        /**
         * Whether arrow keys wrap from the last event to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Whether the events are a feed that loads more as people scroll, rather
         * than a list. Each event becomes an article with its position, and Page
         * Down and Page Up move between them from anywhere inside one.
         * @defaultValue false
         */
        feed?: boolean;
        /**
         * Whether a feed is loading or changing events, which sets `aria-busy` so
         * screen readers wait until it's done. Only a feed reads it.
         * @defaultValue false
         */
        busy?: boolean;
        /** Focuses an event from anywhere. Create one with `createTimelineController()`. */
        controller?: TimelineController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * Which arrow keys move between events: up and down, or left and right.
         * @defaultValue "vertical"
         */
        orientation?: TimelineOrientation;
        /**
         * Whether arrow keys wrap from the last event to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Whether the events are a feed that loads more as people scroll, rather
         * than a list. Each event becomes an article with its position, and Page
         * Down and Page Up move between them from anywhere inside one.
         * @defaultValue false
         */
        feed?: boolean;
        /**
         * Whether a feed is loading or changing events, which sets `aria-busy` so
         * screen readers wait until it's done. Only a feed reads it.
         * @defaultValue false
         */
        busy?: boolean;
        /** Focuses an event from anywhere. Create one with `createTimelineController()`. */
        controller?: TimelineController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * Which arrow keys move between events: up and down, or left and right.
         * @defaultValue "vertical"
         */
        orientation?: TimelineOrientation;
        /**
         * Whether arrow keys wrap from the last event to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Whether the events are a feed that loads more as people scroll, rather
         * than a list. Each event becomes an article with its position, and Page
         * Down and Page Up move between them from anywhere inside one.
         * @defaultValue false
         */
        feed?: boolean;
        /**
         * Whether a feed is loading or changing events, which sets `aria-busy` so
         * screen readers wait until it's done. Only a feed reads it.
         * @defaultValue false
         */
        busy?: boolean;
        /** Focuses an event from anywhere. Create one with `createTimelineController()`. */
        controller?: TimelineController;
    } & PrimitiveOptions & {
        id: string;
    }) => State;
    follow(current: () => {
        /**
         * Which arrow keys move between events: up and down, or left and right.
         * @defaultValue "vertical"
         */
        orientation?: TimelineOrientation;
        /**
         * Whether arrow keys wrap from the last event to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Whether the events are a feed that loads more as people scroll, rather
         * than a list. Each event becomes an article with its position, and Page
         * Down and Page Up move between them from anywhere inside one.
         * @defaultValue false
         */
        feed?: boolean;
        /**
         * Whether a feed is loading or changing events, which sets `aria-busy` so
         * screen readers wait until it's done. Only a feed reads it.
         * @defaultValue false
         */
        busy?: boolean;
        /** Focuses an event from anywhere. Create one with `createTimelineController()`. */
        controller?: TimelineController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: State, before?: TimelineOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, TimelineApi, import("../../index.js").BaseSlotProps, NoInfer<TimelineState>>;
        item: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<TimelineItemProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        marker: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        connector: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        time: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        title: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
        description: import("../../index.js").SlotDefinition<State, TimelineApi, NoInfer<PartProps> & import("../../index.js").BaseSlotProps, NoInfer<TimelineItemState>>;
    };
};
/**
 * The type of `timeline`.
 * @experimental
 */
interface TimelinePrimitive extends Named<typeof timelinePrimitive> {
}
/**
 * The timeline primitive, with the slots `root`, `item`, `marker`,
 * `connector`, `time`, `title`, `description`.
 * Render it with an adapter's `createParts`, or compose it inside your own
 * primitive.
 * @experimental
 */
declare const timeline: TimelinePrimitive;
export { timeline, createTimelineController, type TimelineApi, type TimelineConnectorState, type TimelineController, type TimelineDescriptionState, type TimelineItemProps, type TimelineItemState, type TimelineMarkerState, type TimelineOptions, type TimelineOrientation, type TimelinePrimitive, type TimelineState, type TimelineStatus, type TimelineTimeState, type TimelineTitleState, };

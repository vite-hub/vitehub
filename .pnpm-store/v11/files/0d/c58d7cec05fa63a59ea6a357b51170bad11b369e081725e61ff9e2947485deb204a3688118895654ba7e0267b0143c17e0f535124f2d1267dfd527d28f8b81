import type { Named, Part, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
import { type ScrollAreaType } from "./scroll-area-model.js";
import { type ScrollAreaModel, type ScrollAreaScrollOptions } from "./scroll-area-view.js";
/**
 * Drives a scroll area from outside it. Pass it as the `controller` option.
 * @stable
 */
type ScrollAreaController = ReturnType<typeof createScrollAreaController>;
/**
 * Creates a controller that scrolls and reads a scroll area from outside it.
 * Pass it as the `controller` option.
 * @stable
 */
declare function createScrollAreaController(): {
    /** Scrolls to the end: the bottom, or the inline end when only the horizontal axis overflows. With `stickToEnd`, it sticks to the end again. */
    scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
    /** Scrolls to the start: the top, or the inline start when only the horizontal axis overflows. */
    scrollToStart: (options?: ScrollAreaScrollOptions) => void;
    /** Whether the view is at the end now, even in a scroll event, before the attributes catch up. */
    isAtEnd: () => boolean;
    /** Whether the view is at the start now, even in a scroll event, before the attributes catch up. */
    isAtStart: () => boolean;
    /** Whether the view follows the end as the content grows, with `stickToEnd`. */
    isSticking: () => boolean;
};
/**
 * The options `scrollArea` takes. A component takes them as props on its root.
 * @stable
 */
type ScrollAreaOptions = {
    /**
     * When the scrollbars show: "auto" whenever the content overflows, "always"
     * even when it doesn't, "scroll" while scrolling, and "hover" while
     * scrolling or while the pointer is over the scroll area. Each scrollbar has
     * `data-visible` while it should show; style that.
     * @defaultValue "hover"
     */
    type?: ScrollAreaType;
    /**
     * How long scrollbars stay after they stop being needed, in ms, with "scroll" and "hover".
     * @defaultValue 600
     */
    scrollHideDelay?: number;
    /**
     * Keeps the end in view while the content grows, like a chat or streamed
     * output: it starts at the bottom and stays there. Scrolling toward the top
     * lets go, and scrolling back to the bottom sticks again.
     * @defaultValue false
     */
    stickToEnd?: boolean;
    /** Drives it from anywhere. Create one with `createScrollAreaController()`. */
    controller?: ScrollAreaController;
} & PrimitiveOptions;
/**
 * The props the `scrollbar` slot of `scrollArea` takes.
 * @stable
 */
type ScrollAreaScrollbarProps = {
    /**
     * The axis the scrollbar scrolls.
     * @defaultValue "vertical"
     */
    orientation?: "vertical" | "horizontal";
};
/**
 * What the root, viewport and content parts' render functions receive.
 * @stable
 */
type ScrollAreaState = {
    /** Whether the content is wider than the viewport. */
    overflowX: boolean;
    /** Whether the content is taller than the viewport. */
    overflowY: boolean;
    /** Whether the view is at the start of the scroll area: the top, or the inline start when only the horizontal axis overflows. */
    atStart: boolean;
    /** Whether the view is at the end of the scroll area: the bottom, or the inline end when only the horizontal axis overflows. */
    atEnd: boolean;
    /** Whether the user is scrolling now. */
    scrolling: boolean;
    /** Whether a mouse or pen is over the scroll area. */
    hovering: boolean;
    /** Whether the view follows the end as the content grows, with `stickToEnd`. */
    sticking: boolean;
};
/**
 * What a scrollbar's render functions receive.
 * @stable
 */
type ScrollAreaScrollbarState = {
    /** The axis it scrolls. */
    orientation: "vertical" | "horizontal";
    /** Whether it should show now, by `type`. */
    visible: boolean;
    /** Whether its axis is scrolling now. */
    scrolling: boolean;
    /** Whether a mouse or pen is over the scroll area. */
    hovering: boolean;
    /** Whether its thumb is being dragged. */
    dragging: boolean;
};
/**
 * What a thumb's render functions receive.
 * @stable
 */
type ScrollAreaThumbState = {
    /** The axis it scrolls. */
    orientation: "vertical" | "horizontal";
    /** Whether it's being dragged. */
    dragging: boolean;
};
/**
 * What the scroll-to-end button's render functions receive.
 * @stable
 */
type ScrollAreaScrollToEndState = {
    /** Whether it should show: the view is away from the end and isn't heading there. */
    visible: boolean;
};
declare const scrollAreaPrimitive: ((initialOptions: {
    /**
     * When the scrollbars show: "auto" whenever the content overflows, "always"
     * even when it doesn't, "scroll" while scrolling, and "hover" while
     * scrolling or while the pointer is over the scroll area. Each scrollbar has
     * `data-visible` while it should show; style that.
     * @defaultValue "hover"
     */
    type?: ScrollAreaType;
    /**
     * How long scrollbars stay after they stop being needed, in ms, with "scroll" and "hover".
     * @defaultValue 600
     */
    scrollHideDelay?: number;
    /**
     * Keeps the end in view while the content grows, like a chat or streamed
     * output: it starts at the bottom and stays there. Scrolling toward the top
     * lets go, and scrolling back to the bottom sticks again.
     * @defaultValue false
     */
    stickToEnd?: boolean;
    /** Drives it from anywhere. Create one with `createScrollAreaController()`. */
    controller?: ScrollAreaController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: ScrollAreaOptions;
        state: ScrollAreaModel;
        api: {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        };
        slots: {
            root: import("../../index.js").SlotDefinition<ScrollAreaModel, {
                scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
                scrollToStart: (options?: ScrollAreaScrollOptions) => void;
                isAtEnd: () => boolean;
                isAtStart: () => boolean;
                isSticking: () => boolean;
                internal: {
                    bindRoot: (el: HTMLElement) => () => void;
                    bindViewport: (el: HTMLElement) => () => void;
                    bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                    isAt(edge: "start" | "end"): boolean | undefined;
                    focusViewport(): void;
                    refresh(): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
            viewport: import("../../index.js").SlotDefinition<ScrollAreaModel, {
                scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
                scrollToStart: (options?: ScrollAreaScrollOptions) => void;
                isAtEnd: () => boolean;
                isAtStart: () => boolean;
                isSticking: () => boolean;
                internal: {
                    bindRoot: (el: HTMLElement) => () => void;
                    bindViewport: (el: HTMLElement) => () => void;
                    bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                    isAt(edge: "start" | "end"): boolean | undefined;
                    focusViewport(): void;
                    refresh(): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
            content: import("../../index.js").SlotDefinition<ScrollAreaModel, {
                scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
                scrollToStart: (options?: ScrollAreaScrollOptions) => void;
                isAtEnd: () => boolean;
                isAtStart: () => boolean;
                isSticking: () => boolean;
                internal: {
                    bindRoot: (el: HTMLElement) => () => void;
                    bindViewport: (el: HTMLElement) => () => void;
                    bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                    isAt(edge: "start" | "end"): boolean | undefined;
                    focusViewport(): void;
                    refresh(): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
            scrollbar: import("../../index.js").SlotDefinition<ScrollAreaModel, {
                scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
                scrollToStart: (options?: ScrollAreaScrollOptions) => void;
                isAtEnd: () => boolean;
                isAtStart: () => boolean;
                isSticking: () => boolean;
                internal: {
                    bindRoot: (el: HTMLElement) => () => void;
                    bindViewport: (el: HTMLElement) => () => void;
                    bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                    isAt(edge: "start" | "end"): boolean | undefined;
                    focusViewport(): void;
                    refresh(): void;
                };
            }, NoInfer<ScrollAreaScrollbarProps> & import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaScrollbarState>>;
            thumb: import("../../index.js").SlotDefinition<ScrollAreaModel, {
                scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
                scrollToStart: (options?: ScrollAreaScrollOptions) => void;
                isAtEnd: () => boolean;
                isAtStart: () => boolean;
                isSticking: () => boolean;
                internal: {
                    bindRoot: (el: HTMLElement) => () => void;
                    bindViewport: (el: HTMLElement) => () => void;
                    bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                    isAt(edge: "start" | "end"): boolean | undefined;
                    focusViewport(): void;
                    refresh(): void;
                };
            }, NoInfer<ScrollAreaScrollbarProps> & import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaThumbState>>;
            corner: import("../../index.js").SlotDefinition<ScrollAreaModel, {
                scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
                scrollToStart: (options?: ScrollAreaScrollOptions) => void;
                isAtEnd: () => boolean;
                isAtStart: () => boolean;
                isSticking: () => boolean;
                internal: {
                    bindRoot: (el: HTMLElement) => () => void;
                    bindViewport: (el: HTMLElement) => () => void;
                    bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                    isAt(edge: "start" | "end"): boolean | undefined;
                    focusViewport(): void;
                    refresh(): void;
                };
            }, import("../../index.js").BaseSlotProps, {}>;
            "scroll-to-end": import("../../index.js").SlotDefinition<ScrollAreaModel, {
                scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
                scrollToStart: (options?: ScrollAreaScrollOptions) => void;
                isAtEnd: () => boolean;
                isAtStart: () => boolean;
                isSticking: () => boolean;
                internal: {
                    bindRoot: (el: HTMLElement) => () => void;
                    bindViewport: (el: HTMLElement) => () => void;
                    bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                    scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                    isAt(edge: "start" | "end"): boolean | undefined;
                    focusViewport(): void;
                    refresh(): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaScrollToEndState>>;
        };
    };
    name: string;
    id: string;
    get: () => ScrollAreaModel;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
        scrollToStart: (options?: ScrollAreaScrollOptions) => void;
        isAtEnd: () => boolean;
        isAtStart: () => boolean;
        isSticking: () => boolean;
        internal: {
            bindRoot: (el: HTMLElement) => () => void;
            bindViewport: (el: HTMLElement) => () => void;
            bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
            bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
            scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
            isAt(edge: "start" | "end"): boolean | undefined;
            focusViewport(): void;
            refresh(): void;
        };
    };
    part: <S extends "scrollbar" | "root" | "content" | "viewport" | "thumb" | "corner" | "scroll-to-end">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
        viewport: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
        content: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
        scrollbar: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, NoInfer<ScrollAreaScrollbarProps> & import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaScrollbarState>>;
        thumb: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, NoInfer<ScrollAreaScrollbarProps> & import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaThumbState>>;
        corner: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
        "scroll-to-end": import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaScrollToEndState>>;
    }[S]>, rendering?: boolean) => Part<ScrollAreaModel, {
        scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
        scrollToStart: (options?: ScrollAreaScrollOptions) => void;
        isAtEnd: () => boolean;
        isAtStart: () => boolean;
        isSticking: () => boolean;
        internal: {
            bindRoot: (el: HTMLElement) => () => void;
            bindViewport: (el: HTMLElement) => () => void;
            bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
            bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
            scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
            isAt(edge: "start" | "end"): boolean | undefined;
            focusViewport(): void;
            refresh(): void;
        };
    }, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
        viewport: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
        content: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
        scrollbar: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, NoInfer<ScrollAreaScrollbarProps> & import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaScrollbarState>>;
        thumb: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, NoInfer<ScrollAreaScrollbarProps> & import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaThumbState>>;
        corner: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
        "scroll-to-end": import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaScrollToEndState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
        scrollToStart: (options?: ScrollAreaScrollOptions) => void;
        isAtEnd: () => boolean;
        isAtStart: () => boolean;
        isSticking: () => boolean;
        internal: {
            bindRoot: (el: HTMLElement) => () => void;
            bindViewport: (el: HTMLElement) => () => void;
            bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
            bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
            scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
            isAt(edge: "start" | "end"): boolean | undefined;
            focusViewport(): void;
            refresh(): void;
        };
    }>) => void;
    preview(next: {
        /**
         * When the scrollbars show: "auto" whenever the content overflows, "always"
         * even when it doesn't, "scroll" while scrolling, and "hover" while
         * scrolling or while the pointer is over the scroll area. Each scrollbar has
         * `data-visible` while it should show; style that.
         * @defaultValue "hover"
         */
        type?: ScrollAreaType;
        /**
         * How long scrollbars stay after they stop being needed, in ms, with "scroll" and "hover".
         * @defaultValue 600
         */
        scrollHideDelay?: number;
        /**
         * Keeps the end in view while the content grows, like a chat or streamed
         * output: it starts at the bottom and stays there. Scrolling toward the top
         * lets go, and scrolling back to the bottom sticks again.
         * @defaultValue false
         */
        stickToEnd?: boolean;
        /** Drives it from anywhere. Create one with `createScrollAreaController()`. */
        controller?: ScrollAreaController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): ScrollAreaModel | undefined;
    readonly derives: boolean;
    view<T>(state: ScrollAreaModel, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * When the scrollbars show: "auto" whenever the content overflows, "always"
         * even when it doesn't, "scroll" while scrolling, and "hover" while
         * scrolling or while the pointer is over the scroll area. Each scrollbar has
         * `data-visible` while it should show; style that.
         * @defaultValue "hover"
         */
        type?: ScrollAreaType;
        /**
         * How long scrollbars stay after they stop being needed, in ms, with "scroll" and "hover".
         * @defaultValue 600
         */
        scrollHideDelay?: number;
        /**
         * Keeps the end in view while the content grows, like a chat or streamed
         * output: it starts at the bottom and stays there. Scrolling toward the top
         * lets go, and scrolling back to the bottom sticks again.
         * @defaultValue false
         */
        stickToEnd?: boolean;
        /** Drives it from anywhere. Create one with `createScrollAreaController()`. */
        controller?: ScrollAreaController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * When the scrollbars show: "auto" whenever the content overflows, "always"
         * even when it doesn't, "scroll" while scrolling, and "hover" while
         * scrolling or while the pointer is over the scroll area. Each scrollbar has
         * `data-visible` while it should show; style that.
         * @defaultValue "hover"
         */
        type?: ScrollAreaType;
        /**
         * How long scrollbars stay after they stop being needed, in ms, with "scroll" and "hover".
         * @defaultValue 600
         */
        scrollHideDelay?: number;
        /**
         * Keeps the end in view while the content grows, like a chat or streamed
         * output: it starts at the bottom and stays there. Scrolling toward the top
         * lets go, and scrolling back to the bottom sticks again.
         * @defaultValue false
         */
        stickToEnd?: boolean;
        /** Drives it from anywhere. Create one with `createScrollAreaController()`. */
        controller?: ScrollAreaController;
    } & PrimitiveOptions & {
        id: string;
    }) => ScrollAreaModel;
    follow(current: () => {
        /**
         * When the scrollbars show: "auto" whenever the content overflows, "always"
         * even when it doesn't, "scroll" while scrolling, and "hover" while
         * scrolling or while the pointer is over the scroll area. Each scrollbar has
         * `data-visible` while it should show; style that.
         * @defaultValue "hover"
         */
        type?: ScrollAreaType;
        /**
         * How long scrollbars stay after they stop being needed, in ms, with "scroll" and "hover".
         * @defaultValue 600
         */
        scrollHideDelay?: number;
        /**
         * Keeps the end in view while the content grows, like a chat or streamed
         * output: it starts at the bottom and stays there. Scrolling toward the top
         * lets go, and scrolling back to the bottom sticks again.
         * @defaultValue false
         */
        stickToEnd?: boolean;
        /** Drives it from anywhere. Create one with `createScrollAreaController()`. */
        controller?: ScrollAreaController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: ScrollAreaModel, before?: ScrollAreaOptions | undefined) => Partial<ScrollAreaModel> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
        viewport: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
        content: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaState>>;
        scrollbar: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, NoInfer<ScrollAreaScrollbarProps> & import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaScrollbarState>>;
        thumb: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, NoInfer<ScrollAreaScrollbarProps> & import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaThumbState>>;
        corner: import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
        "scroll-to-end": import("../../index.js").SlotDefinition<ScrollAreaModel, {
            scrollToEnd: (options?: ScrollAreaScrollOptions) => void;
            scrollToStart: (options?: ScrollAreaScrollOptions) => void;
            isAtEnd: () => boolean;
            isAtStart: () => boolean;
            isSticking: () => boolean;
            internal: {
                bindRoot: (el: HTMLElement) => () => void;
                bindViewport: (el: HTMLElement) => () => void;
                bindScrollbar: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                bindThumb: (el: HTMLElement, axis: import("./scroll-area-model.js").Axis) => () => void;
                scrollToEdge: (edge: "start" | "end", { behavior }?: ScrollAreaScrollOptions) => void;
                isAt(edge: "start" | "end"): boolean | undefined;
                focusViewport(): void;
                refresh(): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<ScrollAreaScrollToEndState>>;
    };
};
/**
 * The type of `scrollArea`.
 * @stable
 */
interface ScrollAreaPrimitive extends Named<typeof scrollAreaPrimitive> {
}
/**
 * The scroll area primitive, with the slots `root`, `viewport`, `content`,
 * `scrollbar`, `thumb`, `corner`, `scroll-to-end`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const scrollArea: ScrollAreaPrimitive;
export { createScrollAreaController, scrollArea, type ScrollAreaController, type ScrollAreaOptions, type ScrollAreaPrimitive, type ScrollAreaScrollbarProps, type ScrollAreaScrollbarState, type ScrollAreaScrollOptions, type ScrollAreaScrollToEndState, type ScrollAreaState, type ScrollAreaThumbState, type ScrollAreaType, };

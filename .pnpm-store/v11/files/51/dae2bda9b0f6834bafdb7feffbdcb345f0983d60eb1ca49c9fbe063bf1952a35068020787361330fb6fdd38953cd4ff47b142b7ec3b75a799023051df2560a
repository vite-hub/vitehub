import { type PhysicalSide, type Side } from "./sides.js";
/**
 * How a popup lines up along the side it opens on.
 * @stable
 */
type Align = "start" | "center" | "end";
/**
 * Something to position against that isn't an element: a point, like the
 * pointer for a context menu, or anything with a bounding rectangle, like a
 * text selection's range. Read on every check, so it can move.
 * @stable
 */
type VirtualAnchor = {
    getBoundingClientRect: () => {
        x: number;
        y: number;
        width: number;
        height: number;
    };
} | {
    x: number;
    y: number;
};
/**
 * An element, a point or a rectangle a popup is positioned against.
 * @stable
 */
type Anchor = HTMLElement | VirtualAnchor;
/**
 * Placement options every positioned popup takes. Components document their own defaults.
 * @stable
 */
type PositionProps = {
    /** Which side of the anchor the popup opens on. Flips to the other side when there isn't room. */
    side?: Side;
    /** How the popup lines up with the anchor along that side. `start` and `end` follow the reading direction. */
    align?: Align;
    /** Gap between the anchor and the popup, in pixels. */
    sideOffset?: number;
    /** Shift along the anchor, in pixels. */
    alignOffset?: number;
    /**
     * Space to keep from the viewport edges, in pixels.
     * @defaultValue 8
     */
    collisionPadding?: number;
    /**
     * Space to keep between the arrow and the popup's corners, in pixels.
     * @defaultValue 6
     */
    arrowPadding?: number;
    /**
     * Positions the popup against this instead of its trigger: an element, a CSS selector, a point
     * like `{ x, y }`, or anything with `getBoundingClientRect()`. It's read on every check, so it can
     * move. A controller's `open({ anchor })` wins for that open.
     */
    anchor?: Anchor | string | null;
};
/**
 * Where a popup renders, for the cases the top layer doesn't cover.
 * @stable
 */
type PortalProps = {
    /**
     * Renders the popup into this element instead of in place, like a container
     * inside a shadow root or an iframe. On web components, a CSS selector.
     * Nested popups render into it too, unless they set their own.
     */
    container?: Element | DocumentFragment | null;
};
declare function anchorRect(anchor: Anchor | Rect): {
    x: number;
    y: number;
    width: number;
    height: number;
    left: number;
    top: number;
    right: number;
    bottom: number;
};
/**
 * How `position` places an element against its anchor.
 * @experimental
 */
type PositionOptions = {
    /** Which side of the anchor it opens on. @defaultValue "bottom" */
    side?: Side;
    /** How it lines up with the anchor along that side. @defaultValue "start" */
    align?: Align;
    /** Gap between the anchor and the element, in pixels. @defaultValue 4 */
    sideOffset?: number;
    /** Shift along the anchor, in pixels. @defaultValue 0 */
    alignOffset?: number;
    /** Space to keep from the viewport edges, in pixels. @defaultValue 8 */
    collisionPadding?: number;
    /**
     * An element inside that points at the anchor, like an arrow, placed along
     * the edge facing it. A function is read on every check, so an arrow that
     * mounts later is still found.
     */
    arrow?: HTMLElement | null | (() => HTMLElement | null | undefined);
    /** Space to keep between the arrow and the corners, in pixels. @defaultValue 6 */
    arrowPadding?: number;
};
type Placement = Required<Omit<PositionOptions, "arrow" | "arrowPadding" | "side">> & {
    side: PhysicalSide;
};
type Rect = {
    x: number;
    y: number;
    width: number;
    height: number;
};
type Viewport = {
    x?: number;
    y?: number;
    width: number;
    height: number;
};
declare function computePlacement(anchor: Rect, size: {
    width: number;
    height: number;
}, visible: Viewport, placement: Omit<Placement, "side"> & {
    side: Side;
    rtl?: boolean;
    inside?: boolean;
}): {
    side: "top" | "left" | "right" | "bottom";
    align: Align;
    available: {
        width: number;
        height: number;
    };
    inside: boolean;
    x: number;
    y: number;
};
declare function preparePosition(): void;
/**
 * Places a popup beside its anchor and keeps it there while anything moves,
 * flipping to the other side when there isn't room. The anchor can be an
 * element, a point like `{ x, y }` for a context menu at the pointer, or
 * anything with `getBoundingClientRect`, like a text selection's range. Sets
 * `data-side`, `data-align`, `--available-width`, `--available-height` and
 * `--transform-origin`. Works in the top layer and inside transformed
 * containers. Options can be a function, read on every check, so a popup
 * follows changes like a new side while it's open. `onAnchorHidden` runs once
 * each time an anchor element still on the page stops rendering. Returns the cleanup.
 *
 * ```ts
 * const stop = position({ x: event.clientX, y: event.clientY }, menu, { side: "bottom", align: "start", sideOffset: 2 })
 * ```
 * @experimental
 */
declare function position(anchorOrGetter: Anchor | (() => Anchor | null | undefined), el: HTMLElement, optionsOrGetter?: PositionOptions | (() => PositionOptions), onAnchorHidden?: () => void): (() => void) & {
    follow: () => void;
    place(): void;
};
declare function exactSize(style: Pick<CSSStyleDeclaration, "boxSizing" | "width" | "height" | "getPropertyValue">, offsets: {
    width: number;
    height: number;
}): {
    width: number;
    height: number;
    exact: {
        width: boolean;
        height: boolean;
    };
};
declare function untransformed(rect: {
    x: number;
    y: number;
    width: number;
    height: number;
}, size: {
    width: number;
    height: number;
    exact?: {
        width: boolean;
        height: boolean;
    };
}, style: {
    transformOrigin: string;
    translate: string;
    rotate?: string;
    scale?: string;
    transform?: string;
}): {
    x: number;
    y: number;
    scale: {
        x: number;
        y: number;
    };
};
declare function computeArrow(anchor: Rect, popup: Rect, arrow: {
    width: number;
    height: number;
}, side: PhysicalSide, padding: number): {
    offset: number;
    clamped: boolean;
};
declare function arrowOffset(anchor: Rect, box: Rect, side: PhysicalSide, padding: number): number;
export { type Align, type Anchor, anchorRect, arrowOffset, computeArrow, computePlacement, exactSize, type PortalProps, position, type PositionOptions, preparePosition, type PositionProps, untransformed, type VirtualAnchor, };

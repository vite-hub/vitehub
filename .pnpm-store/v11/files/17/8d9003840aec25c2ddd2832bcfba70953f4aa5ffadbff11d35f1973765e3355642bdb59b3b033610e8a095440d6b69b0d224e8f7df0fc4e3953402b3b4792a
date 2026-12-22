/**
 * A side of the anchor. `start` and `end` are logical: left and right, swapped in right-to-left
 * layouts. `inline-start` and `inline-end` are the same sides, as CSS logical values name them.
 * @stable
 */
type Side = "top" | "bottom" | "left" | "right" | "start" | "end" | "inline-start" | "inline-end";
/** A side on screen, after logical sides are resolved. */
type PhysicalSide = "top" | "bottom" | "left" | "right";
declare const isLogical: (side: Side) => side is "end" | "start" | "inline-start" | "inline-end";
declare function physicalSide(side: Side, rtl?: boolean): "top" | "left" | "right" | "bottom";
declare const opposite: Record<PhysicalSide, PhysicalSide>;
export { isLogical, opposite, physicalSide, type PhysicalSide, type Side };

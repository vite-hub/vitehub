import { layoutBox } from "../platform/layout.js";
/**
 * The item under a mouse or pen, for an indicator that follows hover while
 * `enabled()` says so. `itemOf` finds the item an event's target is in, or
 * none. Disabled items are passed over. `listen` moves the listeners to the
 * current list, and `stop` removes them.
 */
declare function trackHover(options: {
    list: () => HTMLElement | null | undefined;
    itemOf: (target: Element) => HTMLElement | null | undefined;
    enabled: () => boolean;
    onChange: () => void;
}): {
    hovered: () => HTMLElement | undefined;
    listen(): void;
    stop: () => void;
};
/**
 * Keeps an indicator over a list's active item, like the selected tab, without
 * a render: measures the item against the list once they bind, whenever
 * `subscribe` calls back, and whenever the list or an item changes size, and
 * hands the box to `write`. Returns a cleanup.
 */
declare function bindIndicator(options: {
    list: () => HTMLElement | null | undefined;
    active: () => HTMLElement | null | undefined;
    itemSelector: string;
    subscribe: (listener: () => void) => () => void;
    write: (box: ReturnType<typeof layoutBox> | undefined) => void;
    followHover: () => boolean;
}): () => void;
declare function directionBetween(from: {
    left: number;
    top: number;
} | undefined, to: {
    left: number;
    top: number;
} | undefined, orientation: "horizontal" | "vertical"): "none" | "left" | "right" | "down" | "up";
export { bindIndicator, directionBetween, trackHover };

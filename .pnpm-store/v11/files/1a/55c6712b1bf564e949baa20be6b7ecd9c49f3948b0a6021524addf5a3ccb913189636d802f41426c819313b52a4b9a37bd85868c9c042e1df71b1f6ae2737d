/**
 * The top layer (the popover attribute) keeps popups above everything without
 * portals. Older browsers lack it, and adapters portal to the body instead.
 * @stable
 */
declare function supportsTopLayer(): boolean;
declare function watchPortals(watch: (container: Element | DocumentFragment) => void): () => void;
/**
 * Where a popup should render. An explicit container wins. Without top layer
 * support, the body. Otherwise null: render in place.
 */
declare function portalTarget(container?: Element | DocumentFragment | null): Element | DocumentFragment | null;
/**
 * Notes where a node a popup moved into its container sits in the app: a
 * node left in its place, or one in the popup around it.
 */
declare function renderedAt(node: Node, place: () => Node | null | undefined): void;
declare function placeOf(node: Node): Node | undefined;
declare function rendersInside(outer: Node, node: Node | null | undefined): boolean;
declare function activeElement(doc?: Document): HTMLElement | null;
declare function composedHops(node: Node): Node[];
declare function composedContains(container: Node, node: Node): boolean;
declare function composedClosest<T extends Element>(node: Node, selector: string): T | null;
declare function prefersReducedMotion(): boolean;
/**
 * Overrides platform detection for shortcuts and their labels, like in tests or on the server.
 * @stable
 */
declare function setPlatform(platform: "apple" | "other"): void;
declare function isApple(): boolean;
declare function initialApple(): boolean;
/**
 * "mod+shift+n" becomes "Meta+Shift+N" on Apple platforms and "Control+Shift+N" elsewhere.
 * Several shortcuts for one action, like "mod+shift+z mod+y", stay apart by a space.
 * @stable
 */
declare function ariaKeyshortcuts(shortcut: string, apple?: boolean): string;
/**
 * What to show next to an item: "⌘N" on Apple platforms, "Ctrl+N" elsewhere.
 * The text is wrapped in a left-to-right isolate, so a right-to-left layout
 * never reorders it into "N⌘". Of several shortcuts for one action, like
 * "mod+shift+z mod+y", it shows the first.
 * @stable
 */
declare function formatShortcut(shortcut: string, apple?: boolean): string;
declare function matchedShortcut(event: KeyboardEvent, shortcut: string, apple?: boolean): string | undefined;
/**
 * Whether a key press matches a shortcut like `"mod+k"`. `mod` is Command on
 * Apple platforms and Control elsewhere, and letters match by physical key
 * when the layout types another character, like Option+N on a Mac, as does
 * punctuation held with Option or Shift, like Option+, on a Mac. A symbol
 * matches whether or not the layout needs Shift to type it, like `"?"`.
 * Several shortcuts with a space between, like `"mod+shift+z mod+y"`, match
 * when any does.
 * @experimental
 */
declare function matchesShortcut(event: KeyboardEvent, shortcut: string, apple?: boolean): boolean;
declare function hasCommandModifier(keys: string): boolean;
export { activeElement, ariaKeyshortcuts, composedClosest, composedContains, composedHops, formatShortcut, hasCommandModifier, initialApple, isApple, matchedShortcut, matchesShortcut, placeOf, portalTarget, prefersReducedMotion, renderedAt, rendersInside, setPlatform, supportsTopLayer, watchPortals, };

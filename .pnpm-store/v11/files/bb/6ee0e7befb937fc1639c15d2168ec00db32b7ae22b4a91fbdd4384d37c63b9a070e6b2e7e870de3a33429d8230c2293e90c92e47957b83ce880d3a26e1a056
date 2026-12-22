/**
 * Adds a listener and returns what removes it.
 */
declare function on<Type extends keyof HTMLElementEventMap>(target: HTMLElement | Document | Window, type: Type, listener: (event: HTMLElementEventMap[Type]) => void, options?: AddEventListenerOptions): () => void;
/**
 * Adds a listener to a document and returns what removes it, through one
 * listener per type and phase shared by every caller. Adding and removing a
 * listener looks through the others on the target, so a page of controls
 * that each add their own mounts and unmounts in quadratic time. Listeners
 * run in the order they were added, all where the first one was, so a
 * listener that must run after the page's own, to see it cancel, uses `on`.
 */
declare function onDocument<Type extends keyof DocumentEventMap>(doc: Document, type: Type, listener: (event: DocumentEventMap[Type]) => void, capture?: boolean): () => void;
declare const selectEvent: () => Event;
/**
 * Whether an event belongs to an input method composing text, like Enter
 * choosing one of its candidates or an `input` event for a half-typed word, so
 * a handler leaves it alone. Safari ends a composition with `isComposing`
 * false, so key code 229 counts too. Takes a key or input event, from the DOM or React.
 * @experimental
 */
declare function isComposing(event: {
    isComposing?: boolean;
    keyCode?: number;
} | {
    nativeEvent: Event | {
        isComposing?: boolean;
        keyCode?: number;
    };
}): boolean;
declare function isEditing(target: EventTarget | null): boolean;
export { isComposing, isEditing, on, onDocument, selectEvent };

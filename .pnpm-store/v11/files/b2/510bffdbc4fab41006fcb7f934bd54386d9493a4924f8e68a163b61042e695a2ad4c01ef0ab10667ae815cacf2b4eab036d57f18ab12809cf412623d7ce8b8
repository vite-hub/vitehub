declare function isKeyboardOpen(view: Window, size: ViewportSize, keyboard: number): boolean;
declare function keyboardInset(view: Window, size: ViewportSize, keyboard: number): number;
declare function trackKeyboard(el: HTMLElement, onChange?: {
    before: () => void;
    after: () => void;
}): () => void;
type ViewportSize = {
    width: number;
    layoutHeight: number;
    height: number;
    offsetTop: number;
    scale: number;
};
type KeyboardFollower = (size: ViewportSize, keyboard: number, event?: Event) => void;
declare function followKeyboard(view: Window, follower: KeyboardFollower, size?: {
    width: number;
    layoutHeight: number;
    height: number;
    offsetTop: number;
    scale: number;
}): () => void;
/**
 * Measures the viewport for `trackKeyboard` later in the same task. Like
 * `measureScrollerEarly`: a dialog calls it as it starts to open, while
 * reading layout is free, instead of after it rendered and locked the page.
 */
declare function measureViewportEarly(view: Window | null | undefined): void;
export { followKeyboard, isKeyboardOpen, keyboardInset, measureViewportEarly, trackKeyboard, type ViewportSize, };

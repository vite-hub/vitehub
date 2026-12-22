declare function holdFocus(event: Event, { el }: {
    el: HTMLElement | undefined;
}): void;
declare const pressKeepsFocus: {
    pointerdown: typeof holdFocus;
    mousedown: typeof holdFocus;
};
declare function createTouchPress(): {
    start(event: PointerEvent): void;
    hold(leave: () => void): boolean;
    cancel: () => void;
};
type TouchPress = ReturnType<typeof createTouchPress>;
export { createTouchPress, holdFocus, pressKeepsFocus, type TouchPress };

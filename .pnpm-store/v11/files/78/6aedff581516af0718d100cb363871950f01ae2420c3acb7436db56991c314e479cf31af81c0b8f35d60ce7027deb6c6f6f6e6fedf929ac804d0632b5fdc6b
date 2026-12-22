declare function createWheelRest(wait: number): {
    /** Hears a wheel event, and says whether it scrolls along the scroller's axis. */
    wheel(event: WheelEvent, vertical: boolean): boolean;
    /** Whether a rest now comes while the wheel still turns, and so waits. */
    holds(): boolean;
    /** Whether the last rest waited, so the scroll rests on a timer, not at `scrollend`. */
    held: () => boolean;
};
export { createWheelRest };

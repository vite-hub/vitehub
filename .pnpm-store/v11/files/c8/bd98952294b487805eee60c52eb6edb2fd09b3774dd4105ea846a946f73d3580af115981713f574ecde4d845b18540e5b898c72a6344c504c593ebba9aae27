// src/foundation/motion/wheel-rest.ts
function createWheelRest(wait) {
  let wheelAt = -Infinity;
  let held = false;
  return {
    /** Hears a wheel event, and says whether it scrolls along the scroller's axis. */
    wheel(event, vertical) {
      const shifted = event.shiftKey && !event.deltaX;
      const sideways = shifted ? event.deltaY : event.deltaX;
      const down = shifted ? 0 : event.deltaY;
      if (!(vertical ? down : sideways)) {
        return false;
      }
      wheelAt = performance.now();
      return true;
    },
    /** Whether a rest now comes while the wheel still turns, and so waits. */
    holds() {
      held = performance.now() - wheelAt < wait;
      return held;
    },
    /** Whether the last rest waited, so the scroll rests on a timer, not at `scrollend`. */
    held: () => held
  };
}
export {
  createWheelRest
};

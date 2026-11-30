import { getMotionSlowFactor } from "@vite-hub/ui/motion";

export { createSpring, getMotionSlowFactor } from "@vite-hub/ui/motion";

export function onEachFrame(step: (seconds: number) => boolean | void): () => void {
  let previous: number | undefined;
  let frame: number;
  const tick = (time: number) => {
    const seconds = previous === undefined ? 0.016 : Math.min(0.032, (time - previous) / 1000);
    previous = time;
    frame = requestAnimationFrame(tick);
    if (step(seconds / getMotionSlowFactor()) === false) cancelAnimationFrame(frame);
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
}

import { onReducedMotionChange, prefersReducedMotion } from "./reduced-motion.ts";
import { motionSettings } from "./settings.ts";

/** How stiff a spring is and how fast it loses its speed. */
export interface SpringPreset {
  stiffness: number;
  damping: number;
}

/** The named springs of docs/design/motion.md. Use them, not numbers of your own. */
export const springs = {
  snappy: { stiffness: 520, damping: 34 },
  glide: { stiffness: 800, damping: 57 },
  soft: { stiffness: 380, damping: 20 },
} as const satisfies Record<string, SpringPreset>;

export interface SpringTarget {
  /** Another spring from now on, such as the release of a press. */
  preset?: SpringPreset;
  /** Speed to add, in units of the value per second, such as the speed of a flick. */
  velocity?: number;
  /**
   * Go to the target in this many seconds with an ease-out curve, and not with the spring. Use it for the 150ms
   * crossfade under reduced motion. Without it, a spring jumps to its target under reduced motion.
   */
  tween?: number;
}

export interface Spring {
  readonly value: number;
  readonly velocity: number;
  readonly target: number;
  /** True while the spring moves. */
  readonly active: boolean;
  /** Moves to `target`. A spring that already moves keeps its speed, so a fast second change never jumps. */
  to(target: number, options?: SpringTarget): void;
  /** Jumps to `value` and stops. */
  set(value: number): void;
  /** Stops where it is. */
  stop(): void;
}

/** Called on each frame with the new value and its speed, and once more with the target when the spring settles. */
export type SpringFrame = (value: number, velocity: number) => void;

export type FrameStep = (seconds: number) => boolean | void;

interface SpringState {
  value: number;
  velocity: number;
  target: number;
  tolerance: number;
  preset: SpringPreset;
  tween: { from: number; elapsed: number; duration: number } | undefined;
  frame: SpringFrame;
}

const minTolerance = 0.0005;
const maxTolerance = 0.25;
const relativeTolerance = 0.0025;

function toleranceFor(state: SpringState): number {
  const span = Math.hypot(state.target - state.value, state.velocity / Math.sqrt(state.preset.stiffness));
  return Math.min(maxTolerance, Math.max(minTolerance, span * relativeTolerance));
}

const live = new Map<SpringState, number>();
const steps = new Set<FrameStep>();
const flushes = new Set<() => void>();
let inFrame = false;
let revision = 0;
let watchingReducedMotion = false;
let frameId = 0;
let lastTime = 0;
let slowFactor: number | undefined;

function drainFlushes(): void {
  if (!flushes.size) return;
  const pending = Array.from(flushes);
  flushes.clear();
  for (const run of pending) run();
}

/**
 * Runs `fn` once after all springs advance in the current frame. Outside a frame (such as during `spring.set()`),
 * runs `fn` immediately.
 */
export function flushAfterFrame(fn: () => void): void {
  if (inFrame) {
    flushes.add(fn);
    return;
  }
  fn();
}

/** Removes a pending post-spring flush callback scheduled for the current frame. */
export function cancelFrameFlush(fn: () => void): void {
  flushes.delete(fn);
}

/**
 * Makes every spring run `factor` times slower, such as 4 to record at ¼×. 1 is real time. It also slows tweens,
 * and every other copy of this module on the page that has no factor of its own.
 */
export function setMotionSlowFactor(factor: number): void {
  if (!(factor > 0)) throw new RangeError(`The motion slow factor must be above 0. It is ${factor}.`);
  slowFactor = factor;
  motionSettings.slowFactor = factor;
}

export function getMotionSlowFactor(): number {
  return slowFactor ?? motionSettings.slowFactor ?? 1;
}

function frame(time: number): void {
  try {
    runFrame(time);
  }
  finally {
    if (live.size || steps.size) frameId = requestAnimationFrame(frame);
    else {
      frameId = 0;
      lastTime = 0;
    }
  }
}

function runFrame(time: number): void {
  const step = Math.min(0.032, lastTime ? (time - lastTime) / 1000 : 0.016) / getMotionSlowFactor();
  lastTime = time;
  const batch = Array.from(live);
  const frameSteps = Array.from(steps);
  inFrame = true;
  try {
    for (const [spring, queued] of batch) {
      if (live.get(spring) !== queued) continue;
      if (spring.tween) {
        const tween = spring.tween;
        tween.elapsed += step;
        const progress = Math.min(1, tween.elapsed / tween.duration);
        const eased = 1 - (1 - progress) ** 3;
        const next = tween.from + (spring.target - tween.from) * eased;
        spring.velocity = (next - spring.value) / (step || 1);
        spring.value = next;
        if (progress >= 1) settle(spring);
      }
      else {
        const { stiffness, damping } = spring.preset;
        const part = step / 6;
        for (let index = 0; index < 6; index++) {
          const force = -stiffness * (spring.value - spring.target) - damping * spring.velocity;
          spring.velocity += force * part;
          spring.value += spring.velocity * part;
        }
        const error = spring.value - spring.target;
        if (error * error + (spring.velocity * spring.velocity) / stiffness <= spring.tolerance * spring.tolerance) settle(spring);
      }
      spring.frame(spring.value, spring.velocity);
    }
    drainFlushes();
  }
  finally {
    inFrame = false;
    flushes.clear();
  }
  for (const run of frameSteps) {
    if (steps.has(run) && run(step) === false) steps.delete(run);
  }
}

function settle(spring: SpringState): void {
  spring.value = spring.target;
  spring.velocity = 0;
  spring.tolerance = minTolerance;
  spring.tween = undefined;
  live.delete(spring);
}

function start(spring: SpringState): void {
  live.set(spring, ++revision);
  if (!frameId) frameId = requestAnimationFrame(frame);
}

export function onEachFrame(step: FrameStep): () => void {
  const run: FrameStep = seconds => step(seconds);
  steps.add(run);
  if (!frameId) frameId = requestAnimationFrame(frame);
  return () => {
    steps.delete(run);
  };
}

function settleMovement(reduced: boolean): void {
  if (!reduced) return;
  inFrame = true;
  try {
    const batch = Array.from(live);
    for (const [spring, queued] of batch) {
      if (live.get(spring) !== queued || spring.tween) continue;
      settle(spring);
      spring.frame(spring.value, 0);
    }
    drainFlushes();
  }
  finally {
    inFrame = false;
    flushes.clear();
  }
}

/**
 * A spring on one number, such as a scale amount or a position in pixels. All springs share one frame loop, which
 * stops when no spring moves. `onFrame` writes the value where it belongs.
 */
export function createSpring(initial: number, onFrame: SpringFrame, preset: SpringPreset = springs.snappy): Spring {
  const state: SpringState = { value: initial, velocity: 0, target: initial, tolerance: minTolerance, preset, tween: undefined, frame: onFrame };
  const spring: Spring = {
    get value() {
      return state.value;
    },
    get velocity() {
      return state.velocity;
    },
    get target() {
      return state.target;
    },
    get active() {
      return live.has(state);
    },
    to(target, options = {}) {
      if (options.preset) state.preset = options.preset;
      if (options.tween === undefined && prefersReducedMotion()) return spring.set(target);
      if (options.tween === undefined && !watchingReducedMotion) {
        watchingReducedMotion = true;
        onReducedMotionChange(settleMovement);
      }
      const wasSpring = live.has(state) && !state.tween;
      state.target = target;
      if (options.velocity !== undefined) state.velocity += options.velocity;
      state.tween = options.tween === undefined ? undefined : { from: state.value, elapsed: 0, duration: options.tween };
      if (!state.tween) {
        const tolerance = toleranceFor(state);
        state.tolerance = wasSpring ? Math.max(state.tolerance, tolerance) : tolerance;
      }
      start(state);
    },
    set(value) {
      state.value = state.target = value;
      state.velocity = 0;
      state.tolerance = minTolerance;
      state.tween = undefined;
      live.delete(state);
      onFrame(value, 0);
    },
    stop() {
      state.velocity = 0;
      state.tolerance = minTolerance;
      state.tween = undefined;
      live.delete(state);
    },
  };
  return spring;
}

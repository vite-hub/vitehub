import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forceReducedMotion } from "../src/motion/reduced-motion.ts";
import { cancelFrameFlush, createSpring, flushAfterFrame, setMotionSlowFactor, springs } from "../src/motion/spring.ts";
import { stubAnimationFrames } from "./support/dom.ts";

let raf: ReturnType<typeof stubAnimationFrames>;
const tick = (frames = 1) => raf.tick(frames);
const framesUntilIdle = (limit = 2000) => raf.flush(limit);

beforeEach(() => {
  raf = stubAnimationFrames();
});

afterEach(() => {
  setMotionSlowFactor(1);
  forceReducedMotion(undefined);
});

describe("createSpring", () => {
  it("converges on its target and reports the exact target last", () => {
    const values: number[] = [];
    const spring = createSpring(0, value => values.push(value));
    spring.to(100);
    framesUntilIdle();
    expect(values.at(-1)).toBe(100);
    expect(spring.value).toBe(100);
    expect(spring.velocity).toBe(0);
    expect(spring.active).toBe(false);
  });

  it("keeps its speed when it gets a new target", () => {
    const spring = createSpring(0, () => {});
    spring.to(100);
    tick(2);
    const speed = spring.velocity;
    expect(speed).toBeGreaterThan(0);
    spring.to(-100);
    expect(spring.velocity).toBe(speed);
    const before = spring.value;
    tick();
    expect(spring.value).toBeGreaterThan(before);
  });

  it("adds the speed of a flick", () => {
    const spring = createSpring(0, () => {});
    spring.to(0, { velocity: 500 });
    tick();
    expect(spring.value).toBeGreaterThan(0);
  });

  it.each([["snappy", springs.snappy, 0.6], ["soft", springs.soft, 1.2]] as const)("settles the %s preset in under %ss", (_name, preset, seconds) => {
    const spring = createSpring(0, () => {}, preset);
    spring.to(1);
    expect(framesUntilIdle() / 60).toBeLessThan(seconds);
  });

  it("passes rest further with the soft preset than with the snappy preset", () => {
    const peak = (preset: { stiffness: number; damping: number }) => {
      let max = 0;
      createSpring(0, value => (max = Math.max(max, value)), preset).to(1);
      framesUntilIdle();
      return max;
    };
    expect(peak(springs.soft)).toBeGreaterThan(1.1);
    expect(peak(springs.snappy)).toBeLessThan(1.05);
  });

  it("never passes rest with the glide preset, and is within 1% of it after 250ms", () => {
    let max = 0;
    const spring = createSpring(0, value => (max = Math.max(max, value)), springs.glide);
    spring.to(1);
    tick(15);
    expect(spring.value).toBeGreaterThan(0.99);
    framesUntilIdle();
    expect(max).toBeLessThanOrEqual(1);
  });

  it.each([
    [1, 0.4, 0.005],
    [111, 0.4, 0.35],
    [500, 0.45, 0.35],
  ] as const)("settles a glide of %s in under %ss with a final step under %s", (target, seconds, maxStep) => {
    const values: number[] = [];
    const spring = createSpring(0, value => values.push(value), springs.glide);
    spring.to(target);
    const frames = framesUntilIdle();
    expect(frames / 60).toBeLessThan(seconds);
    expect(values.at(-1)).toBe(target);
    expect(Math.abs(target - values.at(-2)!)).toBeLessThan(maxStep);
  });

  it("keeps its tolerance when retargeted near rest while still moving", () => {
    const spring = createSpring(0, () => {}, springs.glide);
    spring.to(111);
    tick(16);
    spring.to(111.1);
    expect(framesUntilIdle()).toBeLessThan(10);
    expect(spring.value).toBe(111.1);
  });

  it("asks for frames only while a spring moves", () => {
    const spring = createSpring(0, () => {});
    expect(raf.queue).toHaveLength(0);
    spring.to(1);
    spring.to(2);
    createSpring(0, () => {}).to(1);
    expect(raf.queue).toHaveLength(1);
    framesUntilIdle();
    expect(raf.queue).toHaveLength(0);
    const asked = raf.requests;
    tick(10);
    expect(raf.requests).toBe(asked);
  });

  it("runs as many times slower as the slow factor", () => {
    const run = () => {
      createSpring(0, () => {}).to(1);
      return framesUntilIdle();
    };
    const real = run();
    setMotionSlowFactor(4);
    const slow = run();
    expect(slow / real).toBeGreaterThan(3.8);
    expect(slow / real).toBeLessThan(4.2);
  });

  it("goes to its target in the given seconds with a tween", () => {
    const spring = createSpring(0, () => {});
    spring.to(1, { tween: 0.15 });
    expect(framesUntilIdle()).toBe(10);
    expect(spring.value).toBe(1);
  });

  it("jumps to its target under reduced motion, but still runs a tween", () => {
    forceReducedMotion(true);
    const values: number[] = [];
    const spring = createSpring(0, value => values.push(value));
    spring.to(1);
    expect(values).toEqual([1]);
    expect(raf.queue).toHaveLength(0);
    spring.to(0, { tween: 0.15 });
    expect(spring.active).toBe(true);
  });

  it("settles active movement when reduced motion turns on and leaves tweens running", () => {
    const fade = createSpring(0, () => {});
    const movement = createSpring(0, value => {
      if (value === 1) fade.to(1, { tween: 0.15 });
    });
    const runningFade = createSpring(0, () => {});
    runningFade.to(1, { tween: 0.15 });
    movement.to(1);
    tick();
    forceReducedMotion(true);
    expect(movement.value).toBe(1);
    expect(movement.active).toBe(false);
    expect(fade.value).toBe(0);
    expect(fade.active).toBe(true);
    expect(runningFade.active).toBe(true);
    framesUntilIdle();
    expect(fade.value).toBe(1);
    expect(runningFade.value).toBe(1);
  });

  it("advances segments queued in a frame callback only on the next frame", () => {
    const secondValues: number[] = [];
    const second = createSpring(0, value => secondValues.push(value));
    const values: number[] = [];
    const first = createSpring(0, value => {
      values.push(value);
      if (value !== 1) return;
      first.to(2, { tween: 0.001 });
      second.to(2, { tween: 0.001 });
    });
    first.to(1, { tween: 0.001 });
    second.to(1, { tween: 0.001 });
    tick();
    expect(values).toEqual([1]);
    expect(secondValues).toEqual([]);
    tick();
    expect(values).toEqual([1, 2]);
    expect(secondValues).toEqual([2]);
  });

  it("keeps the other springs moving after a frame callback throws", () => {
    const broken = createSpring(0, () => {
      throw new Error("broken frame callback");
    });
    broken.to(1);
    const values: number[] = [];
    const healthy = createSpring(0, value => values.push(value));
    healthy.to(100);
    expect(() => tick()).toThrow("broken frame callback");
    broken.stop();
    const before = values.length;
    tick(3);
    expect(values.length).toBeGreaterThan(before);
  });

  it("refuses a slow factor that is not above 0", () => {
    expect(() => setMotionSlowFactor(0)).toThrow(RangeError);
  });

  it("coalesces multiple springs sharing one flushAfterFrame callback into a single draw per frame", () => {
    let draws = 0;
    const draw = () => { draws++; };
    const a = createSpring(0, () => flushAfterFrame(draw));
    const b = createSpring(0, () => flushAfterFrame(draw));
    const c = createSpring(0, () => flushAfterFrame(draw));
    a.to(10);
    b.to(20);
    c.to(30);
    tick(1);
    expect(draws).toBe(1);
    tick(1);
    expect(draws).toBe(2);
    a.set(5);
    expect(draws).toBe(3);
    a.to(10);
    b.to(20);
    const cancelled = createSpring(0, () => {
      flushAfterFrame(draw);
      cancelFrameFlush(draw);
    });
    cancelled.to(1);
    tick(1);
    expect(draws).toBe(3);
    framesUntilIdle();
  });
});

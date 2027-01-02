import { afterEach, expect, it, vi } from "vitest";

async function copyOfMotion() {
  vi.resetModules();
  const { forceReducedMotion, onReducedMotionChange, prefersReducedMotion } = await import("../src/motion/reduced-motion.ts");
  const { getMotionSlowFactor, setMotionSlowFactor } = await import("../src/motion/spring.ts");
  return { forceReducedMotion, getMotionSlowFactor, onReducedMotionChange, prefersReducedMotion, setMotionSlowFactor };
}

afterEach(async () => {
  const { forceReducedMotion, setMotionSlowFactor } = await copyOfMotion();
  forceReducedMotion(undefined);
  setMotionSlowFactor(1);
  Reflect.deleteProperty(globalThis, Symbol.for("vite-hub.motion.settings"));
  vi.unstubAllGlobals();
});

it("shares the motion settings of the page between copies, and a copy's own setting wins", async () => {
  const query = Object.assign(new EventTarget(), { matches: false });
  const subscribe = vi.spyOn(query, "addEventListener");
  vi.stubGlobal("matchMedia", () => query);
  const app = await copyOfMotion();
  const installed = await copyOfMotion();
  expect(app.prefersReducedMotion).not.toBe(installed.prefersReducedMotion);
  const changes: boolean[] = [];
  installed.onReducedMotionChange(reduced => changes.push(reduced));

  app.forceReducedMotion(true);
  app.setMotionSlowFactor(4);
  expect(installed.prefersReducedMotion()).toBe(true);
  expect(installed.getMotionSlowFactor()).toBe(4);
  const late = await copyOfMotion();
  expect(late.prefersReducedMotion()).toBe(true);
  expect(late.getMotionSlowFactor()).toBe(4);

  app.forceReducedMotion(undefined);
  expect(installed.prefersReducedMotion()).toBe(false);
  expect(changes).toEqual([true, false]);

  expect(subscribe).toHaveBeenCalledTimes(1);
  query.matches = true;
  query.dispatchEvent(new Event("change"));
  expect(changes).toEqual([true, false, true]);
  expect(app.prefersReducedMotion()).toBe(true);

  installed.forceReducedMotion(false);
  installed.setMotionSlowFactor(2);
  app.forceReducedMotion(true);
  app.setMotionSlowFactor(8);
  expect(installed.prefersReducedMotion()).toBe(false);
  expect(installed.getMotionSlowFactor()).toBe(2);
  installed.forceReducedMotion(undefined);
});

it("notifies other copies of forced changes without matchMedia", async () => {
  vi.stubGlobal("matchMedia", undefined);
  const app = await copyOfMotion();
  const installed = await copyOfMotion();
  const changed = vi.fn();
  const stop = installed.onReducedMotionChange(changed);
  app.forceReducedMotion(true);
  expect(changed).toHaveBeenCalledWith(true);
  stop();
});

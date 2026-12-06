// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { morphText } from "../src/motion.ts";
import { discardMorph } from "../src/motion/helpers/text.ts";

let label: HTMLElement | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  if (label) discardMorph(label);
  label = undefined;
  // A letter timer left pending would fire after the test environment ends, with no requestAnimationFrame.
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function typingDelays(from: string, to: string): number[] {
  document.body.innerHTML = `<button><span id="label">${from}</span></button>`;
  label = document.querySelector<HTMLElement>("#label")!;
  morphText(label, from);
  const spy = vi.spyOn(globalThis, "setTimeout");
  morphText(label, to);
  return spy.mock.calls.map(([, delay]) => Number(delay)).filter(delay => delay > 0);
}

describe("morphText typing pace", () => {
  it("keeps the 55 ms step between letters of a short label", () => {
    expect(typingDelays("Go", "Go now")).toEqual([30, 85, 140, 195]);
  });

  it("types a long label in at most 240 ms after the first letter", () => {
    const delays = typingDelays("Go", `Go ${"x".repeat(60)}`);
    expect(delays).toHaveLength(61);
    expect(Math.max(...delays) - Math.min(...delays)).toBeLessThanOrEqual(240);
    expect(delays[1]! - delays[0]!).toBeLessThan(55);
  });
});

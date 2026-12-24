// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { morphText } from "../src/motion.ts";
import { discardMorph } from "../src/motion/helpers/text.ts";

let label: HTMLElement | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  try {
    if (label) discardMorph(label);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
    label = undefined;
    document.body.innerHTML = "";
  }
});

function typingDelays(from: string, to: string): number[] {
  document.body.innerHTML = `<button><span id="label">${from}</span></button>`;
  label = document.querySelector<HTMLElement>("#label")!;
  morphText(label, from);
  const spy = vi.spyOn(globalThis, "setTimeout");
  morphText(label, to);
  return spy.mock.calls.map(([, delay]) => Number(delay)).filter(delay => delay > 0);
}

function glyphs(): Array<string | undefined> {
  return [...label!.querySelectorAll<HTMLElement>("[data-motion-glyph]")].map(glyph => glyph.dataset.motionGlyph);
}

describe("morphText typing pace", () => {
  it("keeps the 55 ms step between letters of a short label", () => {
    expect(typingDelays("Go", "Go now")).toEqual([30, 85, 140, 195]);
  });

  it("types a Thai consonant with its marks as one letter", () => {
    expect(typingDelays("Go", "Go ส่วนตัว")).toHaveLength(6);
    expect(glyphs()).toEqual(["G", "o", " ", "ส่", "ว", "น", "ตั", "ว"]);
  });

  it("types an emoji joined with ZWJ as one letter", () => {
    expect(typingDelays("Hi", "Hi 👨‍👩‍👧")).toHaveLength(2);
    expect(glyphs()).toEqual(["H", "i", " ", "👨‍👩‍👧"]);
  });

  it("types a long label in at most 240 ms after the first letter", () => {
    const delays = typingDelays("Go", `Go ${"x".repeat(60)}`);
    expect(delays).toHaveLength(61);
    expect(Math.max(...delays) - Math.min(...delays)).toBeLessThanOrEqual(240);
    expect(delays[1]! - delays[0]!).toBeLessThan(55);
  });
});

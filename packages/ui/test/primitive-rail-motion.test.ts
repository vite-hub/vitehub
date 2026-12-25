// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { h } from "vue";
import { forceReducedMotion, installMotion } from "../src/motion.ts";
import { PrimitiveRail, PrimitiveRailItem } from "../src/primitive-rail.ts";
import { fakeTimers, mountTest, stubAnimationFrames, stubMatchMedia, useBodyCleanup } from "./support/dom.ts";

let raf: ReturnType<typeof stubAnimationFrames>;

beforeEach(() => {
  raf = stubAnimationFrames();
  stubMatchMedia((query) => query.includes("hover"));
  useBodyCleanup();
});

afterEach(() => {
  forceReducedMotion(undefined);
  vi.restoreAllMocks();
});

async function hoverRail() {
  fakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const wrapper = mountTest(() => h(PrimitiveRail, { label: "Sections" }, () => h(PrimitiveRailItem, { label: "Files" })), { attachTo: document.body });
  const surface = wrapper.get(".vh-primitive-rail__surface").element as HTMLElement;
  surface.style.boxSizing = "border-box";
  vi.spyOn(surface, "getBoundingClientRect").mockImplementation(() =>
    new DOMRect(0, 0, Number.parseFloat(surface.style.width) || (surface.hasAttribute("data-open") ? 216 : 56), 0));
  const stop = installMotion();
  onTestFinished(() => stop());
  await wrapper.get("nav").trigger("pointerenter", { pointerType: "mouse" });
  await vi.advanceTimersByTimeAsync(250);
  return { surface, wrapper };
}

it("springs the surface from the collapsed width when the rail expands", async () => {
  const { surface } = await hoverRail();
  expect(surface.hasAttribute("data-open")).toBe(true);
  expect(surface.style.width).toBe("56px");
  raf.tick();
  expect(Number.parseFloat(surface.style.width)).toBeGreaterThan(56);
});

it("opens at once under reduced motion", async () => {
  forceReducedMotion(true);
  const { surface } = await hoverRail();
  expect(surface.hasAttribute("data-open")).toBe(true);
  expect(surface.style.width).toBe("");
});

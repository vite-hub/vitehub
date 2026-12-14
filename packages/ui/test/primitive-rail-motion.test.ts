// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h } from "vue";
import { forceReducedMotion, installMotion } from "../src/motion.ts";
import { PrimitiveRail, PrimitiveRailItem } from "../src/primitive-rail.ts";

let frames: FrameRequestCallback[];
let stop: () => void;

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("hover"), addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  stop();
  forceReducedMotion(undefined);
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function hoverRail() {
  const wrapper = mount(() => h(PrimitiveRail, { label: "Sections" }, () => h(PrimitiveRailItem, { label: "Files" })), { attachTo: document.body });
  const surface = wrapper.get(".vh-primitive-rail__surface").element as HTMLElement;
  surface.style.boxSizing = "border-box";
  vi.spyOn(surface, "getBoundingClientRect").mockImplementation(() =>
    new DOMRect(0, 0, Number.parseFloat(surface.style.width) || (surface.hasAttribute("data-open") ? 216 : 56), 0));
  stop = installMotion();
  await wrapper.get("nav").trigger("pointerenter", { pointerType: "mouse" });
  await wait(250);
  return { surface, wrapper };
}

it("springs the surface from the collapsed width when the rail expands", async () => {
  const { surface } = await hoverRail();
  expect(surface.hasAttribute("data-open")).toBe(true);
  expect(surface.style.width).toBe("56px");
  frames.splice(0).forEach(callback => callback(16));
  expect(Number.parseFloat(surface.style.width)).toBeGreaterThan(56);
});

it("opens at once under reduced motion", async () => {
  forceReducedMotion(true);
  const { surface } = await hoverRail();
  expect(surface.hasAttribute("data-open")).toBe(true);
  expect(surface.style.width).toBe("");
});

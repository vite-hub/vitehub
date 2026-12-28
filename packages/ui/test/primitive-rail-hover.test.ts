// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h } from "vue";
import { PrimitiveRail, PrimitiveRailItem } from "../src/primitive-rail.ts";

function mountRail(props: { collapsed?: boolean } = {}) {
  return mount(PrimitiveRail, {
    attachTo: document.body,
    props: { label: "Sections", ...props },
    slots: { default: () => [h(PrimitiveRailItem, { label: "Files" }), h(PrimitiveRailItem, { label: "Tables" })] },
  });
}

async function hover(rail: ReturnType<typeof mountRail>) {
  await rail.trigger("pointerenter", { pointerType: "mouse" });
  await vi.advanceTimersByTimeAsync(200);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("stays on its icons under the pointer when collapsed", async () => {
  const rail = mountRail({ collapsed: true });
  await hover(rail);
  expect(rail.attributes("data-expanded")).toBeUndefined();
  rail.unmount();
});

it("expands on hover by default and collapses after a click on an item", async () => {
  const rail = mountRail();
  await hover(rail);
  expect(rail.attributes("data-expanded")).toBe("");
  await rail.get("button").trigger("click");
  expect(rail.attributes("data-expanded")).toBeUndefined();
  rail.unmount();
});

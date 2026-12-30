// @vitest-environment happy-dom
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { defineMotionEffect, installMotion } from "../src/motion.ts";
import { stubAnimationFrames, useBodyCleanup } from "./support/dom.ts";

let raf: ReturnType<typeof stubAnimationFrames>;

beforeEach(() => {
  raf = stubAnimationFrames();
  useBodyCleanup();
});

const mutations = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function startMotion(root?: HTMLElement): void {
  const stop = installMotion(root);
  onTestFinished(() => stop());
  defineMotionEffect({ name: "slider", selector: "[role=slider]" });
}

function mountPanel(): HTMLElement {
  const panel = document.createElement("nav");
  panel.setAttribute("data-motion-panel", "");
  panel.style.boxSizing = "border-box";
  vi.spyOn(panel, "getBoundingClientRect").mockImplementation(() =>
    new DOMRect(0, 0, Number.parseFloat(panel.style.width) || (panel.hasAttribute("data-open") ? 232 : 52), 0));
  document.body.append(panel);
  return panel;
}

it("does not rewrite panel state to measure its width", async () => {
  const panel = mountPanel();
  startMotion();
  const set = vi.spyOn(panel, "setAttribute");
  const remove = vi.spyOn(panel, "removeAttribute");
  panel.setAttribute("data-open", "");
  await mutations();
  expect(panel.style.width).toBe("52px");
  expect(set.mock.calls.filter(([name]) => name === "data-open")).toEqual([["data-open", ""]]);
  expect(remove).not.toHaveBeenCalledWith("data-open");
});

it("cancels a panel spring when the new width is already reached", async () => {
  const panel = mountPanel();
  startMotion();
  panel.setAttribute("data-open", "true");
  await mutations();
  expect(panel.style.width).toBe("52px");
  panel.removeAttribute("data-open");
  await mutations();
  raf.tick(2);
  expect(panel.style.width).toBe("");
});

it("tracks a panel that is itself the installed element", async () => {
  const panel = mountPanel();
  startMotion(panel);
  panel.setAttribute("data-open", "");
  await mutations();
  expect(panel.style.width).toBe("52px");
});

it("keeps a panel tracked when an overlapping install stops", async () => {
  const panel = mountPanel();
  startMotion();
  const stopPanel = installMotion(panel);
  stopPanel();
  panel.setAttribute("data-open", "");
  await mutations();
  expect(panel.style.width).toBe("52px");
});

it("dispatches added nodes once across overlapping roots", async () => {
  const parent = document.body.appendChild(document.createElement("section"));
  const child = document.createElement("p");
  const enter = vi.fn();
  const content = vi.fn();
  startMotion();
  const stopParent = installMotion(parent);
  const stopEnter = defineMotionEffect({ name: "test-enter", selector: "section > p", enter });
  const stopContent = defineMotionEffect({ name: "test-content", selector: "section", content });
  onTestFinished(() => {
    stopEnter();
    stopContent();
    stopParent();
  });
  parent.appendChild(child);
  await mutations();
  expect(enter.mock.calls).toEqual([[child]]);
  expect(content.mock.calls).toEqual([[parent, { added: [child], removed: [], oldText: undefined }]]);
});

it("stops turning a chevron when code closes its disclosure", async () => {
  document.body.innerHTML = `
    <style>[aria-expanded=true] svg { rotate: 90deg; }</style>
    <button aria-expanded="false"><svg data-motion-chevron></svg></button>
  `;
  const button = document.querySelector("button")!;
  const icon = document.querySelector("svg")!;
  startMotion();
  const stopButton = installMotion(button);
  onTestFinished(() => stopButton());
  button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }));
  button.setAttribute("aria-expanded", "true");
  await mutations();
  expect(icon.style.rotate).not.toBe("");
  button.setAttribute("aria-expanded", "false");
  await mutations();
  raf.tick();
  expect(icon.style.rotate).toBe("");
});

it("tracks a dynamically added panel and stops tracking when data-motion-panel is removed", async () => {
  startMotion();
  const panel = document.createElement("nav");
  panel.style.boxSizing = "border-box";
  vi.spyOn(panel, "getBoundingClientRect").mockImplementation(() =>
    new DOMRect(0, 0, Number.parseFloat(panel.style.width) || (panel.hasAttribute("data-open") ? 232 : 52), 0));
  panel.setAttribute("data-motion-panel", "");
  document.body.append(panel);
  await mutations();
  panel.setAttribute("data-open", "");
  await mutations();
  expect(panel.style.width).toBe("52px");

  panel.removeAttribute("data-motion-panel");
  await mutations();
  expect(panel.style.width).toBe("");
});

it("animates Reka hidden-tooltip wrappers on enter and state transitions without :has()", async () => {
  startMotion();
  const wrapper = document.createElement("div");
  wrapper.setAttribute("data-state", "delayed-open");
  const hiddenRole = document.createElement("span");
  hiddenRole.setAttribute("role", "tooltip");
  hiddenRole.style.clipPath = "inset(50%)";
  hiddenRole.textContent = "Hint";
  wrapper.append("Hint", hiddenRole);
  document.body.append(wrapper);
  await mutations();
  expect(wrapper.style.opacity).toBe("0");

  wrapper.setAttribute("data-state", "closed");
  await mutations();
  expect(wrapper.style.opacity).toBe("");
});

it("skips getComputedStyle on chat markdown list items inside role=region while still animating fixed toasts", async () => {
  startMotion();
  const region = document.createElement("div");
  region.setAttribute("role", "region");
  const markdown = document.createElement("div");
  markdown.setAttribute("data-slot", "markdown");
  const ul = document.createElement("ul");
  markdown.append(ul);
  region.append(markdown);
  document.body.append(region);
  await mutations();

  const gcs = vi.spyOn(globalThis, "getComputedStyle");
  for (let index = 0; index < 20; index++) {
    const li = document.createElement("li");
    li.textContent = `Row ${index}`;
    ul.append(li);
  }
  await mutations();
  expect(gcs).not.toHaveBeenCalled();

  const toaster = document.createElement("div");
  toaster.setAttribute("role", "region");
  toaster.style.position = "fixed";
  const ol = document.createElement("ol");
  toaster.append(ol);
  document.body.append(toaster);
  await mutations();

  const toastItem = document.createElement("li");
  toastItem.textContent = "Saved";
  vi.spyOn(toastItem, "getBoundingClientRect").mockReturnValue(new DOMRect(600, 620, 200, 48));
  ol.append(toastItem);
  await mutations();
  expect(toastItem.style.translate).not.toBe("");
});

it.each([2, 3])("enters only the %i new children once when a batch includes a move", async (count) => {
  const parent = document.createElement("div");
  const existing = document.createElement("span");
  parent.append(existing);
  document.body.append(parent);
  startMotion();
  const enter = vi.fn();
  onTestFinished(defineMotionEffect({ name: "batch", selector: "span", enter }));
  const first = document.createElement("span");
  parent.append(first, document.createElement("span"));
  if (count === 3) parent.append(document.createElement("span"));
  parent.append(first);
  await mutations();
  expect(enter.mock.calls.map(call => call[0])).not.toContain(existing);
  expect(enter).toHaveBeenCalledTimes(count);
});

it("respects a replacement tooltip selector for state changes", async () => {
  const wrapper = document.createElement("div");
  wrapper.innerHTML = '<span role="tooltip"></span>';
  document.body.append(wrapper);
  startMotion();
  const state = vi.fn();
  onTestFinished(defineMotionEffect({ name: "tooltip", selector: ".custom-tip", state }));
  wrapper.setAttribute("data-state", "open");
  await mutations();
  expect(state).not.toHaveBeenCalled();
});

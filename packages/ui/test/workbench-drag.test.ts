// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { FileDiff, FileText, Globe, MessagesSquare } from "@lucide/vue";
import { h, nextTick } from "vue";
import { Workbench } from "../src/components/workbench.ts";
import type { WorkbenchProps } from "../src/components/workbench.ts";

const surfaces = [
  { id: "preview", label: "Preview", icon: Globe, mainOnly: true },
  { id: "doc", label: "Doc", icon: FileText },
  { id: "diff", label: "Diff", icon: FileDiff },
  { id: "comments", label: "Comments", icon: MessagesSquare },
];

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const rect = (left: number, top: number, width: number, height: number) => new DOMRect(left, top, width, height);

function box(el: Element): DOMRect {
  const root = el.closest('[data-slot="workbench"]');
  const slot = el.getAttribute("data-slot");
  const main = root?.hasAttribute("data-panel-open") ? 900 : 1200;
  if (!root) return rect(0, 0, 0, 0);
  if (el === root) return rect(0, 0, 1200, 800);
  if (slot === "workbench-panel") return rect(900, 0, 300, 800);
  if (slot === "workbench-panel-header") return rect(900, 0, 300, 44);
  if (slot === "workbench-columns") return rect(0, 0, main, 800);
  if (slot === "workbench-column-header") {
    const width = main / root.querySelectorAll('[data-slot="workbench-column-header"]').length;
    return rect(Number(el.getAttribute("data-column")) * width, 0, width, 44);
  }
  if (slot === "workbench-window-bar") return rect(700, 300, 420, 36);
  if (el.hasAttribute("data-tab")) {
    const strip = el.closest('[data-slot="workbench-column-header"], [data-slot="workbench-panel-header"]')!;
    return rect(box(strip).left + 8 + [...strip.querySelectorAll("[data-tab]")].indexOf(el) * 80, 8, 80, 28);
  }
  return rect(0, 0, 0, 0);
}

function mountColumns(props: Partial<WorkbenchProps> = {}) {
  if (!vi.isMockFunction(globalThis.ResizeObserver)) vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return box(this); });
  return mount(Workbench, {
    attachTo: document.body,
    props: { surfaces, home: "preview", ...props },
    slots: { surface: ({ surface }: { surface: { id: string; label: string } }) => h("div", { "data-body": surface.id }, `${surface.label} body`) },
  });
}

type Wrapper = ReturnType<typeof mountColumns>;

const settle = async () => {
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  await nextTick();
  await nextTick();
};

const strips = (wrapper: Wrapper) =>
  wrapper.findAll('[data-slot="workbench-column-header"]').map(strip => strip.findAll('[role="tab"]').map(tab => tab.text()));
const panelTabs = (wrapper: Wrapper) => wrapper.findAll('[data-slot="workbench-panel"] [role="tab"]').map(tab => tab.text());
const zone = (wrapper: Wrapper) => wrapper.find('[data-slot="workbench-drop-zone"]');
const ghost = (wrapper: Wrapper) => wrapper.find('[data-slot="workbench-drag-ghost"]');
const point = (target: EventTarget, type: string, x: number, y: number) =>
  target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }));

async function press(from: Element, x: number, y: number) {
  const start = box(from);
  point(from, "pointerdown", start.left + 20, start.top + 10);
  point(window, "pointermove", start.left + 24, start.top + 12);
  point(window, "pointermove", x, y);
  await settle();
}

async function release(x: number, y: number) {
  point(window, "pointerup", x, y);
  await settle();
}

async function drag(wrapper: Wrapper, id: string, x: number, y: number) {
  await press(wrapper.get(`[data-tab="${id}"]`).element, x, y);
  await release(x, y);
}

async function twoColumns(props: Partial<WorkbenchProps> = {}) {
  const wrapper = mountColumns(props);
  wrapper.vm.putSurface("diff", { kind: "split" });
  wrapper.vm.putSurface("comments", { kind: "column", column: 1 });
  wrapper.vm.openSurface("doc");
  await settle();
  return wrapper;
}

it("strip: a tab dropped on another strip joins it where the pointer is", async () => {
  const wrapper = await twoColumns();
  expect(strips(wrapper)).toEqual([["Preview"], ["Diff", "Comments"]]);
  expect(panelTabs(wrapper)).toEqual(["Doc"]);
  const doc = document.querySelector('[data-body="doc"]');

  await press(wrapper.get('[data-tab="doc"]').element, 540, 20);
  expect(wrapper.attributes("data-moving")).toBe("");
  expect(ghost(wrapper).text()).toBe("Doc");
  expect(zone(wrapper).attributes("data-place")).toBe("column");
  expect(zone(wrapper).attributes("style")).toContain("--vh-workbench-zone-x: 450px");
  await release(540, 20);

  expect(strips(wrapper)).toEqual([["Preview"], ["Diff", "Doc", "Comments"]]);
  expect(panelTabs(wrapper)).toEqual([]);
  expect(document.querySelector('[data-body="doc"]')).toBe(doc);
  expect(zone(wrapper).exists()).toBe(false);
  expect(ghost(wrapper).exists()).toBe(false);
  expect(wrapper.attributes("data-moving")).toBeUndefined();
  expect(document.activeElement?.textContent).toBe("Doc");
  expect(wrapper.get('[aria-live="polite"]').text()).toBe("Doc moved to column 2");

  await drag(wrapper, "comments", 452, 20);
  expect(strips(wrapper)).toEqual([["Preview"], ["Comments", "Diff", "Doc"]]);
});

it("edge: a tab dropped on a side of the main area opens a column there", async () => {
  const wrapper = await twoColumns();
  await press(wrapper.get('[data-tab="comments"]').element, 20, 400);
  expect(zone(wrapper).attributes("data-place")).toBe("split");
  expect(zone(wrapper).attributes("style")).toContain("--vh-workbench-zone-width: 225px");
  await release(20, 400);
  expect(strips(wrapper)).toEqual([["Comments"], ["Preview"], ["Diff"]]);

  await drag(wrapper, "doc", 890, 400);
  expect(strips(wrapper)).toEqual([["Comments"], ["Preview"], ["Diff"], ["Doc"]]);
  expect(wrapper.vm.locateSurface("doc")).toEqual({ kind: "column", column: 3 });

  await press(wrapper.get('[data-tab="doc"]').element, 890, 400);
  expect(zone(wrapper).exists()).toBe(false);
  await release(890, 400);
});

it("panel: a tab dropped on the right edge opens the panel, and the last tab out closes its column", async () => {
  const wrapper = mountColumns();
  wrapper.vm.putSurface("diff", { kind: "split" });
  wrapper.vm.putSurface("comments", { kind: "column", column: 0 });
  await settle();
  expect(wrapper.attributes("data-panel-open")).toBeUndefined();

  await press(wrapper.get('[data-tab="diff"]').element, 1195, 400);
  expect(zone(wrapper).attributes("data-place")).toBe("panel");
  expect(zone(wrapper).attributes("style")).toContain("--vh-workbench-zone-width: 28px");
  await release(1195, 400);
  expect(wrapper.attributes("data-panel-open")).toBe("");
  expect(panelTabs(wrapper)).toEqual(["Diff"]);
  expect(strips(wrapper)).toEqual([["Preview", "Comments"]]);

  await press(wrapper.get('[data-tab="comments"]').element, 1000, 400);
  expect(zone(wrapper).attributes("style")).toContain("--vh-workbench-zone-width: 300px");
  await release(1000, 400);
  expect(panelTabs(wrapper)).toEqual(["Diff", "Comments"]);
  expect(strips(wrapper)).toEqual([]);
  expect(wrapper.vm.locateSurface("preview")).toEqual({ kind: "column", column: 0 });

  await drag(wrapper, "comments", 910, 20);
  expect(panelTabs(wrapper)).toEqual(["Comments", "Diff"]);
});

it("window: a tab dropped in the middle floats where floatable allows", async () => {
  const fixed = await twoColumns();
  await press(fixed.get('[data-tab="diff"]').element, 225, 400);
  expect(ghost(fixed).exists()).toBe(true);
  expect(zone(fixed).exists()).toBe(false);
  await release(225, 400);
  expect(fixed.vm.locateSurface("diff")).toEqual({ kind: "column", column: 1 });
  fixed.unmount();

  const wrapper = await twoColumns({ floatable: true });
  await drag(wrapper, "diff", 225, 400);
  expect(wrapper.vm.locateSurface("diff")).toEqual({ kind: "window" });
  expect(wrapper.get('[data-slot="workbench-window"]').attributes("style")).toContain("--vh-workbench-window-x: 15px");
  expect(strips(wrapper)).toEqual([["Preview"], ["Comments"]]);

  const bar = wrapper.get('[data-slot="workbench-window-bar"]').element;
  await press(bar, 700, 20);
  expect(zone(wrapper).attributes("data-place")).toBe("column");
  expect(ghost(wrapper).exists()).toBe(false);
  await release(700, 20);
  expect(strips(wrapper)).toEqual([["Preview"], ["Comments", "Diff"]]);
  expect(wrapper.find('[data-slot="workbench-window"]').exists()).toBe(false);
});

it("mainOnly: shows no panel or window zone and refuses those drops", async () => {
  const wrapper = await twoColumns({ floatable: true });
  for (const [x, y] of [[1000, 400], [1000, 20], [675, 400]] as const) {
    await press(wrapper.get('[data-tab="preview"]').element, x, y);
    expect(ghost(wrapper).exists()).toBe(true);
    expect(zone(wrapper).exists()).toBe(false);
    await release(x, y);
    expect(wrapper.vm.locateSurface("preview")).toEqual({ kind: "column", column: 0 });
  }
  expect(wrapper.find('[data-slot="workbench-window"]').exists()).toBe(false);

  await drag(wrapper, "preview", 880, 20);
  expect(strips(wrapper)).toEqual([["Diff", "Comments", "Preview"]]);
});

it("Escape cancels a drag", async () => {
  const wrapper = await twoColumns();
  await press(wrapper.get('[data-tab="diff"]').element, 1000, 400);
  expect(zone(wrapper).exists()).toBe(true);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  expect(zone(wrapper).exists()).toBe(false);
  expect(ghost(wrapper).exists()).toBe(false);
  await release(1000, 400);
  expect(strips(wrapper)).toEqual([["Preview"], ["Diff", "Comments"]]);
  expect(panelTabs(wrapper)).toEqual(["Doc"]);
});

it("a press that barely moves is a click that selects the tab", async () => {
  const wrapper = await twoColumns();
  const tab = wrapper.get('[data-tab="comments"]');
  point(tab.element, "pointerdown", 550, 20);
  point(window, "pointermove", 555, 24);
  await settle();
  expect(ghost(wrapper).exists()).toBe(false);
  expect(wrapper.attributes("data-moving")).toBeUndefined();
  point(window, "pointerup", 555, 24);
  await tab.trigger("click");
  await settle();
  expect(strips(wrapper)).toEqual([["Preview"], ["Diff", "Comments"]]);
  expect(wrapper.get('[data-column="1"] [role="tab"][aria-selected="true"]').text()).toBe("Comments");
});

it("narrow: tabs don't drag while the columns show as one", async () => {
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", vi.fn(class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  const wrapper = await twoColumns();
  expect(wrapper.get('[data-tab="diff"]').attributes("data-draggable")).toBe("");
  Object.defineProperty(wrapper.element, "clientWidth", { get: () => 390 });
  resized();
  await settle();
  expect(wrapper.get('[data-tab="diff"]').attributes("data-draggable")).toBeUndefined();
  await press(wrapper.get('[data-tab="diff"]').element, 1000, 400);
  expect(ghost(wrapper).exists()).toBe(false);
  await release(1000, 400);
  expect(strips(wrapper)).toEqual([["Preview", "Diff", "Comments"]]);
});

it("cancels a pending rAF drag cleanly on Escape and pointercancel", async () => {
  const wrapper = await twoColumns();
  const queue: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => queue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { queue[id - 1] = () => {}; });
  const tab = wrapper.get('[data-tab="diff"]').element;
  const start = box(tab);

  point(tab, "pointerdown", start.left + 20, start.top + 10);
  point(window, "pointermove", 1000, 400);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  for (const cb of queue.splice(0)) cb(0);
  await nextTick();
  expect(zone(wrapper).exists()).toBe(false);
  expect(ghost(wrapper).exists()).toBe(false);
  expect(strips(wrapper)).toEqual([["Preview"], ["Diff", "Comments"]]);

  point(tab, "pointerdown", start.left + 20, start.top + 10);
  point(window, "pointermove", 1000, 400);
  point(window, "pointercancel", 1000, 400);
  for (const cb of queue.splice(0)) cb(0);
  await nextTick();
  expect(zone(wrapper).exists()).toBe(false);
  expect(strips(wrapper)).toEqual([["Preview"], ["Diff", "Comments"]]);
});

it.each(["resize", "scroll"])("invalidates the cached drop-zone snapshot on %s mid-drag", async (event) => {
  let panelLeft = 900;
  let rootWidth = 1200;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const root = this.closest('[data-slot="workbench"]');
    const slot = this.getAttribute("data-slot");
    if (!root) return rect(0, 0, 0, 0);
    if (this === root) return rect(0, 0, rootWidth, 800);
    if (slot === "workbench-panel") return rect(panelLeft, 0, rootWidth - panelLeft, 800);
    if (slot === "workbench-panel-header") return rect(panelLeft, 0, rootWidth - panelLeft, 44);
    if (slot === "workbench-columns") return rect(0, 0, panelLeft, 800);
    if (slot === "workbench-column-header") {
      const width = panelLeft / root.querySelectorAll('[data-slot="workbench-column-header"]').length;
      return rect(Number(this.getAttribute("data-column")) * width, 0, width, 44);
    }
    if (this.hasAttribute("data-tab")) {
      const strip = this.closest('[data-slot="workbench-column-header"], [data-slot="workbench-panel-header"]')!;
      return rect(strip.getBoundingClientRect().left + 8 + [...strip.querySelectorAll("[data-tab]")].indexOf(this) * 80, 8, 80, 28);
    }
    return rect(0, 0, 0, 0);
  });
  const wrapper = mount(Workbench, {
    attachTo: document.body,
    props: { surfaces, home: "preview" },
    slots: { surface: ({ surface }: { surface: { id: string; label: string } }) => h("div", { "data-body": surface.id }, `${surface.label} body`) },
  });
  wrapper.vm.putSurface("diff", { kind: "split" });
  wrapper.vm.openSurface("doc");
  await settle();

  await press(wrapper.get('[data-tab="diff"]').element, 750, 400);
  expect(zone(wrapper).exists()).toBe(false);

  if (event === "resize") rootWidth = 1000;
  panelLeft = 700;
  const target = event === "resize" ? window : wrapper.element;
  target.dispatchEvent(new Event(event));
  point(window, "pointermove", 750, 400);
  await settle();
  expect(zone(wrapper).attributes("data-place")).toBe("panel");
  await release(750, 400);
  expect(panelTabs(wrapper)).toEqual(["Doc", "Diff"]);
});

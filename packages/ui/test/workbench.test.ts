// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { Globe, History, ListTree } from "@lucide/vue";
import { h, nextTick, shallowReactive } from "vue";
import { Workbench } from "../src/components/workbench.ts";
import { writeWorkbenchLayout } from "../registry/workbench/layout.ts";

const surfaces = [
  { id: "browser", label: "Browser", icon: Globe, shortcut: "b" },
  { id: "outline", label: "Outline", icon: ListTree, shortcut: "o" },
  { id: "history", label: "History", icon: History, shortcut: "h" },
];

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

function mountWorkbench(props: Partial<InstanceType<typeof Workbench>["$props"]> = {}) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  return mount(Workbench, {
    attachTo: document.body,
    props: { surfaces, ...props },
    slots: {
      default: () => h("main", "Editor"),
      "surface-browser": () => h("div", "Preview frame"),
      "surface-outline": () => h("div", "Outline tree"),
      "surface-history": () => h("div", "History list"),
    },
  });
}

it("keeps the active tab while picking a new one and preserves the preview when switching", async () => {
  const wrapper = mountWorkbench({ defaultPanelOpen: true, defaultSurface: "browser" });
  expect(wrapper.find("[data-slot='workbench-panel']").exists()).toBe(true);
  expect(wrapper.get("[role='tab'][aria-selected='true']").text()).toBe("Browser");
  expect(wrapper.text()).toContain("Preview frame");

  const preview = wrapper.get('[role="tabpanel"]').element;
  await wrapper.get('[aria-label="Open tab"]').trigger("click");
  expect(wrapper.get('[role="tabpanel"]').element).toBe(preview);
  await vi.waitFor(() => expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2));
  document.querySelectorAll<HTMLElement>('[role="menuitem"]')[1]!.click();
  await nextTick();
  expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe("History");
  expect(preview.hasAttribute("hidden")).toBe(true);
  await wrapper.get('[role="tab"]').trigger("click");
  expect(wrapper.get('[role="tabpanel"]').element).toBe(preview);
  expect(preview.hasAttribute("hidden")).toBe(false);
  wrapper.unmount();
});

it("respects controlled panelOpen and surface props", async () => {
  const wrapper = mountWorkbench({ panelOpen: false, floatingToggle: true });
  await wrapper.get("[data-slot='workbench-panel-toggle']").trigger("click");
  expect(wrapper.emitted("update:panelOpen")).toEqual([[true]]);
  expect(wrapper.find("[data-slot='workbench-panel']").exists()).toBe(false);

  await wrapper.setProps({ panelOpen: true, surface: "history" });
  expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe("History");
  expect(wrapper.find('[aria-label="Maximize panel"]').exists()).toBe(false);
  wrapper.unmount();
});

it("keeps pinned tabs visible and out of the add menu", async () => {
  const wrapper = mountWorkbench({ defaultPanelOpen: true, surfaces: surfaces.map(item => ({ ...item, pinned: item.id !== "history" })) });
  expect(wrapper.findAll('[role="tab"]').map(tab => tab.text())).toEqual(["Browser", "Outline"]);
  expect(wrapper.find('[data-slot="workbench-tab-close"]').exists()).toBe(false);
  await wrapper.get('[aria-label="Open tab"]').trigger("click");
  await vi.waitFor(() => expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(1));
  expect(document.querySelector('[role="menuitem"]')?.textContent).toContain("History");
  wrapper.unmount();
});

it("keeps a draft mounted and inert while the panel is collapsed", async () => {
  const wrapper = mountWorkbench({ panelOpen: true, keepMounted: true, surface: "browser" });
  const panel = wrapper.get('[data-slot="workbench-panel"]');
  const draft = wrapper.get('[role="tabpanel"]').element;
  await wrapper.setProps({ panelOpen: false });
  expect(panel.element.hasAttribute("inert")).toBe(true);
  await wrapper.setProps({ panelOpen: true });
  expect(panel.element.hasAttribute("inert")).toBe(false);
  expect(wrapper.get('[role="tabpanel"]').element).toBe(draft);
  wrapper.unmount();
});

it("moves a tab into a window and back without remounting its content", async () => {
  const wrapper = mountWorkbench({ defaultPanelOpen: true, defaultSurface: "browser", floatable: true, keepMounted: true, storageKey: "floats" });
  await wrapper.get('[aria-label="Open tab"]').trigger("click");
  await vi.waitFor(() => expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2));
  document.querySelectorAll<HTMLElement>('[role="menuitem"]')[0]!.click();
  await nextTick();
  const outline = [...wrapper.element.querySelectorAll("div")].findLast(el => el.textContent === "Outline tree")!;

  await wrapper.get('[aria-label="Open Outline in a window"]').trigger("click");
  const floated = wrapper.get('[data-slot="workbench-window"]');
  expect(floated.attributes("aria-label")).toBe("Outline");
  expect(floated.element.contains(outline)).toBe(true);
  expect(wrapper.findAll('[role="tab"]').map(tab => tab.text())).toEqual(["Browser"]);
  expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe("Browser");
  expect(JSON.parse(localStorage.getItem("floats")!).windows.outline).toMatchObject({ y: 16 });

  await wrapper.get('[aria-label="Open Browser in a window"]').trigger("click");
  expect(wrapper.findAll('[data-slot="workbench-window"]')).toHaveLength(2);
  expect(wrapper.attributes("data-panel-open")).toBeUndefined();

  await wrapper.get('[aria-label="Dock Outline"]').trigger("click");
  expect(wrapper.findAll('[data-slot="workbench-window"]')).toHaveLength(1);
  expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe("Outline");
  expect(wrapper.get('[data-slot="workbench-panel"]').element.contains(outline)).toBe(true);
  expect(wrapper.attributes("data-panel-open")).toBe("");
});

it("measures its width once per frame, however often the size changes", async () => {
  let resized = () => {};
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  const narrow = mount(Workbench, { attachTo: document.body, props: { surfaces, defaultPanelOpen: true, defaultSurface: "browser", floatable: true }, slots: { "surface-browser": () => h("div", "Preview frame") } });
  const width = vi.fn(() => 1000);
  Object.defineProperty(narrow.element, "clientWidth", { get: width });

  resized();
  await nextTick();
  expect(width).toHaveBeenCalledTimes(1);
  expect(frames).toHaveLength(0);
  width.mockClear();
  width.mockImplementation(() => 500);

  resized();
  resized();
  resized();
  await nextTick();
  expect(width).not.toHaveBeenCalled();
  expect(narrow.find('[data-action="float"]').exists()).toBe(true);
  expect(frames).toHaveLength(1);

  frames[0]!(0);
  await nextTick();
  expect(width).toHaveBeenCalledTimes(1);
  expect(narrow.find('[data-action="float"]').exists()).toBe(false);
  narrow.unmount();
});

it("opens a replacement surface in the same reactive array", async () => {
  const items = shallowReactive([...surfaces]);
  const wrapper = mountWorkbench({ surfaces: items, defaultPanelOpen: true });
  items[1] = { ...items[1]!, id: "new", label: "New" };
  await nextTick();
  wrapper.vm.openSurface("new");
  await nextTick();
  expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe("New");
  wrapper.unmount();
});

it("preserves external width changes on partial layout writes", () => {
  writeWorkbenchLayout("shared", { width: 400 });
  localStorage.setItem("shared", JSON.stringify({ width: 600 }));
  writeWorkbenchLayout("shared", { panelOpen: true });
  expect(JSON.parse(localStorage.getItem("shared")!)).toEqual({ width: 600, panelOpen: true });
});

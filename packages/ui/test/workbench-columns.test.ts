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
});

function mountColumns(props: Partial<WorkbenchProps> = {}) {
  if (!vi.isMockFunction(globalThis.ResizeObserver)) vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  return mount(Workbench, {
    attachTo: document.body,
    props: { surfaces, home: "preview", ...props },
    slots: { surface: ({ surface }: { surface: { id: string; label: string } }) => h("div", { "data-body": surface.id }, `${surface.label} body`) },
  });
}

const settle = async () => {
  await nextTick();
  await nextTick();
};

const strips = (wrapper: ReturnType<typeof mountColumns>) =>
  wrapper.findAll('[data-slot="workbench-column-header"]').map(strip => strip.findAll('[role="tab"]').map(tab => tab.text()));
const panelTabs = (wrapper: ReturnType<typeof mountColumns>) =>
  wrapper.findAll('[data-slot="workbench-panel"] [role="tab"]').map(tab => tab.text());
const body = (id: string) => document.querySelector<HTMLElement>(`[data-body="${id}"]`)!;
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const menuLabels = () => menuItems().map(item => item.textContent?.trim());

it("open: shows home in main and opens other surfaces in the panel", async () => {
  const wrapper = mountColumns();
  await settle();
  expect(wrapper.vm.locateSurface("preview")).toEqual({ kind: "column", column: 0 });
  expect(wrapper.vm.locateSurface("diff")).toBeNull();
  expect(wrapper.get('[data-slot="workbench-columns"]').element.contains(body("preview"))).toBe(true);
  expect(strips(wrapper)).toEqual([]);

  wrapper.vm.openSurface("diff");
  await settle();
  expect(wrapper.vm.locateSurface("diff")).toEqual({ kind: "panel" });
  expect(wrapper.attributes("data-panel-open")).toBe("");
  expect(panelTabs(wrapper)).toEqual(["Diff"]);
  expect(wrapper.get('[data-slot="workbench-panel"] [role="tabpanel"]').element.contains(body("diff"))).toBe(true);
});

it("put: moves a surface between columns and the panel without mounting it again", async () => {
  const wrapper = mountColumns();
  wrapper.vm.openSurface("diff");
  await settle();
  const diff = body("diff");

  expect(wrapper.vm.putSurface("diff", { kind: "split" })).toBe(true);
  await settle();
  expect(wrapper.vm.locateSurface("diff")).toEqual({ kind: "column", column: 1 });
  expect(strips(wrapper)).toEqual([["Preview"], ["Diff"]]);
  expect(panelTabs(wrapper)).toEqual([]);
  expect(wrapper.get('[data-slot="workbench-columns"]').element.contains(diff)).toBe(true);
  expect(wrapper.get('[data-slot="workbench-columns"] [role="tabpanel"]:not([hidden]) [data-body="diff"]').element).toBe(diff);

  expect(wrapper.vm.putSurface("comments", { kind: "column", column: 1 })).toBe(true);
  expect(wrapper.vm.putSurface("doc", { kind: "split", column: 0, before: true })).toBe(true);
  await settle();
  expect(strips(wrapper)).toEqual([["Doc"], ["Preview"], ["Diff", "Comments"]]);
  expect(wrapper.vm.locateSurface("comments")).toEqual({ kind: "column", column: 2 });
  expect(diff.closest('[role="tabpanel"]')!.hasAttribute("hidden")).toBe(true);

  expect(wrapper.vm.putSurface("diff", { kind: "panel" })).toBe(true);
  await settle();
  expect(wrapper.vm.locateSurface("diff")).toEqual({ kind: "panel" });
  expect(strips(wrapper)).toEqual([["Doc"], ["Preview"], ["Comments"]]);
  expect(wrapper.get('[data-slot="workbench-panel"]').element.contains(diff)).toBe(true);
  expect(body("diff")).toBe(diff);
});

it("open: selects a surface where it is, and reopens a closed one where it was last", async () => {
  const wrapper = mountColumns();
  wrapper.vm.putSurface("diff", { kind: "split" });
  wrapper.vm.putSurface("comments", { kind: "column", column: 1 });
  await settle();
  expect(wrapper.get('[data-column="1"] [role="tab"][aria-selected="true"]').text()).toBe("Comments");

  wrapper.vm.openSurface("diff");
  await settle();
  expect(wrapper.get('[data-column="1"] [role="tab"][aria-selected="true"]').text()).toBe("Diff");
  expect(wrapper.attributes("data-panel-open")).toBeUndefined();

  wrapper.vm.closeSurface("diff");
  expect(wrapper.vm.locateSurface("diff")).toBeNull();
  wrapper.vm.openSurface("diff");
  expect(wrapper.vm.locateSurface("diff")).toEqual({ kind: "column", column: 1 });

  wrapper.vm.closeSurface("diff");
  wrapper.vm.closeSurface("comments");
  wrapper.vm.openSurface("comments");
  expect(wrapper.vm.locateSurface("comments")).toEqual({ kind: "column", column: 1 });
});

it("home: stays while it is the last thing in main and returns when the last other column closes", async () => {
  const wrapper = mountColumns({ home: "doc" });
  await settle();
  wrapper.vm.closeSurface("doc");
  expect(wrapper.vm.putSurface("doc", { kind: "panel" })).toBe(false);
  expect(wrapper.vm.locateSurface("doc")).toEqual({ kind: "column", column: 0 });

  wrapper.vm.putSurface("diff", { kind: "split" });
  await settle();
  expect(wrapper.find('[aria-label="Close Doc"]').exists()).toBe(true);
  expect(wrapper.vm.putSurface("doc", { kind: "panel" })).toBe(true);
  await settle();
  expect(strips(wrapper)).toEqual([]);
  expect(panelTabs(wrapper)).toEqual(["Doc"]);

  wrapper.vm.closeSurface("diff");
  await settle();
  expect(wrapper.vm.locateSurface("doc")).toEqual({ kind: "column", column: 0 });
  expect(wrapper.vm.locateSurface("diff")).toBeNull();
  expect(panelTabs(wrapper)).toEqual([]);
  expect(wrapper.get('[data-slot="workbench-columns"]').element.contains(body("doc"))).toBe(true);
});

it("mainOnly: refuses the panel and a window", async () => {
  const wrapper = mountColumns({ floatable: true, defaultPanelOpen: true });
  wrapper.vm.putSurface("doc", { kind: "split" });
  await settle();
  expect(wrapper.vm.putSurface("preview", { kind: "panel" })).toBe(false);
  expect(wrapper.vm.putSurface("preview", { kind: "window" })).toBe(false);
  wrapper.vm.floatSurface("preview");
  expect(wrapper.vm.locateSurface("preview")).toEqual({ kind: "column", column: 0 });

  await wrapper.get('[data-slot="workbench-panel"] [aria-label="Open tab"]').trigger("click");
  await vi.waitFor(() => expect(menuLabels()).toEqual(["Doc", "Diff", "Comments"]));

  expect(wrapper.vm.putSurface("doc", { kind: "window" })).toBe(true);
  await settle();
  expect(wrapper.vm.locateSurface("doc")).toEqual({ kind: "window" });
  expect(wrapper.get('[data-slot="workbench-window"]').element.contains(body("doc"))).toBe(true);
});

it("+ menu: lists the surfaces not open in a column and opens one in that group", async () => {
  const wrapper = mountColumns();
  wrapper.vm.putSurface("diff", { kind: "split" });
  wrapper.vm.openSurface("comments");
  await settle();

  const add = wrapper.get('[data-column="1"] [aria-label="Open in column 2"]');
  expect(add.attributes("aria-haspopup")).toBe("menu");
  await add.trigger("click");
  await vi.waitFor(() => expect(menuLabels()).toEqual(["Preview", "Doc", "Comments"]));
  menuItems()[2]!.click();
  await settle();
  expect(strips(wrapper)).toEqual([["Preview"], ["Diff", "Comments"]]);
  expect(panelTabs(wrapper)).toEqual([]);
});

it("tab menu: moves the selected tab to a new column or the panel from the keyboard", async () => {
  const wrapper = mountColumns();
  wrapper.vm.openSurface("diff");
  await settle();
  await wrapper.get('[data-slot="workbench-panel"] [aria-label="Move Diff"]').trigger("click");
  await vi.waitFor(() => expect(menuLabels()).toEqual(["Move to main", "Move to new column"]));
  menuItems()[1]!.click();
  await settle();
  expect(strips(wrapper)).toEqual([["Preview"], ["Diff"]]);
  expect(document.activeElement?.textContent).toBe("Diff");
  expect(wrapper.find('[data-column="0"] [aria-label="Move Preview"]').exists()).toBe(false);

  await wrapper.get('[data-column="1"] [aria-label="Move Diff"]').trigger("click");
  await vi.waitFor(() => expect(menuLabels()).toEqual(["Move to panel"]));
  menuItems()[0]!.click();
  await settle();
  expect(panelTabs(wrapper)).toEqual(["Diff"]);
  expect(document.activeElement?.textContent).toBe("Diff");
});

it("empty panel: keeps a header with the + menu and the close button", async () => {
  const wrapper = mountColumns({ defaultPanelOpen: true });
  await settle();
  const header = wrapper.get('[data-slot="workbench-panel-header"]');
  expect(header.attributes("data-empty")).toBe("");
  expect(header.findAll('[role="tab"]')).toHaveLength(0);
  expect(header.find('[aria-label="Open tab"]').exists()).toBe(true);
  expect(header.find('[aria-label="Close right panel"]').exists()).toBe(true);

  wrapper.vm.openSurface("diff");
  await settle();
  await wrapper.get('[aria-label="Close Diff"]').trigger("click");
  expect(wrapper.get('[data-slot="workbench-panel-header"]').attributes("data-empty")).toBe("");
  expect(wrapper.attributes("data-panel-open")).toBe("");
});

it("closing a column moves focus to the tab or column that takes its place", async () => {
  const wrapper = mountColumns();
  wrapper.vm.putSurface("doc", { kind: "column" });
  wrapper.vm.putSurface("diff", { kind: "split" });
  wrapper.vm.putSurface("comments", { kind: "column", column: 1 });
  await settle();
  expect(wrapper.findAll('[role="tablist"]').map(list => list.attributes("aria-label"))).toEqual(["Tabs in column 1", "Tabs in column 2"]);

  await wrapper.get('[aria-label="Close Comments"]').trigger("click");
  await settle();
  expect(document.activeElement?.textContent).toBe("Diff");
  await wrapper.get('[aria-label="Close Diff"]').trigger("click");
  await settle();
  expect(document.activeElement?.textContent).toBe("Doc");
  await wrapper.get('[aria-label="Close Doc"]').trigger("click");
  await settle();
  expect(strips(wrapper)).toEqual([]);
  expect(document.activeElement).toBe(wrapper.get('[data-slot="workbench-columns"]').element);
});

it("narrow: collapses the columns to one tab strip and restores them when it widens", async () => {
  const observers: (() => void)[] = [];
  const resized = () => observers[0]!();
  let width = 1200;
  vi.stubGlobal("ResizeObserver", vi.fn(class { constructor(callback: () => void) { observers.push(callback); } observe() {} disconnect() {} }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  const wrapper = mountColumns();
  Object.defineProperty(wrapper.element, "clientWidth", { get: () => width });
  wrapper.vm.putSurface("diff", { kind: "split" });
  wrapper.vm.putSurface("comments", { kind: "column", column: 1 });
  wrapper.vm.openSurface("diff");
  await settle();
  const diff = body("diff");

  width = 390;
  resized();
  await settle();
  expect(strips(wrapper)).toEqual([["Preview", "Diff", "Comments"]]);
  expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe("Diff");
  expect(wrapper.vm.locateSurface("comments")).toEqual({ kind: "column", column: 0 });
  await wrapper.get('[aria-label="Move Diff"]').trigger("click");
  await vi.waitFor(() => expect(menuLabels()).toEqual(["Move to panel"]));
  await wrapper.findAll('[role="tab"]')[0]!.trigger("click");
  expect(body("preview").closest('[role="tabpanel"]')!.hasAttribute("hidden")).toBe(false);
  expect(diff.closest('[role="tabpanel"]')!.hasAttribute("hidden")).toBe(true);

  width = 1200;
  resized();
  await settle();
  expect(strips(wrapper)).toEqual([["Preview"], ["Diff", "Comments"]]);
  expect(wrapper.get('[data-column="1"] [role="tab"][aria-selected="true"]').text()).toBe("Diff");
  expect(body("diff")).toBe(diff);
});

it("keeps a partial layout intact when synchronizing a controlled column", async () => {
  const saved = JSON.stringify({ columns: [{ tabs: ["preview", "doc"], active: "preview" }] });
  localStorage.setItem("controlled", saved);
  const wrapper = mountColumns({ storageKey: "controlled", surface: "doc" });
  await wrapper.setProps({ surfaces: [...surfaces] });
  await settle();
  expect(wrapper.get('[data-slot="workbench-column-header"] [aria-selected="true"]').text()).toBe("Doc");
  expect(localStorage.getItem("controlled")).toBe(saved);
  wrapper.unmount();
});

it("persistence: restores columns and the panel from storageKey", async () => {
  const first = mountColumns({ storageKey: "columns" });
  first.vm.putSurface("diff", { kind: "split" });
  first.vm.putSurface("comments", { kind: "column", column: 1 });
  first.vm.openSurface("diff");
  first.vm.openSurface("doc");
  await settle();
  expect(JSON.parse(localStorage.getItem("columns")!).columns).toEqual([
    { tabs: ["preview"], active: "preview" },
    { tabs: ["diff", "comments"], active: "diff" },
  ]);
  first.unmount();

  const second = mountColumns({ storageKey: "columns" });
  await settle();
  expect(strips(second)).toEqual([["Preview"], ["Diff", "Comments"]]);
  expect(second.get('[data-column="1"] [role="tab"][aria-selected="true"]').text()).toBe("Diff");
  expect(panelTabs(second)).toEqual(["Doc"]);
  expect(second.attributes("data-panel-open")).toBe("");
});

it("persistence: ignores a stored layout from before columns, and one it can't read", async () => {
  localStorage.setItem("old", JSON.stringify({ panelOpen: true, width: 700, tabs: ["preview", "diff"], active: "preview" }));
  const old = mountColumns({ storageKey: "old" });
  await settle();
  expect(old.attributes("data-panel-open")).toBeUndefined();
  expect(old.vm.locateSurface("preview")).toEqual({ kind: "column", column: 0 });
  expect(old.vm.locateSurface("diff")).toBeNull();
  expect(old.attributes("style")).toContain("--vh-workbench-panel-width: 560px");

  localStorage.setItem("unknown", JSON.stringify({ panelOpen: true, columns: [{ tabs: "diff" }] }));
  const unknown = mountColumns({ storageKey: "unknown" });
  await settle();
  expect(unknown.attributes("data-panel-open")).toBeUndefined();
  expect(strips(unknown)).toEqual([]);

  localStorage.setItem("stale", JSON.stringify({ panelOpen: true, columns: [{ tabs: ["gone", "diff"], active: "gone" }, { tabs: ["diff", "gone"], active: null }], tabs: ["diff", "doc"], active: "doc" }));
  const stale = mountColumns({ storageKey: "stale" });
  await settle();
  expect(strips(stale)).toEqual([]);
  expect(stale.vm.locateSurface("diff")).toEqual({ kind: "column", column: 0 });
  expect(panelTabs(stale)).toEqual(["Doc"]);
});

it("default: without home the main area is the default slot and surfaces stay in the panel", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const wrapper = mount(Workbench, {
    attachTo: document.body,
    props: { surfaces: surfaces.map(item => ({ ...item, mainOnly: undefined })), defaultPanelOpen: true, storageKey: "plain" },
    slots: { default: () => h("main", "Page"), surface: ({ surface }: { surface: { id: string } }) => h("div", { "data-body": surface.id }) },
  });
  await settle();
  expect(wrapper.find('[data-slot="workbench-columns"]').exists()).toBe(false);
  expect(wrapper.get('[data-slot="workbench-main"]').text()).toBe("Page");
  expect(panelTabs(wrapper)).toEqual(["Preview"]);
  expect(wrapper.find('[data-slot="workbench-tab-menu"]').exists()).toBe(false);
  expect(wrapper.find('[data-slot="workbench-panel-header"]').attributes("data-empty")).toBeUndefined();
  expect(wrapper.get('[role="tabpanel"] > [data-slot="workbench-surface"]').element.firstElementChild).toBe(body("preview"));

  expect(wrapper.vm.putSurface("diff", { kind: "split" })).toBe(false);
  expect(wrapper.vm.putSurface("diff", { kind: "panel" })).toBe(true);
  expect(wrapper.vm.locateSurface("diff")).toEqual({ kind: "panel" });
  await settle();
  expect(JSON.parse(localStorage.getItem("plain")!)).toEqual({ panelOpen: true, width: 560, tabs: ["preview", "diff"], active: "diff", windows: {} });
});

// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { Files, List } from "@lucide/vue";
import { Comment, Fragment, h, nextTick, ref } from "vue";
import { AgentSession, AgentSessionDetailsRow, AgentSessionTimeline, agentSessionProviderLabel } from "../src/agent-session.ts";

const surfaces = [
  { id: "workspace", label: "Workspace", icon: Files },
  { id: "trace", label: "Trace", icon: List },
];
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); });

function session(props: Partial<InstanceType<typeof AgentSession>["$props"]> = {}) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  return mount(AgentSession, { props: { title: "Session", surfaces, ...props } });
}

it("holds a controlled panel closed until the parent accepts the update", async () => {
  const wrapper = session({ panelOpen: false });
  await wrapper.get("[data-slot='agent-session-panel-toggle']").trigger("click");
  expect(wrapper.emitted("update:panelOpen")).toEqual([[true]]);
  expect(wrapper.find("[data-slot='workbench-panel']").exists()).toBe(false);
  await wrapper.setProps({ panelOpen: true });
  expect(wrapper.find("[data-slot='workbench-panel']").exists()).toBe(true);
  expect(wrapper.emitted("update:panelOpen")).toEqual([[true]]);
  await wrapper.get("[data-slot='workbench-panel-toggle']").trigger("click");
  expect(wrapper.emitted("update:panelOpen")).toEqual([[true], [false]]);
  expect(wrapper.emitted("update:maximized")).toBeUndefined();
  expect(wrapper.find("[data-slot='workbench-panel']").exists()).toBe(true);
  wrapper.unmount();
});

it("holds a controlled surface and maximization until the parent accepts them", async () => {
  const wrapper = session({ panelOpen: true, surface: "workspace", maximized: false });
  await wrapper.get("[aria-label='Open a surface']").trigger("click");
  expect(wrapper.emitted("update:surface")).toEqual([[null]]);
  expect(wrapper.get("[role='tab'][aria-selected='true']").text()).toBe("Workspace");
  await wrapper.get("[aria-label='Maximize panel']").trigger("click");
  expect(wrapper.emitted("update:maximized")).toEqual([[true]]);
  expect(wrapper.attributes("data-maximized")).toBeUndefined();
  await wrapper.setProps({ surface: "trace", maximized: true });
  expect(wrapper.get("[role='tab'][aria-selected='true']").text()).toBe("Trace");
  expect(wrapper.attributes("data-maximized")).toBe("");
  await wrapper.get("[aria-label='Close Trace']").trigger("click");
  expect(wrapper.get("[role='tab'][aria-selected='true']").text()).toBe("Trace");
  expect(wrapper.emitted("update:surface")).toEqual([[null], ["workspace"]]);
  await wrapper.setProps({ surface: "workspace" });
  expect(wrapper.find("[aria-label='Close Trace']").exists()).toBe(false);
  wrapper.unmount();
});

it("offers a close button only when the panel has more than one tab", async () => {
  const wrapper = session({ panelOpen: true, surface: "workspace" });
  expect(wrapper.findAll("[role='tab']")).toHaveLength(1);
  expect(wrapper.find("[aria-label='Close Workspace']").exists()).toBe(false);
  await wrapper.get("[role='tab']").trigger("auxclick", { button: 1 });
  expect(wrapper.emitted("update:surface")).toBeUndefined();
  expect(wrapper.get("[role='tab'][aria-selected='true']").text()).toBe("Workspace");
  await wrapper.setProps({ surface: "trace" });
  expect(wrapper.findAll("[role='tab']")).toHaveLength(2);
  expect(wrapper.find("[aria-label='Close Workspace']").exists()).toBe(true);
  expect(wrapper.find("[aria-label='Close Trace']").exists()).toBe(true);
  await wrapper.get("[role='tab'][aria-selected='true']").trigger("auxclick", { button: 1 });
  expect(wrapper.emitted("update:surface")).toEqual([["workspace"]]);
  wrapper.unmount();
});

it("moves between surface tabs with the keyboard and labels the active panel", async () => {
  const wrapper = session({ defaultPanelOpen: true, defaultSurface: "workspace" });
  const element = wrapper.element;
  document.body.append(element);
  try {
    await wrapper.setProps({ surface: "trace" });
    await wrapper.setProps({ surface: undefined });
    const workspace = wrapper.get("[role='tab'][aria-selected='true']");
    expect(workspace.text()).toBe("Workspace");
    (workspace.element as HTMLElement).focus();
    await workspace.trigger("keydown", { key: "ArrowRight" });
    await flushPromises();
    const trace = wrapper.get("[role='tab'][aria-selected='true']");
    expect(trace.text()).toBe("Trace");
    expect(document.activeElement).toBe(trace.element);
    const panel = wrapper.get("[role='tabpanel']:not([hidden])");
    expect(panel.attributes("id")).toBe(trace.attributes("aria-controls"));
    expect(panel.attributes("aria-labelledby")).toBe(trace.attributes("id"));
  } finally {
    wrapper.unmount();
    element.remove();
  }
});

it("restores a saved panel without filling in missing fields", async () => {
  const partial = JSON.stringify({ panelOpen: true });
  localStorage.setItem("partial", partial);
  const wrapper = session({ storageKey: "partial" });
  await flushPromises();
  expect(localStorage.getItem("partial")).toBe(partial);
  wrapper.unmount();
});

it("leaves empty and partial layouts untouched until the session changes", async () => {
  const wrapper = session({ storageKey: "empty" });
  await wrapper.setProps({ surfaces: [...surfaces] });
  await flushPromises();
  expect(localStorage.getItem("empty")).toBeNull();
  const partial = JSON.stringify({ detailsOpen: false, width: 450 });
  localStorage.setItem("partial", partial);
  await wrapper.setProps({ storageKey: "partial" });
  await flushPromises();
  expect(localStorage.getItem("partial")).toBe(partial);
  wrapper.unmount();
});

it("restores the destination panel, tabs and width when switching storage keys", async () => {
  const first = { panelOpen: false, tabs: ["workspace"], active: "workspace", width: 410 };
  const second = { panelOpen: true, tabs: ["trace"], active: "trace", width: 520 };
  localStorage.setItem("first", JSON.stringify(first));
  localStorage.setItem("second", JSON.stringify(second));
  const wrapper = session({ storageKey: "first" });
  await flushPromises();
  expect(wrapper.find("[data-slot='workbench-panel']").exists()).toBe(false);
  await wrapper.setProps({ storageKey: "second" });
  await flushPromises();
  expect(wrapper.get("[role='tab'][aria-selected='true']").text()).toBe("Trace");
  expect(wrapper.get("[data-slot='workbench-resizer']").attributes("aria-valuenow")).toBe("520");
  expect(JSON.parse(localStorage.getItem("second") ?? "{}")).toMatchObject(second);
  const launcher = JSON.stringify({ panelOpen: true, tabs: ["workspace"], active: null });
  localStorage.setItem("launcher", launcher);
  await wrapper.setProps({ storageKey: "launcher" });
  await flushPromises();
  expect(wrapper.find("[data-slot='agent-session-launcher']").exists()).toBe(true);
  expect(localStorage.getItem("launcher")).toBe(launcher);
  wrapper.unmount();
});

it("keeps uncontrolled user changes in stored layout", async () => {
  let wrapper = session({ storageKey: "session-layout", defaultSurface: "workspace" });
  await wrapper.get("[data-slot='agent-session-panel-toggle']").trigger("click");
  await wrapper.get("[aria-label='Maximize panel']").trigger("click");
  wrapper.unmount();
  wrapper = session({ storageKey: "session-layout" });
  await flushPromises();
  expect(wrapper.find("[data-slot='workbench-panel']").exists()).toBe(true);
  expect(wrapper.attributes("data-maximized")).toBe("");
  expect(wrapper.get("[role='tab'][aria-selected='true']").text()).toBe("Workspace");
  wrapper.unmount();
});

it("renders an open work row through the detail slot and keeps the text when the slot renders nothing", async () => {
  const entries = [
    { id: "edit", kind: "edit" as const, label: "Edit app.vue", detail: "@@ -1 +1 @@\n-a\n+b" },
    { id: "run", kind: "command" as const, label: "pnpm test", detail: "1 passed" },
    { id: "list", kind: "command" as const, label: "ls", detail: "app.vue" },
    { id: "read", kind: "command" as const, label: "cat app.vue", detail: "<template />" },
  ];
  const empty = {
    run: () => [h(Comment)],
    list: () => [h(Fragment, [])],
    read: () => [h(Fragment, [h(Comment), h(Fragment, [])])],
  } as Record<string, () => ReturnType<typeof h>[]>;
  const wrapper = mount(AgentSessionTimeline, {
    props: { items: [{ type: "work", id: "work", entries, defaultOpen: true }] },
    slots: {
      "work-detail": ({ entry }: { entry: { id: string; detail?: string } }) =>
        empty[entry.id]?.() ?? [h("div", { class: "diff" }, entry.detail)],
    },
  });
  for (const line of wrapper.findAll("[data-slot='agent-session-work-row'] button")) await line.trigger("click");
  const [edit, ...rest] = wrapper.findAll("[data-slot='agent-session-work-detail']");
  expect(edit!.find(".diff").text()).toContain("+b");
  expect(rest.map((detail) => [detail.element.tagName, detail.text()])).toEqual([
    ["PRE", "1 passed"],
    ["PRE", "app.vue"],
    ["PRE", "<template />"],
  ]);
  wrapper.unmount();
});

it("names the session's harness in the header, with a brand logo only for Codex and Claude Code", () => {
  const rendered = (["gemini", "opencode", "codex", "claude-code", "aider"] as const).map((provider) => {
    const wrapper = session({ provider });
    const badge = wrapper.get("[data-slot='agent-session-provider']");
    const result = [badge.attributes("data-provider"), badge.text(), badge.find("[data-slot='agent-session-provider-logo']").exists()];
    wrapper.unmount();
    return result;
  });
  expect(rendered).toEqual([
    ["gemini", "Gemini CLI", false],
    ["opencode", "OpenCode", false],
    ["codex", "Codex", true],
    ["claude-code", "Claude Code", true],
    ["aider", "aider", false],
  ]);
  expect(agentSessionProviderLabel("acp")).toBe("ACP agent");
  expect(agentSessionProviderLabel("constructor")).toBe("constructor");
  const plain = session();
  expect(plain.find("[data-slot='agent-session-provider']").exists()).toBe(false);
  plain.unmount();
});

it("starts with the inline details card open unless defaultDetailsClosed is set", async () => {
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: () => void) {}
    observe() { this.callback(); }
    disconnect() {}
  });
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
  try {
    const details = { details: () => h("p", "Details") };
    const open = mount(AgentSession, { props: { title: "Session" }, slots: details });
    const closed = mount(AgentSession, { props: { title: "Session", defaultDetailsClosed: true }, slots: details });
    await flushPromises();
    expect(open.attributes("data-details")).toBe("inline");
    expect(open.get("[data-slot='agent-session-details-toggle']").attributes("aria-pressed")).toBe("true");
    expect(closed.attributes()).not.toHaveProperty("data-details");
    expect(closed.get("[data-slot='agent-session-details-toggle']").attributes("aria-pressed")).toBe("false");
    open.unmount();
    closed.unmount();
  } finally {
    width.mockRestore();
  }
});

it("reserves timeline space when the details slot arrives after mount", async () => {
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: () => void) {}
    observe() { this.callback(); }
    disconnect() {}
  });
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
  const loaded = ref(false);
  const wrapper = mount({
    render: () => h(AgentSession, { title: "Session" }, loaded.value ? { details: () => h("p", "Details") } : {}),
  });
  try {
    await flushPromises();
    expect(wrapper.attributes()).not.toHaveProperty("data-details");
    loaded.value = true;
    await nextTick();
    expect(wrapper.get("[data-slot='agent-session-details']").text()).toBe("Details");
    expect(wrapper.attributes("data-details")).toBe("inline");
    loaded.value = false;
    await nextTick();
    expect(wrapper.find("[data-slot='agent-session-details']").exists()).toBe(false);
    expect(wrapper.attributes()).not.toHaveProperty("data-details");
  } finally {
    wrapper.unmount();
    width.mockRestore();
  }
});

it("draws a details row icon from its slot and leaves a neutral row without a tone", () => {
  const neutral = mount(AgentSessionDetailsRow, { props: { label: "Branch", value: "main" }, slots: { icon: () => h("svg", { class: "mark" }) } });
  expect(neutral.attributes()).not.toHaveProperty("data-tone");
  expect(neutral.find("[data-slot='agent-session-row-icon'] .mark").exists()).toBe(true);
  expect(neutral.get("[data-slot='agent-session-row-value']").text()).toBe("main");
  const failed = mount(AgentSessionDetailsRow, { props: { label: "Status", value: "Failed", tone: "error" } });
  expect(failed.attributes("data-tone")).toBe("error");
  expect(failed.find("[data-slot='agent-session-row-icon']").exists()).toBe(false);
  neutral.unmount();
  failed.unmount();
});

it("shows the launcher if the selected surface disappears between invocations", async () => {
  const wrapper = session({ panelOpen: true, surface: "workspace" });
  await wrapper.setProps({ surface: "trace" });
  await wrapper.setProps({ surfaces: surfaces.slice(0, 1) });
  expect(wrapper.get('[data-slot="agent-session-launcher"]').text()).toContain("Workspace");
  expect(wrapper.find('[role="tab"][aria-selected="true"]').exists()).toBe(false);
  await wrapper.setProps({ surfaces });
  expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toBe("Trace");
  wrapper.unmount();
});

it("allows callers to close the final tab and return to the launcher", async () => {
  const wrapper = session({ defaultPanelOpen: true, defaultSurface: "workspace" });
  wrapper.vm.closeSurface("workspace");
  await nextTick();
  expect(wrapper.find('[role="tab"]').exists()).toBe(false);
  expect(wrapper.get('[data-slot="agent-session-launcher"]').text()).toContain("Workspace");
  wrapper.unmount();
});

it("keeps the launcher after a reload when the last tab was closed", async () => {
  let wrapper = session({ storageKey: "session-closed", defaultPanelOpen: true, defaultSurface: "workspace" });
  await flushPromises();
  wrapper.vm.closeSurface("workspace");
  await flushPromises();
  wrapper.unmount();
  wrapper = session({ storageKey: "session-closed", defaultPanelOpen: true, defaultSurface: "workspace" });
  await flushPromises();
  expect(wrapper.find('[role="tab"]').exists()).toBe(false);
  expect(wrapper.get('[data-slot="agent-session-launcher"]').text()).toContain("Workspace");
  wrapper.unmount();
});

// @vitest-environment happy-dom

import { flushPromises } from "@vue/test-utils";
import type { WebContainerStep } from "@vite-hub/web-container";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { h, nextTick } from "vue";
import { BrowserSupportNotice, detectUnsupportedBrowser } from "../src/workspace/browser-support-notice.ts";
import { bootChecklist, formatElapsed, WorkspaceBootStatus } from "../src/workspace.ts";
import { WorkspacePreview, workspacePreviewScript } from "../src/workspace/workspace-preview.ts";
import { WorkspaceShell } from "../src/workspace/workspace-shell.ts";
import { WorkspaceTerminal } from "../src/workspace/workspace-terminal.ts";
import { fakeTimers, mountTest, renderSSR, stubResizeObserver } from "./support/dom.ts";
import { previewHandshake } from "./support/stubs.ts";

const terminal = vi.hoisted(() => ({ reset: vi.fn(), write: vi.fn(), options: {} as { theme?: { background?: string } } }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    constructor(options: { theme?: { background?: string } }) {
      terminal.options = options;
    }
    get options() { return terminal.options; }
    reset = terminal.reset;
    write = terminal.write;
    loadAddon = vi.fn();
    open = vi.fn();
    onData = vi.fn();
    dispose = vi.fn();
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit = vi.fn(); } }));

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

describe("WorkspaceTerminal", () => {
  it("appends ordinary arrays and resets when they are replaced or cleared", async () => {
    stubResizeObserver();
    terminal.reset.mockClear();
    terminal.write.mockClear();
    const wrapper = mountTest(WorkspaceTerminal, { props: { output: ["first"] } });
    await flushPromises();
    expect(terminal.write.mock.calls).toEqual([["first"]]);
    terminal.write.mockClear();
    await wrapper.setProps({ output: ["first", "second"] });
    expect(terminal.write.mock.calls).toEqual([["second"]]);
    expect(terminal.reset).not.toHaveBeenCalled();
    terminal.write.mockClear();
    await wrapper.setProps({ output: ["replacement"] });
    expect(terminal.write.mock.calls).toEqual([["replacement"]]);
    expect(terminal.reset).toHaveBeenCalledTimes(1);
    await wrapper.setProps({ output: [] });
    expect(terminal.reset).toHaveBeenCalledTimes(2);
  });

  it("writes appended characters when the stream changes chunk boundaries", async () => {
    stubResizeObserver();
    const wrapper = mountTest(WorkspaceTerminal, { props: { output: Object.assign(["a", "b", "c"], { offset: 0 }) } });
    await flushPromises();
    terminal.write.mockClear();
    await wrapper.setProps({ output: Object.assign(["a", "bc", "c"], { offset: 0 }) });
    expect(terminal.write.mock.calls).toEqual([["c"]]);
    terminal.write.mockClear();
    await wrapper.setProps({ output: Object.assign(["b", "ccde"], { offset: 1, end: 6 }) });
    expect(terminal.write.mock.calls).toEqual([["de"]]);
  });

  it("handles offset ring-buffer eviction, partial slicing, gap jumps, and resets on truncation or divergence", async () => {
    stubResizeObserver();
    terminal.reset.mockClear();
    terminal.write.mockClear();
    const withOffset = (chunks: string[], offset: number) => Object.assign([...chunks], { offset });
    const wrapper = mountTest(WorkspaceTerminal, { props: { output: withOffset(["aa", "bb", "cc"], 0) } });
    await flushPromises();
    expect(terminal.write.mock.calls).toEqual([["aa"], ["bb"], ["cc"]]);
    expect(terminal.reset).not.toHaveBeenCalled();

    terminal.write.mockClear();
    await wrapper.setProps({ output: withOffset(["bb", "cc", "dd"], 2) });
    expect(terminal.write.mock.calls).toEqual([["dd"]]);
    expect(terminal.reset).not.toHaveBeenCalled();

    terminal.write.mockClear();
    await wrapper.setProps({ output: withOffset(["b", "cc", "dd", "ee"], 3) });
    expect(terminal.write.mock.calls).toEqual([["ee"]]);
    expect(terminal.reset).not.toHaveBeenCalled();

    terminal.write.mockClear();
    await wrapper.setProps({ output: withOffset(["zz"], 100) });
    expect(terminal.write.mock.calls).toEqual([["zz"]]);
    expect(terminal.reset).not.toHaveBeenCalled();

    terminal.write.mockClear();
    await wrapper.setProps({ output: withOffset(["fresh"], 0) });
    expect(terminal.reset).toHaveBeenCalledTimes(1);
    expect(terminal.write.mock.calls).toEqual([["fresh"]]);

    terminal.write.mockClear();
    await wrapper.setProps({ output: withOffset(["fr"], 0) });
    expect(terminal.reset).toHaveBeenCalledTimes(2);
    expect(terminal.write.mock.calls).toEqual([["fr"]]);

    terminal.write.mockClear();
    await wrapper.setProps({ output: ["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9"] });
    expect(terminal.reset).toHaveBeenCalledTimes(3);
    expect(terminal.write.mock.calls.length).toBe(10);

    terminal.write.mockClear();
    await wrapper.setProps({ output: ["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"] });
    expect(terminal.reset).toHaveBeenCalledTimes(3);
    expect(terminal.write.mock.calls).toEqual([["p10"]]);

    terminal.write.mockClear();
    await wrapper.setProps({ output: ["p0", "CHANGED", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10", "p11"] });
    expect(terminal.reset).toHaveBeenCalledTimes(4);
    expect(terminal.write.mock.calls.length).toBe(12);
  });

  it("takes the new colors when the page changes color mode", async () => {
    stubResizeObserver();
    onTestFinished(() => {
      document.documentElement.classList.remove("dark");
    });
    const wrapper = mountTest(WorkspaceTerminal, { attachTo: document.body });
    const host = wrapper.element as HTMLElement;
    host.style.setProperty("--vh-ws-terminal-bg", "#fafafa");
    await flushPromises();
    expect(terminal.options.theme?.background).toBe("#fafafa");
    host.style.setProperty("--vh-ws-terminal-bg", "#0a0a0a");
    document.documentElement.classList.add("dark");
    await flushPromises();
    expect(terminal.options.theme?.background).toBe("#0a0a0a");
  });
});

describe("WorkspaceBootStatus", () => {
  const steps = (...list: WebContainerStep[]) => list;

  it("maps the steps to five rows and formats times", () => {
    const rows = bootChecklist(steps(
      { ms: 2, stage: "checking", startedAt: 0 },
      { ms: 1500, stage: "booting", startedAt: 2 },
      { ms: 40, stage: "mounting", startedAt: 1502 },
      { stage: "installing", startedAt: 1542 },
    ), "installing", 31_542);
    expect(rows.map(row => [row.label, row.state])).toEqual([
      ["Check browser support", "done"],
      ["Start WebContainer", "done"],
      ["Load project files", "done"],
      ["Install dependencies", "running"],
      ["Start dev server", "pending"],
    ]);
    expect(rows[3]?.ms).toBe(30_000);
    expect(formatElapsed(1234)).toBe("1.2s");
    expect(formatElapsed(30_000)).toBe("30s");
    expect(formatElapsed(95_000)).toBe("1m 35s");
  });

  it("marks a skipped install and the failed stage", () => {
    const rows = bootChecklist(steps(
      { ms: 1, stage: "checking", startedAt: 0 },
      { ms: 1, stage: "booting", startedAt: 1 },
      { ms: 9, stage: "starting", startedAt: 2 },
      { ms: 0, stage: "error", startedAt: 11 },
    ), "error", 20);
    expect(rows.map(row => row.state)).toEqual(["done", "done", "skipped", "skipped", "failed"]);
  });

  it("shows the slow install hint after 20 seconds, with no progress bar", async () => {
    fakeTimers();
    const startedAt = performance.now();
    const wrapper = mountTest(WorkspaceBootStatus, {
      props: { status: "installing", steps: [{ stage: "installing", startedAt }] },
    });
    expect(wrapper.text()).not.toContain("First install downloads packages");
    await vi.advanceTimersByTimeAsync(21_000);
    expect(wrapper.text()).toContain("First install downloads packages. Later steps reuse them.");
    expect(wrapper.find("progress, [role='progressbar']").exists()).toBe(false);
    expect(wrapper.get("[data-stage='installing']").attributes("data-state")).toBe("running");
  });

  it("offers the recovery action for each failure", async () => {
    const wrapper = mountTest(WorkspaceBootStatus, {
      props: { failure: { error: new Error("x"), exitCode: 1, kind: "install" }, status: "error", steps: [] },
    });
    expect(wrapper.text()).toContain("Install failed");
    expect(wrapper.text()).toContain("The install command exited with code 1.");
    await wrapper.get("button[data-variant=solid]").trigger("click");
    expect(wrapper.emitted("retry-install")).toHaveLength(1);
    await wrapper.findAll("button").find(button => button.text() === "Show output")?.trigger("click");
    expect(wrapper.emitted("show-output")).toHaveLength(1);

    await wrapper.setProps({ failure: { error: new Error("x"), exitCode: 1, kind: "server" } });
    expect(wrapper.get("button[data-variant=solid]").text()).toBe("Restart server");
    await wrapper.setProps({ failure: { error: new Error("Network error"), kind: "boot" } });
    expect(wrapper.text()).toContain("The workspace did not start");
    expect(wrapper.get("button[data-variant=solid]").text()).toBe("Try again");
    await wrapper.setProps({ online: false });
    expect(wrapper.text()).toContain("You are offline.");
    expect(wrapper.text()).toContain("Your edits are kept.");
    expect(wrapper.text()).not.toContain("—");
  });
});

describe("BrowserSupportNotice", () => {
  it("renders nothing until the check says the browser is not supported", async () => {
    const wrapper = mountTest(BrowserSupportNotice, { props: { supported: undefined } });
    expect(wrapper.find("aside").exists()).toBe(false);
    await wrapper.setProps({ supported: true });
    expect(wrapper.find("aside").exists()).toBe(false);
    await wrapper.setProps({ browser: "safari", supported: false });
    expect(wrapper.get("aside").text()).toContain("The live workspace does not run in Safari");
    expect(wrapper.text()).toContain("open this page in Chrome, Edge, or Firefox on a desktop.");

    const why = wrapper.findAll("button").find(button => button.text() === "Why?");
    expect(why?.attributes("aria-expanded")).toBe("false");
    await why?.trigger("click");
    expect(wrapper.text()).toContain("Safari does not support the browser isolation that WebContainers need to run Node.js in a tab.");

    await wrapper.setProps({ browser: "unknown" });
    expect(wrapper.text()).toContain("does not run in this browser");

    await wrapper.setProps({ description: "Download the files to run them on your machine." });
    expect(wrapper.text()).toContain("Download the files to run them on your machine.");
    expect(wrapper.text()).not.toContain("This tutorial still works as text.");
  });

  it("explains missing page isolation without recommending another browser", async () => {
    const wrapper = mountTest(BrowserSupportNotice, { props: { supported: false, reason: "The page is not cross-origin isolated." } });
    await nextTick();
    expect(wrapper.text()).toContain("This page needs workspace setup");
    expect(wrapper.text()).not.toContain("open this page in Chrome");
  });

  it("renders nothing on the server, so a supported browser never sees it flash", async () => {
    expect(await renderSSR(() => h(BrowserSupportNotice, { supported: false }))).toBe("<!---->");
  });

  it("detects Safari and iOS browsers", () => {
    expect(detectUnsupportedBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")).toBe("safari");
    expect(detectUnsupportedBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1")).toBe("safari");
    expect(detectUnsupportedBrowser("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36")).toBe("unknown");
  });
});

describe("WorkspaceShell", () => {
  it("shows one tab panel, makes the others inert, and remembers split sizes", async () => {
    const wrapper = mountTest(WorkspaceShell, {
      attachTo: document.body,
      props: { layout: "guide-top" },
      slots: {
        guide: () => h("p", "guide"),
        connect: () => h("p", "connect"),
        editor: () => h("p", "editor"),
        files: () => h("p", "files"),
        preview: () => h("p", "preview"),
        terminal: () => h("p", "terminal"),
      },
    });
    await vi.waitFor(() => expect(wrapper.findAll("[role='tab']")).toHaveLength(3), { timeout: 5_000 });
    const tabs = wrapper.findAll("[role='tab']");
    expect(tabs.map(tab => tab.text())).toEqual(["Preview", "Terminal", "Connect"]);
    expect(wrapper.get("[data-tab='terminal']").attributes()).toHaveProperty("inert");
    expect(wrapper.get("[data-tab='preview']").attributes()).not.toHaveProperty("inert");

    await tabs[1]?.trigger("click");
    expect(wrapper.emitted("update:tab")).toEqual([["terminal"]]);
    expect(wrapper.get("[data-tab='preview']").attributes()).toHaveProperty("inert");

    const separator = wrapper.get("[data-split='guide']");
    expect(separator.attributes("aria-valuenow")).toBe("46");
    await separator.trigger("keydown", { key: "ArrowDown" });
    expect(JSON.parse(localStorage.getItem("vitehub:workspace:guide-top") ?? "{}")).toMatchObject({ guide: 51 });
    wrapper.unmount();

    const again = mountTest(WorkspaceShell, { props: { layout: "guide-top" }, slots: { editor: () => h("p", "editor"), guide: () => h("p", "guide") } });
    await nextTick();
    expect(again.get("[data-split='guide']").attributes("aria-valuenow")).toBe("51");
  });

  it("puts the output at the side of the code, and the guide over the code or in a column", async () => {
    const slots = { editor: () => h("p", "editor"), guide: () => h("p", "guide"), preview: () => h("p", "preview"), terminal: () => h("p", "terminal") };
    const side = mountTest(WorkspaceShell, { props: { layout: "side", storageKey: false }, slots });
    await vi.waitFor(() => expect(side.findAll("[role='tab']").map(tab => tab.text())).toEqual(["Preview", "Terminal"]), { timeout: 5_000 });
    expect(side.findAll(".vh-ws-body > *").map(element => element.classes())).toEqual([
      expect.arrayContaining(["vh-ws-code"]),
      expect.arrayContaining(["vh-ws-separator"]),
      expect.arrayContaining(["vh-ws-pane--output"]),
    ]);
    expect(side.find(".vh-ws-guide").exists()).toBe(false);

    const top = mountTest(WorkspaceShell, { props: { layout: "guide-top", storageKey: false }, slots });
    expect(top.findAll(".vh-ws-column > *").map(element => element.attributes("data-split") ?? element.classes().at(-1))).toEqual(["vh-ws-guide", "guide", "vh-ws-code"]);

    const column = mountTest(WorkspaceShell, { props: { layout: "guide-side", storageKey: false }, slots });
    expect(column.findAll(".vh-ws-body > *").map(element => element.classes().at(-1))).toEqual(["vh-ws-guide", "vh-ws-stack"]);
    expect(column.findAll(".vh-ws-stack > *").map(element => element.classes().at(-1))).toEqual(["vh-ws-pane--output", "vh-ws-code"]);
    expect(column.findAll("[role='separator']")).toHaveLength(0);
  });

  it("shows the tabs of the page, in order, with their badges", async () => {
    const wrapper = mountTest(WorkspaceShell, {
      props: { layout: "side", storageKey: false, tabs: [{ label: "Console", value: "terminal" }, { badge: 2, label: "Messages", value: "messages" }] },
      slots: { editor: () => h("p", "editor"), messages: () => h("p", "messages"), terminal: () => h("p", "terminal") },
    });
    await vi.waitFor(() => expect(wrapper.findAll("[role='tab']").map(tab => tab.text())).toEqual(["Console", "Messages2"]), { timeout: 5_000 });
    expect(wrapper.get("[data-tab='messages']").text()).toBe("messages");
  });

  it("keeps layout slots separate from tabs with the same value", async () => {
    const wrapper = mountTest(WorkspaceShell, {
      props: { layout: "guide-top", storageKey: false, tabs: [{ label: "Guide", value: "guide" }, { label: "Status", value: "status" }] },
      slots: {
        guide: () => h("p", "Layout guide"),
        status: () => h("p", "Editor status"),
        "tab-guide": () => h("p", "Output guide"),
      },
    });
    expect(wrapper.get(".vh-ws-guide").text()).toBe("Layout guide");
    expect(wrapper.get("[data-tab='guide']").text()).toBe("Output guide");
    expect(wrapper.get(".vh-ws-status").text()).toBe("Editor status");
    expect(wrapper.get("[data-tab='status']").text()).toBe("");
    await wrapper.setProps({ tab: "status" });
    expect(wrapper.get("[data-tab='guide']").attributes()).toHaveProperty("inert");
  });

  it("shows one pane at a time when it is narrow, with a tab for each pane", async () => {
    const observers: ((entries: { contentRect: { width: number; height: number } }[]) => void)[] = [];
    const resize = (width: number) => observers.forEach(callback => callback([{ contentRect: { width, height: 0 } }]));
    stubResizeObserver((callback) => observers.push(callback));
    const wrapper = mountTest(WorkspaceShell, {
      attachTo: document.body,
      props: { layout: "guide-top", storageKey: false, tabs: [{ label: "Preview", value: "preview" }, { label: "Notes", value: "guide" }] },
      slots: {
        editor: () => h("p", "editor"),
        files: () => h("p", "files"),
        guide: () => h("p", "guide"),
        preview: () => h("p", "preview"),
        "tab-guide": () => h("p", "notes"),
      },
    });
    const tabs = () => wrapper.findAll("[role='tab']");
    const shown = () => wrapper.findAll(".vh-ws-guide, .vh-ws-pane--files, .vh-ws-pane--editor, .vh-ws-tab-panels")
      .filter(pane => !("inert" in pane.attributes())).map(pane => pane.attributes("aria-label") ?? pane.classes().at(-1));
    await vi.waitFor(() => expect(tabs().map(tab => tab.text())).toEqual(["Preview", "Notes"]), { timeout: 5_000 });
    const editor = wrapper.get(".vh-ws-pane--editor").element;

    resize(388);
    await vi.waitFor(() => expect(tabs().map(tab => tab.text())).toEqual(["Guide", "Files", "Code", "Preview", "Notes"]), { timeout: 5_000 });
    expect(wrapper.attributes()).toHaveProperty("data-compact");
    expect(wrapper.get(".vh-ws-body > :first-child").find("[role='tablist']").exists()).toBe(true);
    expect(shown()).toEqual(["Guide"]);
    expect(wrapper.get(".vh-ws-guide").attributes("role")).toBe("tabpanel");

    await tabs()[2]?.trigger("click");
    expect(shown()).toEqual(["Code"]);
    expect(wrapper.emitted("update:pane")).toEqual([["code"]]);

    await tabs()[4]?.trigger("click");
    expect(shown()).toEqual(["vh-ws-tab-panels"]);
    expect(wrapper.emitted("update:tab")).toEqual([["guide"]]);
    expect(wrapper.get("[data-tab='guide']").attributes()).not.toHaveProperty("inert");
    expect(tabs().map(tab => tab.attributes("aria-selected"))).toEqual(["false", "false", "false", "false", "true"]);

    await wrapper.setProps({ pane: "files" });
    expect(shown()).toEqual(["Files"]);

    resize(900);
    await vi.waitFor(() => expect(tabs().map(tab => tab.text())).toEqual(["Preview", "Notes"]), { timeout: 5_000 });
    expect(wrapper.attributes()).not.toHaveProperty("data-compact");
    expect(wrapper.findAll("[inert]").map(pane => pane.attributes("data-tab"))).toEqual(["preview"]);
    expect(wrapper.get(".vh-ws-pane--editor").element).toBe(editor);
  });
});

describe("WorkspacePreview", () => {
  it("shows an empty state, then the preview in an iframe with a path bar", async () => {
    const wrapper = mountTest(WorkspacePreview);
    expect(wrapper.text()).toContain("No preview yet");
    expect(wrapper.get("[aria-label='Reload preview']").attributes()).toHaveProperty("disabled");

    await wrapper.setProps({ path: "/api/hello", url: "https://abc.webcontainer.io" });
    const frame = wrapper.get("iframe");
    expect(frame.attributes("src")).toBe("https://abc.webcontainer.io/api/hello");
    expect(wrapper.get("a[aria-label='Open preview in a new tab']").attributes()).toMatchObject({ href: "https://abc.webcontainer.io/api/hello", target: "_blank" });

    await vi.waitFor(() => expect(wrapper.find("input").exists()).toBe(true), { timeout: 5_000 });
    await wrapper.get("input").setValue("todos");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("update:path")).toEqual([["/todos"]]);

    await wrapper.get("[aria-label='Reload preview']").trigger("click");
    expect(wrapper.get("iframe").element).not.toBe(frame.element);
  });

  it("delivers the note once to the preview origin", async () => {
    const url = "https://abc.webcontainer.io";
    const wrapper = mountTest(WorkspacePreview, { props: { url, initialState: "Lisbon" }, attachTo: document.body });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    Object.defineProperty(frame, "contentWindow", { value: { parent: window } });
    expect(await previewHandshake(frame, "https://elsewhere.example")).toBeUndefined();
    expect(await previewHandshake(frame, url)).toBe("Lisbon");
    expect(await previewHandshake(frame, url)).toBeUndefined();
  });

  it("follows the page address and goes Back and Forward through the preview script", async () => {
    const wrapper = mountTest(WorkspacePreview, { props: { path: "/", url: "https://abc.webcontainer.io" }, attachTo: document.body });
    expect(wrapper.get("[aria-label='Go back']").attributes()).toHaveProperty("disabled");
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const outer = { parent: window };
    Object.defineProperty(frame, "contentWindow", { value: outer });
    const inner = { parent: outer } as unknown as Window;
    const { port1: app, port2 } = new MessageChannel();
    onTestFinished(() => app.close());
    const sent: unknown[] = [];
    app.onmessage = ({ data }) => { sent.push(data); };
    window.dispatchEvent(new MessageEvent("message", { data: { type: "vitehub:preview" }, source: window, ports: [new MessageChannel().port2] }));
    window.dispatchEvent(new MessageEvent("message", { data: { type: "vitehub:preview" }, source: inner, ports: [port2] }));
    app.postMessage({ type: "location", path: "/about?tab=2", back: true, forward: false });
    await vi.waitFor(() => expect(wrapper.get("a[aria-label='Open preview in a new tab']").attributes("href")).toBe("https://abc.webcontainer.io/about?tab=2"));
    await vi.waitFor(() => expect(wrapper.find("input").exists()).toBe(true), { timeout: 5_000 });
    expect((wrapper.get("input").element as HTMLInputElement).value).toBe("/about?tab=2");
    expect(wrapper.get("[aria-label='Go forward']").attributes()).toHaveProperty("disabled");

    await wrapper.get("[aria-label='Go back']").trigger("click");
    await wrapper.get("[aria-label='Reload preview']").trigger("click");
    await vi.waitFor(() => expect(sent).toEqual(["back", "reload"]));
    expect(wrapper.get("iframe").element).toBe(frame);
  });

  it("shows the page at a device width and keeps the choice", async () => {
    stubResizeObserver();
    const wrapper = mountTest(WorkspacePreview, { props: { url: "https://abc.webcontainer.io" } });
    const frame = wrapper.get("iframe").element;
    expect(wrapper.get("[aria-label='Desktop']").attributes("aria-pressed")).toBe("true");
    expect(wrapper.find('[data-slot="device-frame"][data-on]').exists()).toBe(false);

    await wrapper.get("[aria-label='Phone']").trigger("click");
    expect(wrapper.get('[data-slot="device-frame-page"]').attributes("style")).toContain("width: 390px");
    expect(wrapper.find("[role='toolbar']").exists()).toBe(false);
    expect(wrapper.get("iframe").element).toBe(frame);
    expect(wrapper.emitted("update:device")).toEqual([["phone"]]);
    expect(localStorage.getItem("vitehub:workspace-preview:device")).toBe("phone");
    wrapper.unmount();

    const next = mountTest(WorkspacePreview, { props: { url: "https://abc.webcontainer.io" } });
    await nextTick();
    expect(next.get("[aria-label='Phone']").attributes("aria-pressed")).toBe("true");
    await next.setProps({ device: "tablet" });
    expect(next.get('[data-slot="device-frame-page"]').attributes("style")).toContain("width: 768px");
  });

  it.each([false, true])("keeps navigation on the outer app when the child announces first: %s", async (childFirst) => {
    const wrapper = mountTest(WorkspacePreview, { props: { url: "https://abc.webcontainer.io" }, attachTo: document.body });
    const frame = wrapper.get("iframe").element as HTMLIFrameElement;
    const shell = { parent: window };
    const appWindow = { parent: shell } as unknown as Window;
    const childWindow = { parent: appWindow } as unknown as Window;
    Object.defineProperty(frame, "contentWindow", { value: shell });
    const app = new MessageChannel();
    const child = new MessageChannel();
    onTestFinished(() => {
      app.port1.close();
      child.port1.close();
    });
    const appCommands: unknown[] = [];
    const childCommands: unknown[] = [];
    app.port1.onmessage = ({ data }) => appCommands.push(data);
    child.port1.onmessage = ({ data }) => childCommands.push(data);
    const announce = (source: Window, channel: MessageChannel, path: string) => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "vitehub:preview" }, source, ports: [channel.port2] }));
      channel.port1.postMessage({ type: "location", path, back: true, forward: true });
    };
    if (childFirst) announce(childWindow, child, "/embedded");
    announce(appWindow, app, "/app");
    await vi.waitFor(() => expect(wrapper.get("a[aria-label='Open preview in a new tab']").attributes("href")).toBe("https://abc.webcontainer.io/app"));
    if (!childFirst) announce(childWindow, child, "/embedded");
    await wrapper.get("[aria-label='Reload preview']").trigger("click");
    await wrapper.get("[aria-label='Go back']").trigger("click");
    await wrapper.get("[aria-label='Go forward']").trigger("click");
    await vi.waitFor(() => expect(appCommands).toEqual(["reload", "back", "forward"]));
    expect(childCommands).toEqual([]);
    expect(wrapper.get("a[aria-label='Open preview in a new tab']").attributes("href")).toBe("https://abc.webcontainer.io/app");
  });

  it("ships a preview script that parses", () => {
    expect(() => new Function(workspacePreviewScript)).not.toThrow();
  });
});

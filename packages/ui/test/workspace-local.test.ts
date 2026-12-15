// @vitest-environment happy-dom

import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, type PropType } from "vue";
import { decodePlaygroundLink, encodePlaygroundLink, playgroundLinkLimit, readPlaygroundHash } from "../src/playground/share.ts";
import { render } from "../src/workspace/runners/render.ts";
import type { WorkspaceExample } from "../src/workspace/workspace-examples.ts";
import { Workspace, type WorkspaceSlotProps } from "../src/workspace/workspace.ts";

const ButtonStub = defineComponent({
  props: { label: { default: undefined, type: String } },
  setup: (props, { attrs, slots }) => () => h("button", { "aria-pressed": attrs["aria-pressed"], type: "button", onClick: attrs.onClick }, slots.default?.() ?? props.label),
});
type Item = { label: string, onSelect?: () => void };
const DropdownMenuStub = defineComponent({
  props: { items: { required: true, type: Array as PropType<Item[][]> } },
  setup: (props, { slots }) => () => h("div", [
    slots.default?.(),
    ...props.items.flat().map(item => h("button", { role: "menuitem", onClick: item.onSelect }, item.label)),
  ]),
});
const ModalStub = defineComponent({
  props: { open: Boolean, title: { default: undefined, type: String } },
  setup: (props, { slots }) => () => props.open ? h("div", { role: "dialog" }, [h("h2", props.title), slots.body?.({}), slots.footer?.({})]) : null,
});
const IconStub = defineComponent(() => () => h("i"));
const global = { stubs: { ViteHubButton: ButtonStub, ViteHubDropdownMenu: DropdownMenuStub, ViteHubIcon: IconStub, ViteHubModal: ModalStub, WorkspaceEditor: true, WorkspaceFileTree: true } };

const demoFiles = { "a.txt": "one", "b.txt": "two", "package.json": JSON.stringify({ scripts: { dev: "vite" } }) };
const demo: WorkspaceExample = { id: "my demo", label: "Demo", files: demoFiles };
const runner = () => render(async files => ({ html: `<p>${files["a.txt"]}</p>` }));

function viewport(width: number) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: width >= Number(/([\d.]+)rem/.exec(query)?.[1] ?? 0) * 16,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const clipboard: string[] = [];
beforeEach(() => {
  clipboard.length = 0;
  vi.stubGlobal("navigator", { clipboard: { writeText: async (text: string) => { clipboard.push(text); } } });
  history.replaceState(null, "", "/play");
  localStorage.clear();
  viewport(1440);
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const button = (wrapper: ReturnType<typeof mount>, label: string) => wrapper.findAll("button").find(item => item.text() === label);
const command = (wrapper: ReturnType<typeof mount>) => wrapper.get(".vh-workspace-local-command").text();

describe("Workspace local", () => {
  it("has no Run locally action by default", async () => {
    const wrapper = mount(Workspace, { global, props: { examples: [demo], runner: runner() } });
    await flushPromises();
    expect(button(wrapper, "Run locally")).toBeUndefined();
    wrapper.unmount();
  });

  it("opens a dialog with one command per package manager and keeps the choice", async () => {
    const wrapper = mount(Workspace, { global, props: { examples: [demo], local: true, runner: runner() } });
    await flushPromises();
    await button(wrapper, "Run locally")!.trigger("click");
    await flushPromises();
    expect(wrapper.get("h2").text()).toBe("Run locally");
    const url = "'http://localhost:3000/play?example=my%20demo'";
    expect(command(wrapper)).toBe(`pnpm create vitehub@latest my-demo --from ${url}`);
    await button(wrapper, "npm")!.trigger("click");
    expect(command(wrapper)).toBe(`npm create vitehub@latest my-demo -- --from ${url}`);
    await button(wrapper, "yarn")!.trigger("click");
    expect(command(wrapper)).toBe(`yarn create vitehub my-demo --from ${url}`);
    await button(wrapper, "bun")!.trigger("click");
    expect(command(wrapper)).toBe(`bun create vitehub my-demo --from ${url}`);
    expect(localStorage.getItem("vitehub:workspace:pm")).toBe("bun");
    await button(wrapper, "Copy command")!.trigger("click");
    await flushPromises();
    expect(clipboard).toEqual([command(wrapper)]);
    wrapper.unmount();
  });

  it("puts the edits in the link, and the link decodes to the edited files", async () => {
    const box: { context?: WorkspaceSlotProps } = {};
    const wrapper = mount(Workspace, {
      global,
      props: { examples: [demo], local: true, runner: runner() },
      slots: { "bar-lead": (props: WorkspaceSlotProps) => { box.context = props; return []; } },
    });
    await flushPromises();
    await box.context!.setFile("a.txt", "edited");
    await flushPromises();
    await button(wrapper, "Run locally")!.trigger("click");
    await flushPromises();
    expect(wrapper.get(".vh-workspace-local-note").text()).toBe("Includes 1 edited file.");
    await vi.waitFor(() => expect(command(wrapper)).toContain("#code="));
    const url = /'([^']+)'/.exec(command(wrapper))![1]!;
    const code = readPlaygroundHash(new URL(url).hash)!;
    expect(await decodePlaygroundLink(code, [{ files: demoFiles, id: demo.id }])).toEqual({ files: { ...demoFiles, "a.txt": "edited" }, template: "my demo" });
    wrapper.unmount();
  });

  it("offers a zip when the edits do not fit in a link", async () => {
    const box: { context?: WorkspaceSlotProps } = {};
    const wrapper = mount(Workspace, {
      global,
      props: { examples: [demo], local: true, name: "vh", runner: runner() },
      slots: { "bar-lead": (props: WorkspaceSlotProps) => { box.context = props; return []; } },
    });
    await flushPromises();
    const noise = Array.from({ length: 4000 }, (_, index) => (index * 2654435761 % 4294967296).toString(36)).join("");
    await box.context!.setFile("a.txt", noise);
    await box.context!.setFile("b.txt", noise.split("").reverse().join(""));
    await flushPromises();
    await button(wrapper, "Run locally")!.trigger("click");
    await flushPromises();
    expect(noise.length).toBeGreaterThan(playgroundLinkLimit);
    await vi.waitFor(() => expect(command(wrapper)).not.toBe(""));
    expect(command(wrapper)).toBe("pnpm create vitehub@latest my-demo --from './vh-my demo.zip'");
    expect(wrapper.get(".vh-workspace-local-note").text()).toContain("exceed the 16 KB link limit");
    expect(button(wrapper, "Download zip")).toBeDefined();
    wrapper.unmount();
  });

  it("includes the restored share edits in the command on the phone card", async () => {
    viewport(400);
    const files = { ...demoFiles, "a.txt": "shared edit" };
    const code = await encodePlaygroundLink({ files, template: demo.id }, demoFiles);
    history.replaceState(null, "", `/play#code=${code}`);
    const wrapper = mount(Workspace, {
      global,
      props: { examples: [{ ...demo, id: "first", label: "First" }, demo], local: true, runner: { ...runner(), desktop: true } },
      slots: { intro: ({ example }: { example: WorkspaceExample }) => h("h1", example.label) },
    });
    await flushPromises();
    await button(wrapper, "Run locally")!.trigger("click");
    await vi.waitFor(() => expect(command(wrapper)).toContain("#code="));
    const url = /'([^']+)'/.exec(command(wrapper))![1]!;
    const restored = await decodePlaygroundLink(readPlaygroundHash(new URL(url).hash)!, [{ files: demoFiles, id: demo.id }]);
    expect(restored).toEqual({ files, template: demo.id });
    expect(wrapper.get("h1").text()).toBe(demo.label);
    wrapper.unmount();
  });

  it.each([undefined, '{"scripts":{}}'])("does not offer Run locally without a dev script (%s)", async (manifest) => {
    const files = { "index.html": "<h1>Demo</h1>", ...manifest === undefined ? {} : { "package.json": manifest } };
    const wrapper = mount(Workspace, { global, props: { examples: [{ ...demo, files }], local: true, runner: runner() } });
    await flushPromises();
    expect(button(wrapper, "Run locally")).toBeUndefined();
    wrapper.unmount();
  });
});

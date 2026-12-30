// @vitest-environment happy-dom

import { flushPromises } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { h } from "vue";
import { decodePlaygroundLink, encodePlaygroundLink, playgroundLinkLimit, readPlaygroundHash } from "../src/playground/share.ts";
import { render } from "../src/workspace/runners/render.ts";
import type { WorkspaceExample } from "../src/workspace/workspace-examples.ts";
import { Workspace } from "../src/workspace/workspace.ts";
import { mountTest, stubGlobalValue, stubViewport, useBodyCleanup } from "./support/dom.ts";
import { captureWorkspaceSlot, workspaceGlobal } from "./support/stubs.ts";

const global = workspaceGlobal({ ViteHubTabs: undefined });

const demoFiles = { "a.txt": "one", "b.txt": "two", "package.json": JSON.stringify({ scripts: { dev: "vite" } }) };
const demo: WorkspaceExample = { id: "my demo", label: "Demo", files: demoFiles };
const runner = () => render(async files => ({ html: `<p>${files["a.txt"]}</p>` }));

const clipboard: string[] = [];
beforeEach(() => {
  clipboard.length = 0;
  stubGlobalValue("navigator", { clipboard: { writeText: async (text: string) => { clipboard.push(text); } } });
  history.replaceState(null, "", "/play");
  localStorage.clear();
  stubViewport(1440);
  useBodyCleanup();
});

const button = (wrapper: ReturnType<typeof mountTest>, label: string) => wrapper.findAll("button").find(item => item.text() === label);
const command = (wrapper: ReturnType<typeof mountTest>) => wrapper.get(".vh-workspace-local-command").text();

describe("Workspace local", () => {
  it("has no Run locally action by default", async () => {
    const wrapper = mountTest(Workspace, { global, props: { examples: [demo], runner: runner() } });
    await flushPromises();
    expect(button(wrapper, "Run locally")).toBeUndefined();
  });

  it("opens a dialog with one command per package manager and keeps the choice", async () => {
    const wrapper = mountTest(Workspace, { global, props: { examples: [demo], local: true, runner: runner() } });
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
  });

  it("puts the edits in the link, and the link decodes to the edited files", async () => {
    const { box, slot } = captureWorkspaceSlot();
    const wrapper = mountTest(Workspace, {
      global,
      props: { examples: [demo], local: true, runner: runner() },
      slots: { "bar-lead": slot },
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
  });

  it("offers a zip when the edits do not fit in a link", async () => {
    const { box, slot } = captureWorkspaceSlot();
    const wrapper = mountTest(Workspace, {
      global,
      props: { examples: [demo], local: true, name: "vh", runner: runner() },
      slots: { "bar-lead": slot },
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
  });

  it("includes the restored share edits in the command on the phone card", async () => {
    stubViewport(400);
    const files = { ...demoFiles, "a.txt": "shared edit" };
    const code = await encodePlaygroundLink({ files, template: demo.id }, demoFiles);
    history.replaceState(null, "", `/play#code=${code}`);
    const wrapper = mountTest(Workspace, {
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
  });

  it.each([undefined, '{"scripts":{}}'])("does not offer Run locally without a dev script (%s)", async (manifest) => {
    const files = { "index.html": "<h1>Demo</h1>", ...manifest === undefined ? {} : { "package.json": manifest } };
    const wrapper = mountTest(Workspace, { global, props: { examples: [{ ...demo, files }], local: true, runner: runner() } });
    await flushPromises();
    expect(button(wrapper, "Run locally")).toBeUndefined();
  });
});

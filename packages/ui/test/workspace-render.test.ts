// @vitest-environment happy-dom

import { flushPromises } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "../src/workspace/runners/render.ts";
import type { WorkspaceExample } from "../src/workspace/workspace-examples.ts";
import { WorkspaceEditorHead } from "../src/workspace/workspace-editor-head.ts";
import { Workspace } from "../src/workspace/workspace.ts";
import { fakeTimers, mountTest, stubViewport, useBodyCleanup } from "./support/dom.ts";
import { captureWorkspaceSlot, workspaceGlobal } from "./support/stubs.ts";

const global = workspaceGlobal();

const plurals: WorkspaceExample = { id: "plurals", label: "Plurals", files: { "messages.json": "{\"one\":\"1 item\"}" } };
const fallbacks: WorkspaceExample = { id: "fallbacks", label: "Fallbacks", files: { "messages.json": "{\"fallback\":\"en\"}" } };

beforeEach(() => {
  history.replaceState(null, "", "/render");
  stubViewport(1440);
  useBodyCleanup();
});

describe("Workspace with render()", () => {
  it("renders the files into a sandboxed frame, with the issues in their own tab", async () => {
    const fn = vi.fn(async (files: Record<string, string>) => ({
      html: `<p>${files["messages.json"]}</p>`,
      issues: [{ message: "The file has one key.", line: 1 }],
    }));
    const wrapper = mountTest(Workspace, { global, props: { examples: [plurals, fallbacks], runner: render(fn, { document: html => `<main>${html}</main>` }) } });
    await flushPromises();
    expect(fn).toHaveBeenCalledWith(plurals.files, { example: plurals });
    const frame = wrapper.get("iframe.vh-workspace-frame");
    expect(frame.attributes("sandbox")).toBe("allow-scripts allow-popups");
    expect(frame.attributes("srcdoc")).toContain("<main><p>{\"one\":\"1 item\"}</p>");
    expect(frame.attributes("srcdoc")).toContain("vhWorkspaceScroll");
    expect(wrapper.findAll("[role='tab']").map(tab => tab.text())).toEqual(["Output", "Issues 1"]);
    expect(wrapper.get("[data-tab='issues']").text()).toContain("The file has one key.");
    expect(wrapper.get(".vh-workspace-run-state").text()).toBe("1 issue");
    expect(wrapper.find("[aria-label='More actions']").exists()).toBe(true);
    expect(wrapper.get("[data-item='Copy link']").text()).toBe("Copy link");
  });

  it("renders 200 ms after the last edit, and drops a result for older files", async () => {
    const resolvers: ((html: string) => void)[] = [];
    const fn = vi.fn((_files: Record<string, string>) => new Promise<{ html: string }>((resolve) => {
      resolvers.push(html => resolve({ html }));
    }));
    const { box, slot } = captureWorkspaceSlot();
    const wrapper = mountTest(Workspace, { global, props: { examples: [plurals], runner: render(fn) }, slots: { "bar-lead": slot } });
    await flushPromises();
    expect(fn).toHaveBeenCalledTimes(1);
    fakeTimers();
    await box.context!.setFile("messages.json", "a");
    await box.context!.setFile("messages.json", "ab");
    vi.advanceTimersByTime(199);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith({ "messages.json": "ab" }, { example: plurals });
    resolvers[1]!("new");
    await flushPromises();
    resolvers[0]!("old");
    await flushPromises();
    expect(wrapper.get("iframe").attributes("srcdoc")).toContain("<body>new");
    expect(box.context!.edited).toEqual(["messages.json"]);
  });

  it("shows a thrown error as an issue", async () => {
    const wrapper = mountTest(Workspace, { global, props: { examples: [plurals], runner: render(async () => { throw new Error("Unexpected token"); }) } });
    await flushPromises();
    expect(wrapper.get("[data-tab='issues']").text()).toContain("Unexpected token");
    expect(wrapper.get(".vh-workspace-run-state").text()).toBe("1 issue");
  });

  it("opens another example in place and runs on a phone", async () => {
    stubViewport(390);
    const fn = vi.fn(async (files: Record<string, string>) => ({ html: files["messages.json"]! }));
    const wrapper = mountTest(Workspace, { global, props: { examples: [plurals, fallbacks], runner: render(fn) } });
    await flushPromises();
    expect(wrapper.find(".vh-workspace-gate").exists()).toBe(false);
    await wrapper.get("[data-item='Fallbacks']").trigger("click");
    await flushPromises();
    expect(fn).toHaveBeenLastCalledWith(fallbacks.files, { example: fallbacks });
    expect(wrapper.emitted("update:example")).toEqual([["fallbacks"]]);
    expect(wrapper.get("iframe").attributes("srcdoc")).toContain("fallback");
  });

  it("locks read-only files, gives the assets to the function, and opens the file of an issue", async () => {
    const pixel = new Uint8Array([0x89, 0x50, 0x00, 0xff]);
    const page: WorkspaceExample = {
      id: "page",
      label: "Page",
      files: { "index.html": "<p>Hi</p>", "footer.html": "<footer>Fixed</footer>" },
      open: "index.html",
      readonly: ["footer.html"],
      assets: { "pixel.bin": pixel },
    };
    const seen: Uint8Array[] = [];
    const fn = vi.fn(async (files: Record<string, string>, { example }: { example: WorkspaceExample }) => {
      seen.push(example.assets!["pixel.bin"]!);
      return { html: files["index.html"]!, issues: [{ message: "Fix the footer.", file: "footer.html", line: 1 }, { message: "Gone.", file: "missing.html" }] };
    });
    const { box, slot } = captureWorkspaceSlot();
    const wrapper = mountTest(Workspace, { global, props: { examples: [page], runner: render(fn) }, slots: { "bar-lead": slot } });
    await flushPromises();
    expect(seen[0]).toBe(pixel);
    expect([...seen[0]!]).toEqual([0x89, 0x50, 0x00, 0xff]);
    expect(Object.keys(box.context!.files)).toEqual(["index.html", "footer.html"]);
    const editor = () => wrapper.findComponent({ name: "WorkspaceEditor" });
    const head = () => wrapper.findComponent(WorkspaceEditorHead);
    expect(head().props("path")).toBe("index.html");
    expect(editor().props("readonly")).toBe(false);

    const [footer, missing] = wrapper.get("[data-tab='issues']").findAll("button.vh-ws-issue-file");
    expect(footer!.text()).toBe("footer.html:1");
    await missing!.trigger("click");
    expect(head().props("path")).toBe("index.html");
    await footer!.trigger("click");
    expect(head().props("path")).toBe("footer.html");
    expect(head().props("readonly")).toBe(true);
    expect(editor().props("readonly")).toBe(true);

    await box.context!.setFile("footer.html", "<footer>Changed</footer>");
    expect(box.context!.files["footer.html"]).toBe("<footer>Changed</footer>");
    expect(box.context!.edited).toEqual(["footer.html"]);
  });
});

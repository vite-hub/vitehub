// @vitest-environment happy-dom

import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createViteHubUI } from "../src/config.ts";
import { PierreFileTree } from "../src/file-tree.ts";
import { createCodeEditor } from "../src/workspace/codemirror.ts";
import { WorkspaceEditor } from "../src/workspace/workspace-editor.ts";
import { WorkspaceEditorHead } from "../src/workspace/workspace-editor-head.ts";
import { WorkspaceFileTree } from "../src/workspace/workspace-file-tree.ts";
import { WorkspaceStatus, workspaceLanguage } from "../src/workspace/workspace-status.ts";
import { mountTest } from "./support/dom.ts";

const global = { plugins: [createViteHubUI()] };

function pressAltZ(target: Element, key = "z", code = "KeyZ") {
  const event = new KeyboardEvent("keydown", { altKey: true, bubbles: true, cancelable: true, code, key, keyCode: 90 });
  target.dispatchEvent(event);
  return event;
}

describe("line wrapping", () => {
  it("wraps through a compartment and asks for the other state on Alt+Z", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const onToggleWrap = vi.fn();
    const editor = createCodeEditor({ doc: "const a = 1", onChange: () => {}, onCursor: () => {}, onToggleWrap, parent, path: "a.ts", readonly: false, wrap: true });
    onTestFinished(() => {
      editor.destroy();
      parent.remove();
    });
    const content = parent.querySelector(".cm-content")!;
    expect(content.classList.contains("cm-lineWrapping")).toBe(true);
    editor.setWrap(false);
    expect(content.classList.contains("cm-lineWrapping")).toBe(false);

    pressAltZ(content);
    expect(onToggleWrap).toHaveBeenCalledTimes(1);
    expect(content.classList.contains("cm-lineWrapping")).toBe(false);

    expect(pressAltZ(content, "Ω").defaultPrevented).toBe(true);
    expect(onToggleWrap).toHaveBeenCalledTimes(2);
    expect(pressAltZ(content, "‹").defaultPrevented).toBe(false);
    expect(onToggleWrap).toHaveBeenCalledTimes(2);
    pressAltZ(content, "w");
    pressAltZ(content, "z", "KeyW");
    expect(onToggleWrap).toHaveBeenCalledTimes(3);
  });

  it("skips duplicate setDoc echoes while still applying external programmatic updates", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const editor = createCodeEditor({ doc: "const a = 1", onChange: () => {}, onCursor: () => {}, onToggleWrap: () => {}, parent, path: "a.ts", readonly: false, wrap: false });
    onTestFinished(() => {
      editor.destroy();
      parent.remove();
    });
    const content = parent.querySelector(".cm-content")!;
    expect(content.textContent).toBe("const a = 1");

    editor.setDoc("const a = 1", "a.ts");
    expect(content.textContent).toBe("const a = 1");

    editor.setDoc("const a = 2", "a.ts");
    expect(content.textContent).toBe("const a = 2");

    editor.setDoc("const b = 3", "b.ts");
    expect(content.textContent).toBe("const b = 3");

    editor.setDoc("const b = 4", "b.ts");
    expect(content.textContent).toBe("const b = 4");
  });

  it("toggles WorkspaceEditor with Alt+Z and follows v-model:wrap", async () => {
    const wrapper = mountTest(WorkspaceEditor, {
      attachTo: document.body,
      props: { modelValue: "const a = 1", path: "a.ts", wrap: false, "onUpdate:wrap": (wrap: boolean) => wrapper.setProps({ wrap }) },
    });
    await vi.waitFor(() => expect(wrapper.find(".cm-content").exists()).toBe(true));
    const content = () => wrapper.get(".cm-content").element;
    expect(content().classList.contains("cm-lineWrapping")).toBe(false);

    pressAltZ(content());
    await flushPromises();
    expect(wrapper.emitted("update:wrap")).toEqual([[true]]);
    expect(wrapper.attributes("data-wrap")).toBe("");
    expect(content().classList.contains("cm-lineWrapping")).toBe(true);

    await wrapper.setProps({ wrap: false });
    expect(wrapper.attributes("data-wrap")).toBeUndefined();
    expect(content().classList.contains("cm-lineWrapping")).toBe(false);
  });

  it("toggles from the button of WorkspaceEditorHead", async () => {
    const wrapper = mount(WorkspaceEditorHead, { global, props: { path: "a.ts", wrap: false } });
    const button = wrapper.get(".vh-ws-wrap-button");
    expect(button.attributes("aria-pressed")).toBe("false");
    expect(button.attributes("aria-keyshortcuts")).toBe("Alt+Z");

    await button.trigger("click");
    expect(wrapper.emitted("update:wrap")).toEqual([[true]]);
    await wrapper.setProps({ wrap: true });
    expect(wrapper.get(".vh-ws-wrap-button").attributes("aria-pressed")).toBe("true");
    await wrapper.get(".vh-ws-wrap-button").trigger("click");
    expect(wrapper.emitted("update:wrap")).toEqual([[true], [false]]);
  });
});

describe("WorkspaceEditorHead", () => {
  it("shows the folders, then the icon and the name of the file", () => {
    const wrapper = mount(WorkspaceEditorHead, { global, props: { path: "src/components/Greeting.vue" } });
    const breadcrumb = wrapper.get(".vh-ws-breadcrumb");
    expect(breadcrumb.attributes("title")).toBe("src/components/Greeting.vue");
    expect(breadcrumb.findAll(":scope > span").map(folder => folder.text())).toEqual(["src", "components"]);
    expect(breadcrumb.findAll(".vh-ws-breadcrumb-separator")).toHaveLength(2);
    expect(breadcrumb.get(".vh-ws-file-icon").attributes("data-file-type")).toBe("vue");
    expect(breadcrumb.get("b").text()).toBe("Greeting.vue");
  });

  it("shows a file at the root without folders", () => {
    const wrapper = mount(WorkspaceEditorHead, { global, props: { path: "name-tagger.model.ts" } });
    expect(wrapper.findAll(".vh-ws-breadcrumb > span")).toHaveLength(0);
    expect(wrapper.get(".vh-ws-breadcrumb .vh-ws-file-icon").attributes("data-file-type")).toBe("ts");
    expect(wrapper.get(".vh-ws-breadcrumb b").text()).toBe("name-tagger.model.ts");
  });

  it.each(["src/style.css", "index.html"])("centers the 12px logo for %s in the breadcrumb", path => {
    const wrapper = mount(WorkspaceEditorHead, { global, props: { path } });
    const logo = wrapper.get(".vh-ws-breadcrumb .vh-ws-file-icon > svg");
    expect(logo.attributes()).toMatchObject({ height: "12", width: "12", x: "2", y: "2" });
    expect(logo.find("path").exists()).toBe(true);
  });

  it("draws the muted dot for an extension that is a name of Object.prototype", () => {
    const wrapper = mount(WorkspaceEditorHead, { global, props: { path: "notes.constructor" } });
    expect(wrapper.get(".vh-ws-breadcrumb .vh-ws-file-icon").html()).toContain("·");
    expect(wrapper.get(".vh-ws-breadcrumb b").text()).toBe("notes.constructor");
  });

  it("shows Read-only only for a locked file", async () => {
    const wrapper = mount(WorkspaceEditorHead, { global, props: { path: "footer.html" } });
    expect(wrapper.find(".vh-ws-readonly").exists()).toBe(false);
    await wrapper.setProps({ readonly: true });
    expect(wrapper.get(".vh-ws-readonly").text()).toBe("Read-only");
  });
});

describe("WorkspaceFileTree", () => {
  const paths = ["data/dev.jsonl", "data/train.jsonl", "name-tagger.model.ts"];
  const editedRows = (wrapper: ReturnType<typeof mount>) => [...wrapper.get("file-tree-container").element.shadowRoot!
    .querySelectorAll<HTMLElement>("[data-item-git-status='modified']")].map(row => row.dataset.itemPath);

  it("keeps the tree when only file contents change and resets it for a rename", async () => {
    const wrapper = mountTest(WorkspaceFileTree, { props: { paths } });
    const model = wrapper.getComponent(PierreFileTree).props("model")!;
    const reset = vi.spyOn(model, "resetPaths");

    await wrapper.setProps({ edited: ["data/dev.jsonl"], paths: [...paths] });
    expect(reset).not.toHaveBeenCalled();

    await wrapper.setProps({ paths: ["data/test.jsonl", "data/train.jsonl", "name-tagger.model.ts"] });
    expect(reset).toHaveBeenCalledOnce();
    expect(model.getItem("data/test.jsonl")).toBeTruthy();
    expect(model.getItem("data/dev.jsonl")).toBeFalsy();
  });

  it("draws a dot on each edited file, from a list or a set", async () => {
    const wrapper = mountTest(WorkspaceFileTree, { attachTo: document.body, props: { edited: ["data/train.jsonl"], paths } });
    await vi.waitFor(() => expect(editedRows(wrapper)).toEqual(["data/train.jsonl"]));

    await wrapper.setProps({ edited: new Set(["name-tagger.model.ts", "data/dev.jsonl"]) });
    await vi.waitFor(() => expect(editedRows(wrapper).sort()).toEqual(["data/dev.jsonl", "name-tagger.model.ts"]));

    await wrapper.setProps({ edited: [] });
    await vi.waitFor(() => expect(editedRows(wrapper)).toEqual([]));
  });

  it("gives each file type its icon", async () => {
    const wrapper = mountTest(WorkspaceFileTree, { attachTo: document.body, props: { paths: ["a.ts", "b.vue", "c.json", "d.bin", "style.css", "index.html"] } });
    const root = wrapper.get("file-tree-container").element.shadowRoot!;
    const icon = (path: string) => root.querySelector(`[data-item-path='${path}'] [data-item-section='icon'] use`)?.getAttribute("href");
    await vi.waitFor(() => expect(icon("a.ts")).toBe("#vh-ws-file-ts"));
    expect(icon("b.vue")).toBe("#vh-ws-file-vue");
    expect(icon("c.json")).toBe("#vh-ws-file-json");
    expect(icon("style.css")).toBe("#vh-ws-file-css");
    expect(icon("index.html")).toBe("#vh-ws-file-html");
    expect(icon("d.bin")).toBe("#vh-ws-file-other");
  });
});

describe("WorkspaceStatus", () => {
  it("shows the cursor, the language and the indentation", async () => {
    const wrapper = mount(WorkspaceStatus, { props: { cursor: { column: 7, line: 12 }, path: "name-tagger.model.ts" } });
    const items = () => wrapper.findAll(".vh-ws-status-items > span").map(item => item.text());
    expect(items()).toEqual(["Ln 12, Col 7Line 12, column 7", "TypeScript", "Spaces: 2"]);
    expect(wrapper.get(".vh-ws-status-cursor [aria-hidden=true]").text()).toBe("Ln 12, Col 7");
    expect(wrapper.get(".vh-ws-status-cursor .vh-ws-sr-only").text()).toBe("Line 12, column 7");
    expect(wrapper.text()).not.toContain("Wrap");

    await wrapper.setProps({ indent: "tab", language: "Vue SFC" });
    expect(items()).toEqual(["Ln 12, Col 7Line 12, column 7", "Vue SFC", "Tabs"]);
  });

  it("follows the cursor of WorkspaceEditor", async () => {
    const wrapper = mountTest(WorkspaceEditor, { attachTo: document.body, props: { modelValue: "one\ntwo", path: "a.ts" } });
    await vi.waitFor(() => expect(wrapper.find(".cm-content").exists()).toBe(true));
    await wrapper.setProps({ modelValue: "first\nsecond line", path: "b.ts" });
    expect(wrapper.emitted("cursor")?.at(-1)).toEqual([{ column: 1, line: 1 }]);
  });

  it("names the language from the extension", () => {
    expect(workspaceLanguage("src/pages/index.astro")).toBe("Astro");
    expect(workspaceLanguage("Greeting.vue")).toBe("Vue");
    expect(workspaceLanguage("data/train.jsonl")).toBe("JSON Lines");
    expect(workspaceLanguage("App.TSX")).toBe("TypeScript JSX");
    expect(workspaceLanguage("Dockerfile")).toBe("Plain Text");
    expect(workspaceLanguage(".env")).toBe("Plain Text");
    expect(workspaceLanguage("notes.constructor")).toBe("Plain Text");
    expect(workspaceLanguage("a.toString")).toBe("Plain Text");
  });
});

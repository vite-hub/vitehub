// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { defineComponent, h, ref } from "vue";
import { DocumentEditor } from "../src/components/document-editor.ts";
import { MarkdownEditor } from "../src/markdown-editor.ts";

const Stub = defineComponent({ props: { editor: Object, items: Array, layout: String }, setup: () => () => null });
const global = { stubs: { EditorDragHandle: Stub, EditorSuggestionMenu: Stub, EditorToolbar: Stub } };

it("puts the header, the actions and the properties above the editor", async () => {
  const wrapper = mount(DocumentEditor, {
    attachTo: document.body,
    global,
    props: { modelValue: "Hello\n", title: "Release notes" },
    slots: {
      actions: () => h("button", { type: "button" }, "Publish"),
      properties: () => h("div", "Author"),
      default: () => h(MarkdownEditor, { modelValue: "Hello\n" }),
    },
  });
  await vi.waitFor(() => expect(wrapper.find(".ProseMirror").exists()).toBe(true));

  expect(wrapper.attributes("data-slot")).toBe("document-editor");
  expect(wrapper.get("h1").text()).toBe("Release notes");
  expect(wrapper.get("[data-slot='document-header-actions']").text()).toBe("Publish");
  expect(wrapper.get("[data-slot='document-header-primary']").text()).toBe("Author");
  expect(wrapper.find("[data-slot='document-header-toggle']").exists()).toBe(false);
  expect(wrapper.find("[data-slot='document-editor-toolbar']").exists()).toBe(false);
  expect(wrapper.get(".ProseMirror").text()).toBe("Hello");
  wrapper.unmount();
});

it("switches to the Markdown source and keeps the edits", async () => {
  const Page = defineComponent({
    setup() {
      const markdown = ref("Hello\n");
      return () => h(DocumentEditor, { "modelValue": markdown.value, "onUpdate:modelValue": (value: string) => { markdown.value = value; }, "sourceToggle": true }, {
        default: () => h(MarkdownEditor, { "modelValue": markdown.value, "onUpdate:modelValue": (value: unknown) => { markdown.value = String(value); } }),
      });
    },
  });
  const page = mount(Page, { attachTo: document.body, global });
  const wrapper = page.findComponent(DocumentEditor);
  await vi.waitFor(() => expect(wrapper.find(".ProseMirror").exists()).toBe(true));
  expect(wrapper.find("[data-slot='document-header']").exists()).toBe(false);

  expect(wrapper.find("[data-slot='document-editor-mode'] [data-slot='segmented-control']").exists()).toBe(true);
  const items = wrapper.findAll("[data-slot='segmented-control-item']");
  expect(items.map(item => item.text())).toEqual(["Visual", "Markdown"]);
  await items[1]!.trigger("click");
  await flushPromises();

  expect(wrapper.attributes("data-mode")).toBe("source");
  expect(wrapper.emitted("update:mode")).toEqual([["source"]]);
  expect(wrapper.find(".ProseMirror").exists()).toBe(false);
  const source = wrapper.get<HTMLTextAreaElement>("[data-slot='document-editor-source']");
  expect(source.element.value).toBe("Hello\n");

  await source.setValue("# Changed\n");
  expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["# Changed\n"]);

  await wrapper.findAll("[data-slot='segmented-control-item']")[0]!.trigger("click");
  await vi.waitFor(() => expect(wrapper.find(".ProseMirror h1").exists()).toBe(true));
  expect(wrapper.get(".ProseMirror h1").text()).toBe("Changed");
  page.unmount();
});

it("lets the app render the editor, the source and the body", async () => {
  const wrapper = mount(DocumentEditor, {
    props: { mode: "source", modelValue: "Hello\n" },
    slots: { default: () => h("div", "own editor"), source: () => h("pre", "whole file") },
  });
  expect(wrapper.get("[data-slot='document-editor-body']").text()).toBe("whole file");
  await wrapper.setProps({ mode: "rich" });
  expect(wrapper.get("[data-slot='document-editor-body']").text()).toBe("own editor");
  wrapper.unmount();

  const custom = mount(DocumentEditor, { slots: { body: ({ mode }: { mode: string }) => h("p", `own ${mode} editor`) } });
  expect(custom.get("[data-slot='document-editor-body']").text()).toBe("own rich editor");
  custom.unmount();
});

it("opens the more properties from outside and reports the toggle", async () => {
  const wrapper = mount(DocumentEditor, {
    props: { title: "Release notes", expanded: true },
    slots: { more: () => h("div", "Slug") },
  });
  expect(wrapper.get("[data-slot='document-header']").attributes("data-expanded")).toBe("");
  await wrapper.get("[data-slot='document-header-toggle']").trigger("click");
  expect(wrapper.emitted("update:expanded")).toEqual([[false]]);
  wrapper.unmount();
});

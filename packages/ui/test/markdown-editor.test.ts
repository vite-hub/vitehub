// @vitest-environment happy-dom

import { flushPromises } from "@vue/test-utils";
import { uploadKey } from "comark-ui/editor";
import { defineComponent, h, inject, ref, shallowRef, type ComputedRef } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor, EditorContent } from "@tiptap/vue-3";
import StarterKit from "@tiptap/starter-kit";
import { blobUpload, MarkdownEditor } from "../src/markdown-editor.ts";
import { EditorDragHandle, EditorSuggestionMenu, EditorToolbar, editorHandlersKey, useMarkdownEditor, type EditorHandlers } from "../src/editor.ts";
import { mountTest, stubGlobalValue, useBodyCleanup } from "./support/dom.ts";
import { createTestEditor, editorGlobal } from "./support/stubs.ts";

interface Handler { execute: (editor: Editor) => { run: () => unknown }, isDisabled?: () => boolean }
interface Item { kind?: string, label?: string }

const seen: { items?: Item[], handlers?: ComputedRef<Record<string, Handler>> } = {};
const SuggestionMenu = defineComponent({
  props: { editor: Object, items: Array },
  setup(props) {
    seen.handlers = inject("editorHandlers");
    return () => {
      seen.items = props.items as Item[];
      return h("div", { "data-menu": "" });
    };
  },
});
const global = editorGlobal({ EditorSuggestionMenu: SuggestionMenu });

async function mounted(props: Record<string, unknown>, bound = true) {
  useBodyCleanup();
  const wrapper = mountTest(MarkdownEditor, { attachTo: document.body, global, props: bound ? { modelValue: "Hello\n", ...props } : props });
  await vi.waitFor(() => expect(wrapper.find(".ProseMirror").exists()).toBe(true));
  await flushPromises();
  return wrapper;
}

const png = new File([new Uint8Array([1])], "shot.png", { type: "image/png" });

function pickFile(file: File) {
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    const element = create(tag);
    if (tag === "input") {
      Object.defineProperty(element, "files", { value: [file] });
      element.click = () => element.dispatchEvent(new Event("change"));
    }
    return element;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("renders icons on toolbar actions and menu triggers alongside formatting toggles", async () => {
  const editor = createTestEditor({ extensions: [StarterKit] });
  const link = vi.fn();
  const toolbar = mountTest(EditorToolbar, {
    props: {
      editor,
      items: [
        { "aria-label": "Bold", icon: "i-lucide-bold", kind: "mark", mark: "bold" },
        { "aria-label": "Link", icon: "i-lucide-link", onClick: link },
        { "aria-label": "Blocks", icon: "i-lucide-type", items: [{ label: "Text", kind: "paragraph" }] },
      ],
    },
  });
  for (const label of ["Bold", "Link", "Blocks"]) expect(toolbar.find(`[aria-label="${label}"] svg`).exists()).toBe(true);
  await toolbar.get('[aria-label="Link"]').trigger("click");
  expect(link).toHaveBeenCalledOnce();
});

it("avoids evaluating closed dropdown menu entries on every transaction", async () => {
  const editor = createTestEditor({ extensions: [StarterKit], content: "<p>Hello</p>" });
  const firstCan = vi.fn(() => true);
  const secondCan = vi.fn(() => true);
  const customHandlers = ref<EditorHandlers>({
    first: { canExecute: firstCan, execute: instance => instance.chain(), isActive: () => true },
    second: { canExecute: secondCan, execute: instance => instance.chain(), isActive: () => false },
  });
  mountTest(EditorToolbar, {
    global: { provide: { [editorHandlersKey]: customHandlers } },
    props: {
      editor,
      items: [
        {
          "aria-label": "Blocks",
          icon: "i-lucide-type",
          tooltip: { text: "Blocks" },
          items: [
            { label: "First", kind: "first" },
            { label: "Second", kind: "second" },
          ],
        },
      ],
    },
  });
  await flushPromises();
  expect(firstCan).toHaveBeenCalledTimes(1);
  expect(secondCan).not.toHaveBeenCalled();
});

it("skips bubble toolbar handler checks while hidden and renders controls when shown", async () => {
  useBodyCleanup();
  const editor = createTestEditor({ extensions: [StarterKit], content: "<p>Hello world</p>" });
  const isActive = vi.fn(() => false);
  const canExecute = vi.fn(() => true);
  const customHandlers = ref<EditorHandlers>({
    bold: { canExecute, execute: instance => instance.chain(), isActive },
  });
  let showMenu: (() => void) | undefined;
  let hideMenu: (() => void) | undefined;
  mountTest(EditorToolbar, {
    attachTo: document.body,
    global: { provide: { [editorHandlersKey]: customHandlers } },
    props: {
      editor,
      items: [{ "aria-label": "Bold", icon: "i-lucide-bold", kind: "bold" }],
      layout: "bubble",
      options: {
        onShow: () => { showMenu?.(); },
        onHide: () => { hideMenu?.(); },
      },
      shouldShow: ({ state }) => !state.selection.empty,
      updateDelay: 0,
    },
  });
  await flushPromises();
  editor.commands.insertContent(" typing");
  await flushPromises();
  expect(isActive).not.toHaveBeenCalled();
  expect(canExecute).not.toHaveBeenCalled();

  const shown = new Promise<void>(resolve => { showMenu = resolve; });
  editor.commands.setTextSelection({ from: 1, to: 6 });
  await shown;
  await flushPromises();
  expect(isActive).toHaveBeenCalled();
  expect(canExecute).toHaveBeenCalled();

  const callsWhileVisible = canExecute.mock.calls.length;
  const hidden = new Promise<void>(resolve => { hideMenu = resolve; });
  editor.commands.setTextSelection(1);
  await hidden;
  await flushPromises();
  editor.commands.insertContent(" more");
  await flushPromises();
  expect(canExecute.mock.calls.length).toBe(callsWhileVisible);
});

it("filters ASCII and accented suggestion items accurately", async () => {
  const editor = createTestEditor({ extensions: [StarterKit], content: "<p></p>" });
  let onQueryChange: ((q: string) => void) | undefined;
  const TriggerMenuStub = defineComponent({
    props: { onQueryChange: Function },
    setup(stubProps, { slots }) {
      onQueryChange = query => stubProps.onQueryChange?.(query);
      return () => h("div", slots.default?.());
    },
  });
  const Pass = defineComponent({ setup: (_, { slots }) => () => h("div", slots.default?.()) });
  const ItemStub = defineComponent({
    props: { label: String },
    setup: stubProps => () => h("span", { "data-item": stubProps.label }),
  });
  const wrapper = mountTest(EditorSuggestionMenu, {
    global: {
      stubs: {
        TriggerMenu: TriggerMenuStub,
        TriggerMenuContent: Pass,
        TriggerMenuGroup: Pass,
        TriggerMenuItem: ItemStub,
        TriggerMenuList: Pass,
        TriggerMenuStatus: Pass,
      },
    },
    props: {
      editor,
      items: [
        { kind: "paragraph", label: "Image" },
        { kind: "paragraph", label: "Résumé" },
        { kind: "paragraph", label: "Café note" },
        { kind: "paragraph", label: "Callout box" },
        { kind: "paragraph", label: "Code block" },
      ],
    },
  });
  const search = new Intl.Collator(undefined, { sensitivity: "base", usage: "search" });
  onQueryChange?.("image");
  await flushPromises();
  expect(wrapper.findAll("[data-item]").map(node => node.attributes("data-item"))).toEqual(search.compare("Image", "image") === 0 ? ["Image"] : []);

  onQueryChange?.("cafe");
  await flushPromises();
  expect(wrapper.findAll("[data-item]").map(node => node.attributes("data-item"))).toEqual(["Café note"]);

  onQueryChange?.("codeblock");
  await flushPromises();
  expect(wrapper.findAll("[data-item]").map(node => node.attributes("data-item"))).toEqual(["Code block"]);
});

it("skips drag handle node serialization on hover unless a hover listener is bound", async () => {
  const editor = createTestEditor({ extensions: [StarterKit], content: "<p>First block</p>" });
  let triggerNodeChange: ((payload: { pos: number }) => void) | undefined;
  const HandleStub = defineComponent({
    props: { onNodeChange: Function },
    setup(stubProps, { slots }) {
      triggerNodeChange = payload => stubProps.onNodeChange?.(payload);
      return () => h("div", slots.default?.());
    },
  });
  const nodeAtSpy = vi.spyOn(editor.state.doc, "nodeAt");
  const withoutHover = mountTest(EditorDragHandle, {
    global: { stubs: { DragHandleVue: HandleStub } },
    props: { editor },
  });
  expect(triggerNodeChange).toBeTypeOf("function");
  triggerNodeChange!({ pos: 0 });
  expect(nodeAtSpy).not.toHaveBeenCalled();
  withoutHover.unmount();

  triggerNodeChange = undefined;
  const onHover = vi.fn();
  mountTest(EditorDragHandle, {
    global: { stubs: { DragHandleVue: HandleStub } },
    props: { editor, onHover },
  });
  expect(triggerNodeChange).toBeTypeOf("function");
  triggerNodeChange!({ pos: 0 });
  expect(nodeAtSpy).toHaveBeenCalledWith(0);
  expect(onHover).toHaveBeenCalledWith(expect.objectContaining({ pos: 0 }));
});

it.each(["direct", "ref"])("calls %s upload and accept callbacks only with a selected file", async (mode) => {
  useBodyCleanup();
  const markdown = ref("Hello\n");
  const upload = vi.fn(async (file: File) => `/f/${file.name}`);
  const accept = vi.fn((file: File) => file.type.startsWith("image/"));
  const Host = defineComponent({
    setup() {
      const { editor, menuItems } = useMarkdownEditor(markdown, {
        upload: mode === "direct" ? upload : shallowRef(upload),
        accept: mode === "direct" ? accept : shallowRef(accept),
      });
      return () => [h(EditorContent, { editor: editor.value }), h(SuggestionMenu, { editor: editor.value, items: menuItems.value })];
    },
  });
  const wrapper = mountTest(Host, { attachTo: document.body });
  await vi.waitFor(() => expect(wrapper.findComponent(SuggestionMenu).props("editor")).toBeInstanceOf(Editor));
  expect(accept).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  pickFile(png);
  const editor = wrapper.findComponent(SuggestionMenu).props("editor");
  if (!(editor instanceof Editor)) throw new Error("Missing editor");
  seen.handlers!.value.image!.execute(editor).run();
  await vi.waitFor(() => expect(markdown.value).toContain("![shot.png](/f/shot.png)"));
  expect(accept).toHaveBeenCalledWith(png);
  expect(upload).toHaveBeenCalledWith(png, expect.any(Function));
});

describe("MarkdownEditor", () => {
  it.each(["owned", "external"])("keeps the initial %s editor when the prop changes or clears", async (mode) => {
    useBodyCleanup();
    const external = createTestEditor({ extensions: [StarterKit], content: "<p>Shared document</p>" });
    const replacement = createTestEditor({ extensions: [StarterKit], content: "<p>Another document</p>" });
    const editor = shallowRef<Editor | undefined>(mode === "external" ? external : undefined);
    const Host = defineComponent({ setup: () => () => h(MarkdownEditor, { modelValue: "Hello\n", editor: editor.value }) });
    const wrapper = mountTest(Host, { attachTo: document.body, global });
    await vi.waitFor(() => expect(wrapper.find(".ProseMirror").exists()).toBe(true));
    await flushPromises();
    const initial = wrapper.findComponent(SuggestionMenu).props("editor");
    expect(wrapper.find(".ProseMirror").element.closest(".vh-typeset")).not.toBeNull();
    expect(wrapper.find(".ProseMirror").text()).toBe(mode === "external" ? "Shared document" : "Hello");
    editor.value = replacement;
    await flushPromises();
    expect(wrapper.findComponent(SuggestionMenu).props("editor") === initial).toBe(true);
    editor.value = undefined;
    await flushPromises();
    expect(wrapper.findComponent(SuggestionMenu).props("editor") === initial).toBe(true);
    expect(wrapper.find(".ProseMirror").text()).toBe(mode === "external" ? "Shared document" : "Hello");
  });

  it("edits the bound Markdown without an upload, and offers no Image item", async () => {
    const wrapper = await mounted({});
    expect(wrapper.find(".ProseMirror").text()).toBe("Hello");
    expect(seen.items?.map((item) => item.kind)).not.toContain("image");
    expect(seen.handlers?.value.image?.isDisabled?.()).toBe(true);
  });

  it("turns on paste, drop, and the Image item with an upload", async () => {
    const upload = vi.fn(async () => "/f/shot.png");
    const wrapper = await mounted({ upload });
    expect(seen.items?.at(-1)).toMatchObject({ kind: "image", label: "Image" });

    pickFile(png);
    const editor = (wrapper.find(".ProseMirror").element as HTMLElement & { editor: Editor }).editor;
    expect(uploadKey.getState(editor.state)).toBeDefined();
    seen.handlers!.value.image!.execute(editor).run();
    await vi.waitFor(() => expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["![shot.png](/f/shot.png)Hello\n"]));
    expect(upload).toHaveBeenCalledWith(png, expect.any(Function));
  });

  it("emits error with the error and the file when an upload fails", async () => {
    const failure = new Error("offline");
    const wrapper = await mounted({ upload: vi.fn(async () => { throw failure; }) });
    pickFile(png);
    const editor = (wrapper.find(".ProseMirror").element as HTMLElement & { editor: Editor }).editor;
    seen.handlers!.value.image!.execute(editor).run();
    await vi.waitFor(() => expect(wrapper.emitted("error")).toEqual([[{ error: failure, file: png }]]));
  });

  it("starts from defaultValue without v-model", async () => {
    const wrapper = await mounted({ defaultValue: "Draft\n" }, false);
    expect(wrapper.find(".ProseMirror").text()).toBe("Draft");
    expect(wrapper.find("[data-slot=markdown-editor]").exists()).toBe(true);
  });
});

describe("blobUpload", () => {
  function xhr(status: number, body: unknown) {
    class FakeXhr {
      status = 0;
      responseText = "";
      private load: Array<() => void> = [];
      private progress: Array<(event: { lengthComputable: boolean, loaded: number, total: number }) => void> = [];
      upload = { addEventListener: (_type: string, listener: (event: { lengthComputable: boolean, loaded: number, total: number }) => void) => this.progress.push(listener) };
      open() {}
      setRequestHeader() {}
      getResponseHeader() { return "application/json"; }
      addEventListener(type: string, listener: () => void) { if (type === "load") this.load.push(listener); }
      send() {
        for (const listener of this.progress) listener({ lengthComputable: true, loaded: 1, total: 4 });
        this.status = status;
        this.responseText = JSON.stringify(body);
        for (const listener of this.load) listener();
      }
    }
    stubGlobalValue("XMLHttpRequest", FakeXhr);
  }
  const stored = { metadata: {}, pathname: "shot.png", uploadedAt: "2026-11-05T00:00:00.000Z" };
  const file = new File(["x"], "shot.png", { type: "image/png" });

  it("uploads to a Blob route with progress and links the served URL", async () => {
    xhr(200, [{ ...stored, url: "/assets/shot.png" }]);
    const progress: number[] = [];
    await expect(blobUpload("/api/uploads")(file, (fraction) => progress.push(fraction))).resolves.toBe("/assets/shot.png");
    expect(progress).toEqual([0.25]);
  });

  it("says to serve the store when the object has no URL", async () => {
    xhr(200, [stored]);
    await expect(blobUpload("/api/uploads")(file, () => {})).rejects.toThrow("Serve the Blob store with `blob.serve`");
  });
});

it("labels a Comark block and types its props from the components prop", async () => {
  const bare = await mounted({ modelValue: "::trail-card\nA walk.\n::\n" });
  expect(bare.find(".cev-name").text()).toBe("trail-card");
  bare.unmount();
  const wrapper = await mounted({
    modelValue: "::trail-card{variant=\"outline\" href=\"/hike\"}\nA walk.\n::\n",
    components: {
      "trail-card": {
        label: "Trail card",
        props: { variant: { type: "string", options: ["outline", "solid"] }, href: { type: "string" } },
      },
    },
  });
  const block = wrapper.find("[data-comark-block=\"trail-card\"]");
  expect(block.find(".cev-name").text()).toBe("Trail card");
  expect(block.findAll("select option").map(option => option.text())).toEqual(["—", "outline", "solid"]);
});

it("draws a typed prop with the field prop and writes its update back", async () => {
  const wrapper = await mounted({
    modelValue: "::trail-card{href=\"/hike\"}\nA walk.\n::\n",
    components: { "trail-card": { label: "Trail card", props: { href: { type: "string" }, variant: { type: "string" } } } },
    field: ({ name, id, update }: { name: string, id: string, update: (value: unknown) => void }) => name === "href"
      ? h("button", { id, "data-picker": "", "onClick": () => update("/ridge") })
      : undefined,
  });
  expect(wrapper.find("input[id$=\"-variant\"]").exists()).toBe(true);
  await wrapper.find("[data-picker]").trigger("click");
  await vi.waitFor(() => expect(wrapper.emitted("update:modelValue")?.at(-1)?.[0]).toContain("href=\"/ridge\""));
});

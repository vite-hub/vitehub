// @vitest-environment happy-dom

import { flushPromises, type VueWrapper } from "@vue/test-utils";
import { Plugin } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/vue-3";
import { h } from "vue";
import { describe, expect, it, vi } from "vitest";
import { sourceLinkKey } from "../registry/editor-preview/core.ts";
import { EditorPreview, focusSourceBlock, markSourceBlock, sourceBlock, sourceElement, sourcePathAt, sourcePathOfText, type EditorPreviewExposed } from "../src/editor-preview.ts";
import { mountTest } from "./support/dom.ts";
import { editorGlobal } from "./support/stubs.ts";

const global = editorGlobal();
const markdown = "# Title\n\nFirst paragraph.\n\n> A quote.\n\nLast paragraph.\n";
const render = () => [
  h("h1", { "data-source-path": "0", tabindex: 0 }, "Title"),
  h("p", { "data-source-path": "1" }, "First paragraph."),
  h("blockquote", { "data-source-path": "2" }, "A quote."),
  h("p", { "data-source-text": "" }, "Last paragraph."),
];

let wrapper: VueWrapper;
let editor: Editor;

async function mounted(props: Record<string, unknown> = {}, slots: Record<string, unknown> = { default: render }) {
  wrapper = mountTest(EditorPreview, {
    attachTo: document.body,
    global,
    props: { modelValue: markdown, ...props },
    slots: slots as never,
  });
  if ("editor" in slots) return;
  await vi.waitFor(() => expect(wrapper.find(".ProseMirror").exists()).toBe(true));
  await flushPromises();
  editor = (wrapper.find(".ProseMirror").element as HTMLElement & { editor: Editor }).editor;
}
const preview = (selector: string) => wrapper.find(`[data-slot="editor-preview-preview"] ${selector}`);
const block = (index: number) => editor.view.dom.children[index] as HTMLElement;
const emitted = (event: string) => wrapper.emitted(event)?.at(-1)?.[0];

describe("source paths", () => {
  it("names a block by its child indexes, and finds it back", async () => {
    await mounted();
    const { doc } = editor.state;
    expect(sourceBlock(doc, "1")?.node.textContent).toBe("First paragraph.");
    expect(sourceBlock(doc, "2.0")).toMatchObject({ path: "2.0" });
    expect(sourceBlock(doc, "2.0")?.node.type.name).toBe("paragraph");
    expect(sourceBlock(doc, "2.5")?.path).toBe("2");
    expect(sourceBlock(doc, "9")).toBeUndefined();
    expect(sourcePathAt(doc, sourceBlock(doc, "2.0")!.pos + 1)).toBe("2.0");
    expect(sourcePathOfText(doc, "  last   PARAGRAPH. ")).toBe("3");
    expect(sourcePathOfText(doc, "nothing")).toBeUndefined();
  });

  it("finds the element of a path, by the same text, then by the nearest marked ancestor", async () => {
    await mounted();
    const root = preview("").element;
    expect(sourceElement(root, "1")?.textContent).toBe("First paragraph.");
    expect(sourceElement(root, "2.0")?.tagName).toBe("BLOCKQUOTE");
    expect(sourceElement(root, "3", "Last paragraph.")?.textContent).toBe("Last paragraph.");
    expect(sourceElement(root, "3")).toBeUndefined();
  });

  it("links no block by text when the same text appears twice", async () => {
    await mounted({ modelValue: "Continue\n\nContinue\n\nOnly once.\n" });
    expect(sourcePathOfText(editor.state.doc, "Continue")).toBeUndefined();
    expect(sourcePathOfText(editor.state.doc, "Only once.")).toBe("2");
    const root = document.createElement("div");
    root.innerHTML = '<p data-source-text="">Continue</p><p data-source-text="">Continue</p><p data-source-text="">Only once.</p>';
    expect(sourceElement(root, "1", "Continue")).toBeUndefined();
    expect(sourceElement(root, "2", "Only once.")?.textContent).toBe("Only once.");
  });

  it("recomputes text paths and preview cache after mutations turn duplicates unique or vice versa", async () => {
    await mounted({ modelValue: "Repeat\n\nRepeat\n\nUnique\n" }, {
      default: () => [
        h("p", { "data-source-text": "" }, "Repeat"),
        h("p", { "data-source-text": "" }, "Repeat"),
        h("p", { "data-source-text": "" }, "Unique"),
      ],
    });
    const root = preview("").element;
    expect(sourcePathOfText(editor.state.doc, "Repeat")).toBeUndefined();
    expect(sourcePathOfText(editor.state.doc, "Unique")).toBe("2");
    expect(sourceElement(root, "0", "Repeat")).toBeUndefined();
    expect(sourceElement(root, "2", "Unique")?.textContent).toBe("Unique");

    const ps = root.querySelectorAll("p");
    ps[0]!.textContent = "Distinct now";
    await vi.waitFor(() => {
      expect(sourceElement(root, "0", "Distinct now")).toBe(ps[0]);
      expect(sourceElement(root, "1", "Repeat")).toBe(ps[1]);
    });
  });

  it("reuses sourceLinkPlugin DecorationSet across selection-only transactions and coalesces scroll updates", async () => {
    await mounted();
    markSourceBlock(editor, "1");
    const stateBefore = sourceLinkKey.getState(editor.state);
    expect(stateBefore?.path).toBe("1");
    editor.commands.setTextSelection(3);
    const stateAfter = sourceLinkKey.getState(editor.state);
    expect(stateAfter).toBe(stateBefore);

    const target = preview("blockquote");
    await target.trigger("pointerover");
    const previewEl = preview("").element as HTMLElement;
    const rectSpy = vi.spyOn(previewEl, "getBoundingClientRect");
    rectSpy.mockClear();
    for (let i = 0; i < 10; i++) {
      previewEl.scrollTop = i * 5;
      previewEl.dispatchEvent(new Event("scroll"));
    }
    expect(rectSpy).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(rectSpy.mock.calls.length).toBeGreaterThanOrEqual(1));
    expect(rectSpy.mock.calls.length).toBeLessThan(10);
  });
});

describe("source link helpers", () => {
  it("outlines one block of an editor from its path, and clears it", async () => {
    await mounted();
    markSourceBlock(editor, "1");
    expect(block(1).hasAttribute("data-source-hovered")).toBe(true);
    markSourceBlock(editor, "2.0");
    expect(block(1).hasAttribute("data-source-hovered")).toBe(false);
    expect(editor.view.dom.querySelector("blockquote > p")!.hasAttribute("data-source-hovered")).toBe(true);
    markSourceBlock(editor, undefined);
    expect(editor.view.dom.querySelector("[data-source-hovered]")).toBeNull();
  });

  it("puts the caret in the block of a path, and ignores a path with no block", async () => {
    await mounted();
    focusSourceBlock(editor, "2.0");
    expect(sourcePathAt(editor.state.doc, editor.state.selection.from)).toBe("2.0");
    focusSourceBlock(editor, "9");
    expect(sourcePathAt(editor.state.doc, editor.state.selection.from)).toBe("2.0");
  });
});

describe("EditorPreview", () => {
  it("renders the editor beside the frame, and gives the slot the Markdown on every change", async () => {
    await mounted({ url: "example.com/post" }, { default: ({ value }: { value: string }) => h("pre", value) });
    expect(wrapper.find('[data-slot="editor-preview-editor"]').attributes("aria-label")).toBe("Editor");
    expect(preview("").attributes("aria-label")).toBe("Preview");
    expect(preview('[data-slot="browser-frame"]').text()).toContain("example.com/post");
    expect(wrapper.attributes("data-window")).toBeUndefined();
    editor.commands.insertContentAt(editor.state.doc.content.size, "More");
    await flushPromises();
    expect(String(emitted("update:modelValue"))).toContain("More");
    expect(preview("pre").text()).toContain("More");
  });

  it("starts from the default props when nothing is bound", async () => {
    await mounted({ defaultHoveredPath: "1", defaultActivePath: "2", defaultViewport: "mobile" });
    const reveal = wrapper.find<HTMLButtonElement>('[data-slot="editor-preview-reveal"]');
    reveal.element.focus();
    await reveal.trigger("click");
    expect(preview("blockquote").attributes("data-source-revealed")).toBe("");
    expect(preview("[data-source-hovered]").text()).toBe("First paragraph.");
    expect(preview("[data-slot=\"browser-frame\"]").html()).toContain("mobile");
  });

  it("gives the editor the Comark block components and the field renderer", async () => {
    await mounted({
      modelValue: "::trail-card{href=\"/hike\"}\nA walk.\n::\n",
      components: { "trail-card": { kind: "block", label: "Trail card", description: "A card.", props: { href: { type: "string" } } } },
      field: ({ id }: { id: string }) => h("button", { id, "data-picker": "" }),
    });
    expect(wrapper.find(".cev-name").text()).toBe("Trail card");
    expect(wrapper.find("[data-picker]").exists()).toBe(true);
    wrapper.unmount();
    await mounted({ modelValue: "::trail-card\nA walk.\n::\n" });
    expect(wrapper.find(".cev-name").text()).toBe("trail-card");
  });

  it("draws one window around both sides with windowUrl", async () => {
    await mounted({ windowUrl: "notes.example.com" });
    expect(wrapper.attributes("data-window")).toBe("");
    const frames = wrapper.findAll('[data-slot="browser-frame"]');
    expect(frames).toHaveLength(2);
    expect(frames[0]!.text()).toContain("notes.example.com");
    expect(frames[0]!.find('[data-slot="editor-preview-editor"]').exists()).toBe(true);
  });

  it("highlights the block of a hovered element, and Edit puts the caret there", async () => {
    await mounted();
    await preview("blockquote").trigger("pointerover");
    expect(emitted("update:hoveredPath")).toBe("2");
    expect(block(2).hasAttribute("data-source-hovered")).toBe(true);
    expect(preview("blockquote").attributes("data-source-hovered")).toBe("");
    await wrapper.find('[data-slot="editor-preview-edit"]').trigger("click");
    expect(sourcePathAt(editor.state.doc, editor.state.selection.from)).toBe("2.0");
  });

  it("clears Edit when the hovered block disappears", async () => {
    await mounted();
    const target = preview("blockquote");
    await target.trigger("pointerover");
    expect(wrapper.find('[data-slot="editor-preview-edit"]').exists()).toBe(true);
    target.element.remove();
    await vi.waitFor(() => expect(wrapper.find('[data-slot="editor-preview-edit"]').exists()).toBe(false));
    expect(emitted("update:hoveredPath")).toBeUndefined();
  });

  it("updates Edit when a hovered element changes paths", async () => {
    await mounted();
    const target = preview("blockquote");
    await target.trigger("pointerover");
    target.element.setAttribute("data-source-path", "1");
    await vi.waitFor(() => expect(emitted("update:hoveredPath")).toBe("1"));
    await wrapper.find('[data-slot="editor-preview-edit"]').trigger("click");
    expect(sourcePathAt(editor.state.doc, editor.state.selection.from)).toBe("1");
  });

  it("links an element with no path by its text", async () => {
    await mounted();
    await preview("[data-source-text]").trigger("pointerover");
    expect(emitted("update:hoveredPath")).toBe("3");
    expect(block(3).hasAttribute("data-source-hovered")).toBe(true);
  });

  it("follows a text-linked Edit target when only the editor gains a block", async () => {
    await mounted();
    await preview("[data-source-text]").trigger("pointerover");
    editor.registerPlugin(new Plugin({
      appendTransaction(transactions, _, state) {
        if (transactions.some(transaction => transaction.getMeta("prepend"))) return state.tr.insert(0, state.doc.firstChild!);
      },
    }));
    editor.view.dispatch(editor.state.tr.setMeta("prepend", true));
    await vi.waitFor(() => expect(emitted("update:hoveredPath")).toBe("4"));
    await wrapper.find('[data-slot="editor-preview-edit"]').trigger("click");
    expect(sourcePathAt(editor.state.doc, editor.state.selection.from)).toBe("4");
  });

  it("restores hover when preview text matches again", async () => {
    await mounted();
    const target = preview("[data-source-text]");
    await target.trigger("pointerover");
    expect(emitted("update:hoveredPath")).toBe("3");
    target.element.textContent = "No match";
    await vi.waitFor(() => expect(emitted("update:hoveredPath")).toBeUndefined());
    target.element.textContent = "First paragraph.";
    await vi.waitFor(() => expect(emitted("update:hoveredPath")).toBe("1"));
  });

  it("outlines the element of a hovered block, and leaves the editor block alone", async () => {
    await mounted();
    block(1).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await flushPromises();
    expect(emitted("update:hoveredPath")).toBe("1");
    expect(preview("p").attributes("data-source-hovered")).toBe("");
    expect(block(1).hasAttribute("data-source-hovered")).toBe(false);
    await wrapper.find('[data-slot="editor-preview-editor-scroll"]').trigger("pointerleave");
    expect(preview("p").attributes("data-source-hovered")).toBeUndefined();
  });

  it.each(["mutation", "load"])("scrolls a reused active block after a preview %s above it", async change => {
    await mounted({}, { default: () => [h("img"), ...render()] });
    editor.commands.focus(sourceBlock(editor.state.doc, "2.0")!.pos + 1);
    await flushPromises();
    const active = preview("blockquote").element;
    expect(active.hasAttribute("data-source-active")).toBe(true);
    const parent = active.parentElement!;
    Object.defineProperties(parent, { scrollHeight: { value: 500 }, clientHeight: { value: 100 } });
    vi.spyOn(parent, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 100));
    vi.spyOn(active, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 200 - parent.scrollTop, 200, 20));
    if (change === "load") preview("img").element.dispatchEvent(new Event("load"));
    else preview("p").element.textContent = "More content above the active block.";
    await vi.waitFor(() => expect(parent.scrollTop).toBe(136));
  });

  it("follows the caret from the keyboard: the active block, Show in preview, and Enter on a linked element", async () => {
    await mounted();
    editor.commands.focus(sourceBlock(editor.state.doc, "2.0")!.pos + 1);
    await flushPromises();
    expect(emitted("update:activePath")).toBe("2.0");
    expect(preview("blockquote").attributes("data-source-active")).toBe("");
    const scroll = vi.fn();
    preview("blockquote").element.scrollIntoView = scroll;
    const reveal = wrapper.find('[data-slot="editor-preview-reveal"]');
    expect(reveal.attributes("aria-label")).toBe("Show in preview");
    await reveal.trigger("click");
    expect(scroll).toHaveBeenCalled();
    expect(preview("blockquote").attributes("data-source-revealed")).toBe("");

    await preview("h1").trigger("focusin");
    expect(emitted("update:hoveredPath")).toBe("0");
    await preview("h1").trigger("keydown", { key: "Enter" });
    expect(sourcePathAt(editor.state.doc, editor.state.selection.from)).toBe("0");
  });

  it("exposes revealInPreview and focusInEditor", async () => {
    await mounted();
    const exposed = wrapper.vm as unknown as EditorPreviewExposed;
    preview("p").element.scrollIntoView = vi.fn();
    exposed.revealInPreview("1");
    expect(preview("p").attributes("data-source-revealed")).toBe("");
    exposed.focusInEditor("3");
    expect(sourcePathAt(editor.state.doc, editor.state.selection.from)).toBe("3");
  });

  it("selects a block with no text, such as a rule, on Edit", async () => {
    await mounted({ modelValue: "Before.\n\n---\n\nAfter.\n" }, { default: () => [h("p", { "data-source-path": "0" }, "Before."), h("hr", { "data-source-path": "1" }), h("p", { "data-source-path": "2" }, "After.")] });
    await preview("hr").trigger("pointerover");
    await wrapper.find('[data-slot="editor-preview-edit"]').trigger("click");
    const { selection } = editor.state;
    expect(selection.from).toBe(sourceBlock(editor.state.doc, "1")!.pos);
    expect(editor.state.doc.nodeAt(selection.from)?.type.name).toBe("horizontalRule");
  });

  it("keeps Edit while it has focus and the pointer leaves the preview", async () => {
    await mounted();
    await preview("blockquote").trigger("pointerover");
    const edit = wrapper.find<HTMLButtonElement>('[data-slot="editor-preview-edit"]');
    edit.element.focus();
    block(1).dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await wrapper.find('[data-slot="editor-preview-editor-scroll"]').trigger("pointerleave");
    await preview("").trigger("pointerleave");
    await new Promise(resolve => setTimeout(resolve, 200));
    await wrapper.find('[data-slot="editor-preview-edit"]').trigger("click");
    expect(sourcePathAt(editor.state.doc, editor.state.selection.from)).toBe("2.0");
    edit.element.blur();
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(wrapper.find('[data-slot="editor-preview-edit"]').exists()).toBe(false);
  });

  it("takes another editor and another preview through the slots", async () => {
    await mounted({}, {
      editor: ({ value, update }: { value: string; update: (value: string) => void }) => h("textarea", { value, onInput: (event: Event) => update((event.target as HTMLTextAreaElement).value) }),
      preview: ({ value }: { value: string }) => h("output", { "data-source-path": "0" }, value),
    });
    await wrapper.find("output").trigger("pointerover");
    expect(wrapper.find('[data-slot="editor-preview-edit"]').exists()).toBe(false);
    expect(wrapper.find('[data-slot="browser-frame"]').exists()).toBe(false);
    await wrapper.find("textarea").setValue("# Changed");
    expect(emitted("update:modelValue")).toBe("# Changed");
    expect(wrapper.find("output").text()).toBe("# Changed");
  });
});

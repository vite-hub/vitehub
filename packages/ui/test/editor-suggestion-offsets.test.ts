// @vitest-environment happy-dom

import { Editor, Node } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, expect, it } from "vitest";
import { tiptapAdapter } from "../src/ui-sdk/editor.ts";

const Badge = Node.create({
  name: "badge",
  group: "inline",
  inline: true,
  content: "text*",
  parseHTML: () => [{ tag: "span[data-badge]" }],
  renderHTML: () => ["span", { "data-badge": "" }, 0],
});

let editor: Editor;

afterEach(() => editor.destroy());

it("reports slash text offsets that match document positions after an inline component", () => {
  editor = new Editor({ extensions: [StarterKit.configure({ trailingNode: false }), Badge], content: "<p><span data-badge>Demo</span> Before /h2 after</p>" });
  let slash = 0;
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text!.includes("/h2")) slash = pos + node.text!.indexOf("/h2");
  });
  editor.commands.setTextSelection(slash + 3);

  const before = tiptapAdapter(editor).textBefore(12)!;
  const start = before.offset + before.text.lastIndexOf("/h2");

  expect(start).toBe(slash);
  expect(editor.state.doc.textBetween(start, start + 3)).toBe("/h2");
});

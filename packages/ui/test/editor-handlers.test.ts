// @vitest-environment happy-dom

import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import StarterKit from "@tiptap/starter-kit";
import { expect, it } from "vitest";
import { mapEditorItems } from "../src/editor/handlers.ts";
import { createTestEditor } from "./support/stubs.ts";

let editor: ReturnType<typeof createTestEditor>;

function openEditor(content: string) {
  editor = createTestEditor({ extensions: [StarterKit.configure({ trailingNode: false }), TaskList, TaskItem.configure({ nested: true }), Image.configure({ inline: true })], content });
  return editor;
}

it.each([["bulletList", "ul"], ["orderedList", "ol"]])("converts only the selected tasks to a %s", (kind, tag) => {
  const task = (text: string, checked: boolean) => `<li data-type="taskItem" data-checked="${checked}"><p>${text}</p></li>`;
  const first = task("First", true);
  const second = task("Second", false);
  const third = task("Third", true);
  const fourth = task("Fourth", false);
  openEditor(`<ul data-type="taskList">${first}${second}${third}${fourth}</ul>`);
  const original = editor.getJSON().content![0]!.content!;
  editor.commands.setTextSelection({ from: 12, to: 27 });

  const [action] = mapEditorItems(editor, [{ kind }]);
  expect(action!.disabled).toBe(false);
  action!.onSelect!();

  expect(editor.getJSON().content!.slice(0, 3)).toEqual([
    { type: "taskList", content: [original[0]] },
    expect.objectContaining({ type: kind }),
    { type: "taskList", content: [original[3]] },
  ]);
  expect(editor.getHTML()).toContain(`<${tag}><li><p>Second</p></li><li><p>Third</p></li></${tag}>`);
});

it("does not run an already mapped action after editing is disabled", () => {
  openEditor("<p>Text</p>");
  const [action] = mapEditorItems(editor, [{ kind: "heading", level: 2 }]);
  expect(action!.disabled).toBe(false);
  editor.setEditable(false, false);
  action!.onSelect!();
  expect(editor.getHTML()).toBe("<p>Text</p>");
});

it("keeps unselected nested tasks in their original parent", () => {
  openEditor('<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Parent</p><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Selected</p></li><li data-type="taskItem" data-checked="true"><p>Keep</p></li></ul></li></ul>');
  const parent = editor.state.doc.firstChild!.firstChild!;
  const keep = parent.lastChild!.lastChild!;
  const selectedTextStart = 2 + parent.firstChild!.nodeSize + 3;
  editor.commands.setTextSelection(selectedTextStart);

  const [action] = mapEditorItems(editor, [{ kind: "bulletList" }]);
  expect(action!.disabled).toBe(false);
  action!.onSelect!();

  const updatedParent = editor.state.doc.firstChild!.firstChild!;
  expect(updatedParent.attrs.checked).toBe(true);
  expect(updatedParent.child(1).type.name).toBe("bulletList");
  expect(updatedParent.child(1).textContent).toBe("Selected");
  expect(updatedParent.child(2).firstChild!.eq(keep)).toBe(true);
});

it.each(["text", "block"])("keeps inline images when a %s selection turns into a heading", (selection) => {
  openEditor('<p>Before <img src="/image.png"> after</p>');
  if (selection === "block") editor.commands.setNodeSelection(0);
  else editor.commands.setTextSelection({ from: 1, to: 15 });
  const [heading, rule] = mapEditorItems(editor, [{ kind: "heading", level: 2 }, { kind: "horizontalRule" }]);
  expect(rule!.disabled).toBe(true);
  expect(heading!.disabled).toBe(false);
  heading!.onSelect!();
  expect(editor.getHTML()).toBe('<h2>Before <img src="/image.png"> after</h2>');
});

it("detects images inside nested blocks only when the selection spans them", () => {
  openEditor('<blockquote><p>Before <img src="/nested.png"> after</p></blockquote>');
  let imagePos = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "image") imagePos = pos;
  });
  expect(imagePos).toBeGreaterThan(0);

  editor.commands.setTextSelection(3);
  const collapsed = mapEditorItems(editor, [{ kind: "mark", mark: "bold" }, { kind: "horizontalRule" }]);
  expect(collapsed[0]!.disabled).toBe(false);
  expect(collapsed[1]!.disabled).toBe(false);

  editor.commands.setTextSelection({ from: 2, to: imagePos + 3 });
  const spanning = mapEditorItems(editor, [{ kind: "mark", mark: "bold" }, { kind: "horizontalRule" }, { kind: "heading", level: 2 }]);
  expect(spanning[0]!.disabled).toBe(true);
  expect(spanning[1]!.disabled).toBe(true);
  expect(spanning[2]!.disabled).toBe(false);

  editor.commands.setNodeSelection(imagePos);
  const nodeSel = mapEditorItems(editor, [{ kind: "mark", mark: "bold" }, { kind: "horizontalRule" }, { kind: "heading", level: 2 }]);
  expect(nodeSel[0]!.disabled).toBe(true);
  expect(nodeSel[1]!.disabled).toBe(true);
  expect(nodeSel[2]!.disabled).toBe(true);
});

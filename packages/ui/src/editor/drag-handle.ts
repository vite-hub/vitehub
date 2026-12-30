import { flip, offset, shift, type ComputePositionConfig } from "@floating-ui/dom";
import type { Editor, JSONContent } from "@tiptap/core";
import { createMotionList } from "../motion/list.ts";

/** The block that the handle points at: its JSON and its position in the document. */
export interface EditorDragHandleNode { node: JSONContent, pos: number }

export function nodeAt(editor: Editor, pos: number | undefined): EditorDragHandleNode | undefined {
  if (pos == null || pos < 0) return undefined;
  const node = editor.state.doc.nodeAt(pos);
  return node ? { node: node.toJSON(), pos } : undefined;
}

/** A press on the handle selects the block and returns it. */
export function selectBlock(editor: Editor, pos: number | undefined): EditorDragHandleNode | undefined {
  const found = nodeAt(editor, pos);
  if (found) editor.chain().setNodeSelection(found.pos).run();
  return found;
}

/** The handle sits left of the block, centered on a one-line block and at the top of a tall one. */
export const dragHandlePosition: ComputePositionConfig = {
  middleware: [
    offset(({ rects }) => ({
      alignmentAxis: rects.reference.height > 40 ? 0 : (rects.reference.height - rects.floating.height) / 2,
      mainAxis: 8,
    })),
    flip(),
    shift(),
  ],
  placement: "left-start",
  strategy: "absolute",
};

/** The class of a handle button, with what the app added. */
export const dragHandleClass = (ui: { handle?: string } | undefined, extra?: unknown): string => ["vh-editor-drag-handle__handle", ui?.handle, extra].filter(Boolean).join(" ");

/** Moves the handle to the block under the pointer with the list mover of the motion layer. Returns its cleanup. */
export function followPlace(element: HTMLElement): () => void {
  const parent = element.parentElement;
  if (!parent) return () => {};
  const list = createMotionList(parent, { items: () => [element] });
  const read = () => ({ place: `${element.style.left} ${element.style.top}`, shown: element.style.visibility !== "hidden" });
  let last = read();
  list.measure();
  const observer = new MutationObserver(() => {
    const next = read();
    if (next.place === last.place && next.shown === last.shown) return;
    if (next.shown && last.shown) list.play();
    last = next;
    list.measure();
  });
  observer.observe(element, { attributes: true, attributeFilter: ["style"] });
  return () => {
    observer.disconnect();
    list.destroy();
  };
}

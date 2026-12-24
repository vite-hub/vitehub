import type { Editor } from "@tiptap/vue-3";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface SourceBlock {
  node: ProseMirrorNode;
  pos: number;
  path: string;
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

export function sourceBlock(doc: ProseMirrorNode, path: string): SourceBlock | undefined {
  let node = doc;
  let pos = 0;
  const taken: number[] = [];
  for (const index of path.split(".").map(Number)) {
    if (!(index < node.childCount) || !node.child(index).isBlock) break;
    let start = taken.length ? pos + 1 : 0;
    for (let before = 0; before < index; before++) start += node.child(before).nodeSize;
    node = node.child(index);
    pos = start;
    taken.push(index);
  }
  return taken.length ? { node, pos, path: taken.join(".") } : undefined;
}

export function sourcePathAt(doc: ProseMirrorNode, pos: number): string | undefined {
  const $pos = doc.resolve(pos);
  const path = Array.from({ length: $pos.depth }, (_, depth) => $pos.index(depth));
  if (!$pos.parent.isTextblock && $pos.nodeAfter?.isBlock) path.push($pos.index());
  return path.length ? path.join(".") : undefined;
}

export function sourcePathOfText(doc: ProseMirrorNode, text: string): string | undefined {
  const wanted = normalize(text);
  if (!wanted) return undefined;
  const found: (string | undefined)[] = [];
  doc.descendants((node, pos) => {
    if (found.length > 1) return false;
    if (node.isTextblock && normalize(node.textContent) === wanted) found.push(sourcePathAt(doc, pos + 1));
    return !node.isTextblock;
  });
  return found.length === 1 ? found[0] : undefined;
}

export function sourceElement(root: ParentNode, path: string, text?: string): HTMLElement | undefined {
  const exact = root.querySelector<HTMLElement>(`[data-source-path="${path}"]`);
  if (exact) return exact;
  if (text && normalize(text)) {
    const same = Array.from(root.querySelectorAll<HTMLElement>("[data-source-text]"))
      .filter(element => normalize(element.getAttribute("data-source-text") || element.textContent) === normalize(text));
    if (same.length === 1) return same[0];
  }
  const parent = path.slice(0, Math.max(0, path.lastIndexOf(".")));
  return parent ? sourceElement(root, parent) : undefined;
}

export function scrollWithin(element: HTMLElement, root: Element | null): void {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight) {
      const box = parent === parent.ownerDocument.documentElement ? { top: 0, bottom: parent.clientHeight } : parent.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      if (rect.top < box.top) parent.scrollTop += rect.top - box.top - 16;
      else if (rect.bottom > box.bottom) parent.scrollTop += Math.min(rect.top - box.top - 16, rect.bottom - box.bottom + 16);
    }
    if (parent === root) return;
  }
}

export const sourceLinkKey = new PluginKey<string | null>("vitehubSourceLink");

export function sourceLinkPlugin(): Plugin<string | null> {
  return new Plugin<string | null>({
    key: sourceLinkKey,
    state: {
      init: () => null,
      apply: (tr, path) => {
        const next: string | null | undefined = tr.getMeta(sourceLinkKey);
        return next === undefined ? path : next;
      },
    },
    props: {
      decorations(state) {
        const path = sourceLinkKey.getState(state);
        const block = path ? sourceBlock(state.doc, path) : undefined;
        return block ? DecorationSet.create(state.doc, [Decoration.node(block.pos, block.pos + block.node.nodeSize, { "data-source-hovered": "" })]) : DecorationSet.empty;
      },
    },
  });
}

export function markSourceBlock(editor: Editor, path: string | undefined): void {
  const next = path ?? null;
  if (editor.isDestroyed || sourceLinkKey.getState(editor.state) === next) return;
  editor.view.dispatch(editor.state.tr.setMeta(sourceLinkKey, next));
}

export function focusSourceBlock(editor: Editor, path: string): void {
  const block = sourceBlock(editor.state.doc, path);
  if (!block) return;
  if (block.node.isLeaf) editor.chain().focus().setNodeSelection(block.pos).scrollIntoView().run();
  else editor.chain().focus(Selection.near(editor.state.doc.resolve(block.pos + 1)).from).scrollIntoView().run();
}

export const sourceLinkCss = `[data-source-hovered]{outline:1px dashed var(--vh-source-link);outline-offset:3px}[data-source-active],[data-source-revealed]{outline:2px solid var(--vh-source-link);outline-offset:3px}`;

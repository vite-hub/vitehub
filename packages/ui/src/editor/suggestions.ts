import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { TextEditorAdapter } from "@ui-sdk/core/trigger-menu";
import type { EditorHandlers, EditorItem } from "./handlers.ts";
import { groupsOf } from "./toolbar.ts";

/** An entry of the "/" menu: an editor item with a label, or a label or separator between them. */
export type EditorSuggestionMenuItem = EditorItem & {
  type?: "label" | "separator";
  label?: string;
  description?: string;
  icon?: string;
  disabled?: boolean;
  keywords?: string[];
  class?: string;
};

const collator = new Intl.Collator(undefined, { sensitivity: "base", usage: "search" });
const canFoldAscii = collator.compare("I", "i") === 0;
// eslint-disable-next-line no-control-regex
const asciiOnly = /^[\x00-\x7F]*$/;
function containsNormalized(text: string, search: string): boolean {
  if (!search) return true;
  for (let index = 0; index + search.length <= text.length; index++) {
    if (collator.compare(text.slice(index, index + search.length), search) === 0) return true;
  }
  return false;
}
function score(value: string, query: string, queryAscii: boolean, queryLower: string, queryNfc: string): number | undefined {
  if (queryAscii && asciiOnly.test(value)) {
    const lower = value.toLowerCase();
    if (!lower.includes(queryLower)) return undefined;
    if (lower.length === queryLower.length) return 0;
    if (lower.startsWith(queryLower)) return 1;
    return 2;
  }
  const text = value.normalize("NFC");
  if (!containsNormalized(text, queryNfc)) return undefined;
  if (containsNormalized(queryNfc, text)) return 0;
  if (collator.compare(value.slice(0, query.length), query) === 0) return 1;
  return 2;
}
function rank(items: EditorSuggestionMenuItem[], query: string, fields: string[]): EditorSuggestionMenuItem[] {
  if (!query) return items;
  const queryAscii = canFoldAscii && asciiOnly.test(query);
  const queryLower = queryAscii ? query.toLowerCase() : "";
  const queryNfc = queryAscii ? query : query.normalize("NFC");
  const scored: Array<{ item: EditorSuggestionMenuItem, score: number }> = [];
  for (const item of items) {
    let best: number | undefined;
    for (const field of fields) {
      const value = (item as Record<string, unknown>)[field];
      if (value == null) continue;
      for (const text of [value].flat().map(String)) {
        const direct = score(text, query, queryAscii, queryLower, queryNfc) ?? 3;
        let found = direct;
        if (found > 0) {
          const compact = text.replace(/[\s_-]/g, "");
          if (compact !== text) found = Math.min(found, score(compact, query, queryAscii, queryLower, queryNfc) ?? 3);
        }
        if (best === undefined || found < best) best = found;
      }
    }
    if (best !== undefined && best < 3) scored.push({ item, score: best });
  }
  return scored.sort((a, b) => a.score - b.score).map(({ item }) => item);
}

const OBJECT = "￼";

export const choosable = (item: EditorSuggestionMenuItem): boolean => item.type !== "label" && item.type !== "separator";

export function tiptapAdapter(editor: Editor): TextEditorAdapter {
  return {
    get element() {
      return editor.isDestroyed ? undefined : editor.view.dom;
    },
    textBefore(length) {
      const { $head } = editor.state.selection;
      if (!$head.parent.isTextblock) return null;
      const { parent, parentOffset } = $head;
      let text = "";
      for (let index = Math.min($head.index(), parent.childCount - 1); index >= 0 && text.length < length; index--) {
        const child = parent.child(index);
        const childStart = $head.posAtIndex(index) - $head.start();
        const end = Math.min(child.nodeSize, parentOffset - childStart);
        text = (child.isText ? child.text!.slice(0, end) : OBJECT.repeat(end)) + text;
      }
      const from = Math.max(0, parentOffset - length);
      text = text.slice(-length);
      return from === 0 && text.length < length ? { offset: $head.start() - 1, text: `\n${text}` } : { offset: $head.start() + from, text };
    },
    selection() {
      if (editor.isDestroyed || !editor.view.hasFocus()) return null;
      const { from, to } = editor.state.selection;
      return { end: to, start: from };
    },
    rectAt(offset) {
      try {
        const rect = editor.view.coordsAtPos(offset);
        return { height: rect.bottom - rect.top, width: Math.max(0, rect.right - rect.left), x: rect.left, y: rect.top };
      }
      catch {
        return null;
      }
    },
    replace(range, content) {
      editor.chain().focus().insertContentAt({ from: range.start, to: range.end }, typeof content === "string" ? content : content.label ?? "").run();
    },
    subscribe(listener) {
      const onTransaction = ({ transaction }: { transaction: Transaction }) => {
        if (!transaction.docChanged) {
          if (transaction.selectionSet) listener({ type: "selection" });
          return;
        }
        const user = !transaction.getMeta("y-sync$");
        for (const step of transaction.steps) {
          if (!(step instanceof ReplaceStep)) continue;
          const inserted = step.slice.content.textBetween(0, step.slice.content.size, "\n", OBJECT);
          listener({ inserted, range: { end: step.to, start: step.from }, type: "input", user });
        }
      };
      const onComposition = (event: CompositionEvent) => listener({ type: event.type === "compositionstart" ? "compositionstart" : "compositionend" });
      editor.on("transaction", onTransaction);
      editor.view.dom.addEventListener("compositionstart", onComposition);
      editor.view.dom.addEventListener("compositionend", onComposition);
      return () => {
        editor.off("transaction", onTransaction);
        if (!editor.isDestroyed) {
          editor.view.dom.removeEventListener("compositionstart", onComposition);
          editor.view.dom.removeEventListener("compositionend", onComposition);
        }
      };
    },
    composing: () => editor.view.composing,
  };
}

export interface SuggestionMenuOptions {
  items: EditorSuggestionMenuItem[] | EditorSuggestionMenuItem[][];
  query: string;
  filterFields: string[];
  limit: number;
}

/** What the "/" list shows for a query: the groups that keep a match, in rank order, and the position of each item in `items`. */
export function suggestionGroups({ items, query, filterFields, limit }: SuggestionMenuOptions): { flat: EditorSuggestionMenuItem[], indexOf: Map<EditorSuggestionMenuItem, number>, groups: EditorSuggestionMenuItem[][] } {
  const flat = groupsOf(items).flat();
  const indexOf = new Map(flat.map((item, index) => [item, index]));
  const order = new Map(rank(flat, query, filterFields).slice(0, limit).map((item, index) => [item, index]));
  const groups = groupsOf(items)
    .map(group => group.filter(item => order.has(item)).sort((a, b) => order.get(a)! - order.get(b)!))
    .filter(group => group.some(choosable));
  return { flat, indexOf, groups };
}

/** The trigger of the menu. A "/" may have spaces after it, as in Nuxt UI. */
export const suggestionTrigger = (char: string) => ({ char, filter: false as const, spaces: char === "/" });

/** Runs the item that `value` names: removes the trigger and the query, then runs the handler of its `kind`. */
export function runSuggestion(editor: Editor, handlers: EditorHandlers, flat: EditorSuggestionMenuItem[], value: string, match: { end: number, start: number }): void {
  const item = flat[Number(value)];
  if (!item?.kind || !editor.isEditable || item.disabled) return;
  const handler = handlers[item.kind];
  if (!handler) return;
  editor.chain().focus().deleteRange({ from: match.start, to: match.end }).run();
  handler.execute(editor, item).run();
}

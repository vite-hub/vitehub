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
const combiningMarks = /[\u0300-\u036f]/g;
const compactStrip = /[\s_-]/g;

interface PreparedForm {
  nfc: string;
  folded: string;
  fast: boolean;
  latinMask: number;
  requiredLatinMask: number;
  hasLatin: boolean;
  pureLatinAscii: boolean;
  hasNonLatin: boolean;
}

interface PreparedEntry {
  direct: PreparedForm;
  compact: PreparedForm | undefined;
}

interface CachedField {
  raw: unknown;
  len: number;
  entries: PreparedEntry[];
}

const strokedLatin = new Map<string, string>([
  ["\u00D0", "d"], ["\u00F0", "d"],
  ["\u00D8", "o"], ["\u00F8", "o"],
  ["\u0110", "d"], ["\u0111", "d"],
  ["\u0126", "h"], ["\u0127", "h"],
  ["\u0141", "l"], ["\u0142", "l"],
  ["\u0166", "t"], ["\u0167", "t"],
  ["\u0131", "i"],
]);

const ligatureBits = new Map<string, number>([
  ["\u00DF", 1 << 18], ["\u1E9E", 1 << 18],
  ["\u00C6", (1 << 0) | (1 << 4)], ["\u00E6", (1 << 0) | (1 << 4)],
  ["\u0152", (1 << 14) | (1 << 4)], ["\u0153", (1 << 14) | (1 << 4)],
  ["\u0132", (1 << 8) | (1 << 9)], ["\u0133", (1 << 8) | (1 << 9)],
]);

const ALL_LATIN_BITS = 0x3FFFFFF;
const charFoldCache = new Map<string, string | null>();
const itemFieldCache = new WeakMap<EditorSuggestionMenuItem, Map<string, CachedField>>();

function asciiLetterBit(code: number): number {
  if (code >= 65 && code <= 90) return 1 << (code - 65);
  if (code >= 97 && code <= 122) return 1 << (code - 97);
  return 0;
}

function nonAsciiLatinBits(ch: string, code: number): number {
  const lig = ligatureBits.get(ch);
  if (lig !== undefined) return lig;
  const stroked = strokedLatin.get(ch);
  if (stroked !== undefined) return asciiLetterBit(stroked.charCodeAt(0));
  if ((code >= 0x00C0 && code <= 0x024F) || (code >= 0x1E00 && code <= 0x1EFF)) {
    const base = ch.normalize("NFD").replace(combiningMarks, "");
    if (base.length === 1) {
      const bit = asciiLetterBit(base.charCodeAt(0));
      if (bit) return bit;
    }
    return ALL_LATIN_BITS;
  }
  if ((code >= 0xFF21 && code <= 0xFF3A) || (code >= 0xFF41 && code <= 0xFF5A) || (code >= 0xFB00 && code <= 0xFB06)) {
    return ALL_LATIN_BITS;
  }
  return 0;
}

function isLatinCode(code: number): boolean {
  return (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || (code >= 0x00C0 && code <= 0x024F)
    || (code >= 0x1E00 && code <= 0x1EFF)
    || (code >= 0xFF21 && code <= 0xFF3A)
    || (code >= 0xFF41 && code <= 0xFF5A);
}

function isNonLatinCode(code: number): boolean {
  return code >= 0x0370
    && !(code >= 0x1E00 && code <= 0x1EFF)
    && !(code >= 0x2000 && code <= 0x206F)
    && !(code >= 0xFF00 && code <= 0xFF60);
}

function foldNonAsciiChar(ch: string, code: number): string | null {
  const cached = charFoldCache.get(ch);
  if (cached !== undefined) return cached;
  let result: string | null = null;
  const stroked = strokedLatin.get(ch);
  if ((code >= 0x4E00 && code <= 0x9FFF) || (code >= 0xD800 && code <= 0xDFFF)) {
    result = ch;
  }
  else if (stroked !== undefined) {
    if (collator.compare(ch, stroked) === 0) result = stroked;
    else {
      const lower = ch.toLowerCase();
      if (lower.length === 1 && collator.compare(ch, lower) === 0) result = lower;
    }
  }
  else if ((code >= 0x00C0 && code <= 0x024F) || (code >= 0x1E00 && code <= 0x1EFF) || (code >= 0x0400 && code <= 0x04FF)) {
    const base = ch.normalize("NFD").replace(combiningMarks, "");
    if (base.length === 1) {
      const baseLower = base.toLowerCase();
      if (baseLower.length === 1 && collator.compare(ch, baseLower) === 0) {
        result = baseLower;
      }
      else {
        const lower = ch.toLowerCase();
        if (lower.length === 1 && collator.compare(ch, lower) === 0 && lower !== baseLower) {
          result = lower;
        }
      }
    }
  }
  charFoldCache.set(ch, result);
  return result;
}

function prepareForm(value: string): PreparedForm {
  if (asciiOnly.test(value)) {
    let latinMask = 0;
    for (let i = 0; i < value.length; i++) latinMask |= asciiLetterBit(value.charCodeAt(i));
    return {
      nfc: value,
      folded: canFoldAscii ? value.toLowerCase() : "",
      fast: canFoldAscii,
      latinMask,
      requiredLatinMask: canFoldAscii ? latinMask : 0,
      hasLatin: latinMask !== 0,
      pureLatinAscii: true,
      hasNonLatin: false,
    };
  }
  const nfc = value.normalize("NFC");
  let fast = canFoldAscii;
  let folded = "";
  let latinMask = 0;
  let requiredLatinMask = 0;
  let hasLatin = false;
  let pureLatinAscii = true;
  let hasNonLatin = false;
  for (let i = 0; i < nfc.length; i++) {
    const code = nfc.charCodeAt(i);
    if (code < 0x80) {
      const bit = asciiLetterBit(code);
      if (bit) {
        latinMask |= bit;
        if (canFoldAscii) requiredLatinMask |= bit;
        hasLatin = true;
      }
      if (fast) folded += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : nfc[i]!;
      continue;
    }
    const ch = nfc[i]!;
    if (isLatinCode(code)) hasLatin = true;
    latinMask |= nonAsciiLatinBits(ch, code);
    if (!(code < 0x0250 || (code >= 0x1E00 && code <= 0x1EFF))) pureLatinAscii = false;
    if (isNonLatinCode(code)) hasNonLatin = true;
    if (fast) {
      const mapped = foldNonAsciiChar(ch, code);
      if (mapped === null) {
        fast = false;
        folded = "";
      }
      else {
        folded += mapped;
      }
    }
  }
  return { nfc, folded, fast, latinMask, requiredLatinMask, hasLatin, pureLatinAscii, hasNonLatin };
}

function prepareEntry(text: string): PreparedEntry {
  const direct = prepareForm(text);
  const compactText = text.replace(compactStrip, "");
  const compact = compactText !== text ? prepareForm(compactText) : undefined;
  return { direct, compact };
}

function flattenStrings(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) flattenStrings(value[i], out);
  }
  else {
    out.push(String(value));
  }
}

function preparedField(item: EditorSuggestionMenuItem, field: string, value: unknown): PreparedEntry[] {
  let map = itemFieldCache.get(item);
  if (!map) {
    map = new Map();
    itemFieldCache.set(item, map);
  }
  const len = Array.isArray(value) ? value.length : -1;
  const cached = map.get(field);
  if (cached && cached.raw === value && cached.len === len) return cached.entries;
  const entries: PreparedEntry[] = [];
  if (typeof value === "string") {
    entries.push(prepareEntry(value));
  }
  else {
    const strings: string[] = [];
    flattenStrings(value, strings);
    for (let i = 0; i < strings.length; i++) entries.push(prepareEntry(strings[i]!));
  }
  map.set(field, { raw: value, len, entries });
  return entries;
}

function containsNormalized(text: string, search: string): boolean {
  if (!search) return true;
  for (let index = 0; index + search.length <= text.length; index++) {
    if (collator.compare(text.slice(index, index + search.length), search) === 0) return true;
  }
  return false;
}

function scoreForm(form: PreparedForm, queryForm: PreparedForm): number | undefined {
  if (form.fast && queryForm.fast) {
    const needle = queryForm.folded;
    if (!form.folded.includes(needle)) return undefined;
    if (form.folded.length === needle.length) return 0;
    if (form.folded.startsWith(needle)) return 1;
    return 2;
  }
  if (
    (queryForm.hasLatin && !form.hasLatin)
    || (queryForm.hasNonLatin && form.pureLatinAscii)
    || ((form.latinMask & queryForm.requiredLatinMask) !== queryForm.requiredLatinMask)
  ) return undefined;
  const text = form.nfc;
  const queryNfc = queryForm.nfc;
  if (!containsNormalized(text, queryNfc)) return undefined;
  if (containsNormalized(queryNfc, text)) return 0;
  if (collator.compare(text.slice(0, queryNfc.length), queryNfc) === 0) return 1;
  return 2;
}

function rank(items: EditorSuggestionMenuItem[], query: string, fields: string[]): EditorSuggestionMenuItem[] {
  if (!query) return items;
  const queryForm = prepareForm(query);
  const scored: Array<{ item: EditorSuggestionMenuItem, score: number }> = [];
  for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
    const item = items[itemIndex]!;
    let best = 3;
    for (let f = 0; f < fields.length && best > 0; f++) {
      const field = fields[f]!;
      const value = Reflect.get(item, field);
      if (value == null) continue;
      const entries = preparedField(item, field, value);
      for (let e = 0; e < entries.length && best > 0; e++) {
        const entry = entries[e]!;
        let found = scoreForm(entry.direct, queryForm) ?? 3;
        if (found > 0 && entry.compact) {
          const compactScore = scoreForm(entry.compact, queryForm);
          if (compactScore !== undefined && compactScore < found) found = compactScore;
        }
        if (found < best) best = found;
      }
    }
    if (best < 3) scored.push({ item, score: best });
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
  const rawGroups = groupsOf(items);
  const flat: EditorSuggestionMenuItem[] = [];
  const indexOf = new Map<EditorSuggestionMenuItem, number>();
  for (let g = 0; g < rawGroups.length; g++) {
    const group = rawGroups[g]!;
    for (let i = 0; i < group.length; i++) {
      const item = group[i]!;
      indexOf.set(item, flat.length);
      flat.push(item);
    }
  }
  const ranked = rank(flat, query, filterFields);
  const order = new Map<EditorSuggestionMenuItem, number>();
  const max = Math.min(limit, ranked.length);
  for (let i = 0; i < max; i++) order.set(ranked[i]!, i);
  const groups = rawGroups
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

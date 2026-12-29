import type { ChainedCommands, Command, Editor } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { NodeSelection, Selection } from "@tiptap/pm/state";

/**
 * What an editor menu item asks for. `kind` names the handler that runs it, and the other fields are its arguments:
 * the mark to toggle, the heading level, or the position of the block that the block menu acts on.
 */
export interface EditorItem {
  kind?: string;
  mark?: string;
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  pos?: number;
}

/** Runs one `kind` of item on an editor. The toolbar, the "/" menu, and the block menu read the same handlers. */
export interface EditorHandler {
  canExecute: (editor: Editor, item: EditorItem) => boolean;
  execute: (editor: Editor, item: EditorItem) => { run: () => unknown };
  isActive: (editor: Editor, item: EditorItem) => boolean;
  isDisabled?: (editor: Editor, item: EditorItem) => boolean;
}

export type EditorHandlers = Record<string, EditorHandler>;

/**
 * The key that the editor parts read their handlers from, as a `Ref<EditorHandlers>`. It is the string that Nuxt UI's
 * editor components inject, so one `provide()` serves both sets.
 */
export const editorHandlersKey = "editorHandlers";

interface EditorStateFlags {
  hasImageSelected?: boolean;
  inCode?: boolean;
  active?: Map<string, boolean>;
  can?: Map<string, boolean>;
}

const stateFlags = new WeakMap<Editor["state"], EditorStateFlags>();
const extensionNamesCache = new WeakMap<Editor, { extensions: unknown, names: Set<string> }>();

function flagsOf(state: Editor["state"]): EditorStateFlags {
  let flags = stateFlags.get(state);
  if (!flags) {
    flags = {};
    stateFlags.set(state, flags);
  }
  return flags;
}

function cachedActive(editor: Editor, key: string, compute: () => boolean): boolean {
  const flags = flagsOf(editor.state);
  let active = flags.active;
  if (!active) {
    active = new Map();
    flags.active = active;
  }
  const cached = active.get(key);
  if (cached !== undefined) return cached;
  const result = compute();
  active.set(key, result);
  return result;
}

function cachedCan(editor: Editor, key: string, compute: () => boolean): boolean {
  const flags = flagsOf(editor.state);
  let can = flags.can;
  if (!can) {
    can = new Map();
    flags.can = can;
  }
  const cached = can.get(key);
  if (cached !== undefined) return cached;
  const result = compute();
  can.set(key, result);
  return result;
}

function isNodeTypeSelected(editor: Editor, types: string[]): boolean {
  const { selection, doc } = editor.state;
  const { $from, to } = selection;
  if ($from.pos === to) {
    for (let depth = $from.depth; depth >= 1; depth--) {
      if (types.includes($from.node(depth).type.name)) return true;
    }
    return false;
  }
  if (selection instanceof NodeSelection && types.includes(selection.node.type.name)) return true;
  let found = false;
  doc.nodesBetween($from.pos, to, (node) => {
    if (found) return false;
    if (types.includes(node.type.name)) {
      found = true;
      return false;
    }
  });
  return found;
}

function hasExtension(editor: Editor, name: string): boolean {
  const extensions = editor.extensionManager.extensions;
  let cached = extensionNamesCache.get(editor);
  if (!cached || cached.extensions !== extensions) {
    cached = { extensions, names: new Set(extensions.map(extension => extension.name)) };
    extensionNamesCache.set(editor, cached);
  }
  return cached.names.has(name);
}

function hasImageSelected(editor: Editor): boolean {
  const flags = flagsOf(editor.state);
  if (flags.hasImageSelected === undefined) {
    flags.hasImageSelected = Boolean(editor.state.schema.nodes.image) && isNodeTypeSelected(editor, ["image"]);
  }
  return flags.hasImageSelected;
}

function isInCode(editor: Editor): boolean {
  const flags = flagsOf(editor.state);
  if (flags.inCode === undefined) flags.inCode = cachedActive(editor, "mark:code", () => editor.isActive("code"));
  return flags.inCode;
}

const blocked = (editor: Editor): boolean => hasImageSelected(editor) || isInCode(editor);

function blockHandler(name: string, toggle: (chain: ChainedCommands) => ChainedCommands, can: (editor: Editor) => boolean): EditorHandler {
  return {
    canExecute: editor => cachedCan(editor, name, () => can(editor)),
    execute: editor => toggle(editor.chain().focus()),
    isActive: editor => cachedActive(editor, name, () => editor.isActive(name)),
    isDisabled: blocked,
  };
}

const listItemTypes = ["bulletList", "orderedList"] as const;

function selectedTaskList(selection: Selection) {
  if (selection instanceof NodeSelection && selection.node.type.name === "taskList") {
    return { list: selection.node, from: selection.from, first: 0, end: selection.node.childCount };
  }
  const { $from, $to } = selection;
  const range = $from.blockRange($to, node => node.type.name === "taskList");
  if (!range) return;
  return { list: range.parent, from: $from.before(range.depth), first: range.startIndex, end: range.endIndex };
}

function convertTasks(type: (typeof listItemTypes)[number]): Command {
  return ({ tr, dispatch, state }) => {
    const tasks = selectedTaskList(tr.selection);
    if (!tasks) return false;
    const { list, from, first, end } = tasks;
    const items = list.content.content;
    const { listItem, [type]: targetList } = state.schema.nodes;
    if (!listItem || !targetList) return false;
    const selected = items.slice(first, end);
    if (!selected.length || selected.some(item => !listItem.validContent(item.content))) return false;
    const before = first ? list.copy(Fragment.from(items.slice(0, first))) : null;
    const after = end < items.length ? list.copy(Fragment.from(items.slice(end))) : null;
    const converted = targetList.create(null, selected.map(item => listItem.create(null, item.content)));
    const replacement = Fragment.from([...(before ? [before] : []), converted, ...(after ? [after] : [])]);
    const $from = tr.doc.resolve(from);
    const index = $from.index();
    if (!$from.parent.canReplace(index, index + 1, replacement)) return false;
    if (dispatch) {
      tr.replaceWith(from, from + list.nodeSize, replacement);
      const lastItemEnd = from + (before?.nodeSize ?? 0) + converted.nodeSize - 2;
      tr.setSelection(Selection.findFrom(tr.doc.resolve(lastItemEnd), -1, true) ?? tr.selection);
    }
    return true;
  };
}

function listHandler(type: (typeof listItemTypes)[number]): EditorHandler {
  const toggle = (chain: ChainedCommands) => (type === "bulletList" ? chain.toggleBulletList() : chain.toggleOrderedList());
  const inAnyList = (editor: Editor) => listItemTypes.some(name => hasExtension(editor, name) && cachedActive(editor, name, () => editor.isActive(name)));
  return {
    canExecute: editor => cachedCan(editor, type, () => selectedTaskList(editor.state.selection)
      ? editor.can().command(convertTasks(type))
      : (type === "bulletList" ? editor.can().toggleBulletList() : editor.can().toggleOrderedList()) || cachedActive(editor, "listItem", () => editor.isActive("listItem")) || inAnyList(editor)),
    execute: (editor) => {
      const { selection } = editor.state;
      let chain = editor.chain().focus();
      if (selectedTaskList(selection)) return chain.command(convertTasks(type)).selectTextblockEnd();
      if (selection instanceof NodeSelection) {
        const first = selection.node.firstChild?.firstChild;
        const last = selection.node.lastChild?.lastChild;
        const from = first ? selection.from + first.nodeSize : selection.from + 1;
        const to = last ? selection.to - last.nodeSize : selection.to - 1;
        chain = chain.setTextSelection({ from, to }).clearNodes();
      }
      const lift = (current: ChainedCommands) => {
        let result = current.liftListItem("listItem");
        for (const name of listItemTypes) if (hasExtension(editor, name)) result = result.lift(name);
        return result;
      };
      if (editor.isActive(type)) return lift(chain).selectTextblockEnd();
      if (inAnyList(editor)) return toggle(lift(chain)).selectTextblockEnd();
      return toggle(chain).selectTextblockEnd();
    },
    isActive: editor => cachedActive(editor, type, () => editor.isActive(type)),
    isDisabled: editor => !hasExtension(editor, type) || blocked(editor),
  };
}

function blockAt(editor: Editor, item: EditorItem) {
  const node = item.pos == null ? null : editor.state.doc.nodeAt(item.pos);
  return node && item.pos != null ? { node, pos: item.pos } : undefined;
}

function moveHandler(direction: "up" | "down"): EditorHandler {
  const target = (editor: Editor, item: EditorItem) => {
    const block = blockAt(editor, item);
    if (!block) return undefined;
    const $pos = editor.state.doc.resolve(block.pos);
    const index = $pos.index();
    if (direction === "up" ? index <= 0 : index >= $pos.parent.childCount - 1) return undefined;
    const neighbor = $pos.parent.child(direction === "up" ? index - 1 : index + 1);
    return { ...block, to: direction === "up" ? block.pos - neighbor.nodeSize : block.pos + neighbor.nodeSize };
  };
  return {
    canExecute: (editor, item) => Boolean(target(editor, item)),
    execute: (editor, item) => {
      const move = target(editor, item);
      if (!move) return editor.chain();
      return editor.chain().focus().deleteRange({ from: move.pos, to: move.pos + move.node.nodeSize }).insertContentAt(move.to, move.node.toJSON());
    },
    isActive: () => false,
  };
}

/**
 * The handlers of the item kinds that ViteHub's editors use: `mark` (with `mark`), `heading` (with `level`),
 * `paragraph`, `blockquote`, `codeBlock`, `horizontalRule`, `bulletList`, `orderedList`, and, for the block at `pos`,
 * `duplicate`, `delete`, `moveUp`, `moveDown`, and `suggestion` (opens the "/" menu below it). They match Nuxt UI's
 * `createHandlers()` for these kinds. Spread your own over them for other kinds.
 */
export function createEditorHandlers(): EditorHandlers {
  return {
    mark: {
      canExecute: (editor, { mark = "" }) => cachedCan(editor, `mark:${mark}`, () => editor.can().toggleMark(mark)),
      execute: (editor, { mark = "" }) => editor.chain().focus().toggleMark(mark),
      isActive: (editor, { mark = "" }) => cachedActive(editor, `mark:${mark}`, () => editor.isActive(mark)),
      isDisabled: (editor, { mark = "" }) => !editor.schema.marks[mark] || hasImageSelected(editor),
    },
    heading: {
      canExecute: (editor, { level = 1 }) => cachedCan(editor, `heading:${level}`, () => editor.can().toggleHeading({ level })),
      execute: (editor, { level = 1 }) => editor.chain().focus().toggleHeading({ level }),
      isActive: (editor, item) => cachedActive(editor, `heading:${item.level ?? ""}`, () => editor.isActive("heading", { level: item.level })),
      isDisabled: (editor) => {
        const { selection } = editor.state;
        return (selection instanceof NodeSelection && selection.node.type.name === "image") || isInCode(editor);
      },
    },
    paragraph: blockHandler("paragraph", chain => chain.setParagraph(), editor => editor.can().setParagraph()),
    blockquote: blockHandler("blockquote", chain => chain.toggleBlockquote(), editor => editor.can().toggleBlockquote()),
    codeBlock: blockHandler("codeBlock", chain => chain.toggleCodeBlock(), editor => editor.can().toggleCodeBlock()),
    horizontalRule: blockHandler("horizontalRule", chain => chain.setHorizontalRule(), editor => editor.can().setHorizontalRule()),
    bulletList: listHandler("bulletList"),
    orderedList: listHandler("orderedList"),
    duplicate: {
      canExecute: (editor, item) => Boolean(blockAt(editor, item)),
      execute: (editor, item) => {
        const block = blockAt(editor, item);
        return block ? editor.chain().focus().insertContentAt(block.pos + block.node.nodeSize, block.node.toJSON()) : editor.chain();
      },
      isActive: () => false,
    },
    delete: {
      canExecute: (editor, item) => Boolean(blockAt(editor, item)),
      execute: (editor, item) => {
        const block = blockAt(editor, item);
        return block ? editor.chain().focus().deleteRange({ from: block.pos, to: block.pos + block.node.nodeSize }) : editor.chain();
      },
      isActive: () => false,
    },
    moveUp: moveHandler("up"),
    moveDown: moveHandler("down"),
    suggestion: {
      canExecute: () => true,
      execute: (editor, item) => {
        const slash = { content: [{ text: "/", type: "text" }], type: "paragraph" };
        const block = blockAt(editor, item);
        if (block) return editor.chain().focus().insertContentAt(block.pos + block.node.nodeSize, slash);
        const { $from } = editor.state.selection;
        return editor.chain().focus().insertContentAt($from.before($from.depth) + $from.node($from.depth).nodeSize, slash);
      },
      isActive: () => false,
    },
  };
}

/** A menu entry that `mapEditorItems()` reads: an editor item, or a label or separator, with any menu fields. */
export type EditorMenuEntry = EditorItem & { type?: "label" | "separator" | "link" | "checkbox", children?: EditorMenuEntry[] | EditorMenuEntry[][], [field: string]: unknown };

/** An entry after `mapEditorItems()`: what the editor item says it is, as a dropdown menu entry. */
export type MappedEditorMenuEntry = EditorMenuEntry & { active?: boolean, disabled?: boolean, onSelect?: () => void };

const defaultHandlers = createEditorHandlers();

/**
 * Turns editor items into dropdown menu entries: each item with a known `kind` gets `active`, `disabled`, and an
 * `onSelect` that runs its handler, as Nuxt UI's `mapEditorItems()` does. Groups and `children` keep their shape.
 */
export function mapEditorItems(editor: Editor, items: EditorMenuEntry[], handlers?: EditorHandlers): MappedEditorMenuEntry[];
export function mapEditorItems(editor: Editor, items: EditorMenuEntry[][], handlers?: EditorHandlers): MappedEditorMenuEntry[][];
export function mapEditorItems(editor: Editor, items: EditorMenuEntry[] | EditorMenuEntry[][], handlers?: EditorHandlers): MappedEditorMenuEntry[] | MappedEditorMenuEntry[][] {
  const all = handlers ? { ...defaultHandlers, ...handlers } : defaultHandlers;
  const map = (group: EditorMenuEntry[]): MappedEditorMenuEntry[] => group.filter(Boolean).map((entry) => {
    if (entry.type) return entry;
    const { children, ...rest } = entry;
    const mappedChildren = children?.length ? (Array.isArray(children[0]) ? (children as EditorMenuEntry[][]).map(map) : map(children as EditorMenuEntry[])) : undefined;
    const handler = entry.kind ? all[entry.kind] : undefined;
    if (!handler) return { ...rest, children: mappedChildren };
    const disabled = () => !editor.isEditable || Boolean(handler.isDisabled?.(editor, entry)) || !handler.canExecute(editor, entry);
    return {
      ...rest,
      active: handler.isActive(editor, entry),
      children: mappedChildren,
      disabled: disabled(),
      onSelect: () => {
        if (!disabled()) handler.execute(editor, entry).run();
      },
    };
  });
  return items.length && Array.isArray(items[0]) ? (items as EditorMenuEntry[][]).map(map) : map(items as EditorMenuEntry[]);
}

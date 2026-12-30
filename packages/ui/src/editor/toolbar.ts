import type { Editor } from "@tiptap/core";
import type { PluginKey } from "@tiptap/pm/state";
import type { EditorHandlers, EditorItem } from "./handlers.ts";

/** A tooltip as Nuxt UI's toolbar items take it: its text, and its keys, such as `["meta", "b"]`. */
export interface EditorToolbarTooltip { text?: string, kbds?: string[] }

/** A dropdown entry of a toolbar item: an editor item, a label, or a separator. */
export type EditorToolbarMenuEntry = EditorItem & {
  type?: "label" | "separator";
  label?: string;
  icon?: string;
  disabled?: boolean;
  onSelect?: (event: Event) => void;
};

/** A toolbar item: an editor item, a button with `onClick`, a dropdown with `items`, or a named slot with `slot`. */
export type EditorToolbarItem = EditorItem & {
  "aria-label"?: string;
  label?: string;
  icon?: string;
  trailingIcon?: string;
  tooltip?: EditorToolbarTooltip;
  slot?: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: ((event: MouseEvent) => void) | Array<(event: MouseEvent) => void>;
  items?: EditorToolbarMenuEntry[] | EditorToolbarMenuEntry[][];
  content?: { align?: "start" | "center" | "end", side?: "top" | "right" | "bottom" | "left", sideOffset?: number };
  ui?: { content?: string };
};

type Entry = EditorToolbarItem | EditorToolbarMenuEntry;

const isGroups = <T>(items: T[] | T[][]): items is T[][] => items.length > 0 && Array.isArray(items[0]);

/** Items as groups: a flat list is one group. */
export const groupsOf = <T>(items: T[] | T[][] | undefined): T[][] => (!items?.length ? [] : isGroups(items) ? items : [items]);

/** The keys of a tooltip as the shortcut text of ui-sdk, where `meta` is `mod`. */
export const shortcutOf = (kbds: string[] | undefined): string | undefined => kbds?.length ? kbds.map(key => (key === "meta" ? "mod" : key)).join("+") : undefined;

export function isItemActive(handlers: EditorHandlers, editor: Editor, item: Entry): boolean {
  if (!editor.isEditable) return false;
  if ("items" in item && item.items?.length) {
    const groups = groupsOf(item.items);
    for (let g = 0; g < groups.length; g++) {
      const group = groups[g]!;
      for (let i = 0; i < group.length; i++) {
        if (isItemActive(handlers, editor, group[i]!)) return true;
      }
    }
    return false;
  }
  if (!item.kind) return ("active" in item && item.active) || false;
  return handlers[item.kind]?.isActive(editor, item) ?? false;
}

export function isItemDisabled(handlers: EditorHandlers, editor: Editor, item: Entry): boolean {
  if (!editor.isEditable) return true;
  if ("items" in item && item.items?.length) {
    const groups = groupsOf(item.items);
    let hasActionable = false;
    for (let g = 0; g < groups.length; g++) {
      const group = groups[g]!;
      for (let i = 0; i < group.length; i++) {
        const entry = group[i]!;
        if (entry.type === "separator" || entry.type === "label") continue;
        hasActionable = true;
        if (!isItemDisabled(handlers, editor, entry)) return false;
      }
    }
    return !hasActionable || true;
  }
  if (!item.kind) return item.disabled ?? false;
  const handler = handlers[item.kind];
  if (!handler) return false;
  return Boolean(handler.isDisabled?.(editor, item)) || !handler.canExecute(editor, item);
}

/** Runs an item: its editor handler, or the `onClick` of an item that has none. A dropdown runs nothing itself. */
export function runItem(handlers: EditorHandlers, editor: Editor, item: Entry, event: Event): void {
  if (!editor.isEditable || isItemDisabled(handlers, editor, item)) return;
  if (!item.kind || ("items" in item && item.items)) {
    if ("onClick" in item && item.onClick) for (const run of [item.onClick].flat()) run(event instanceof MouseEvent ? event : new MouseEvent(event.type));
    return;
  }
  handlers[item.kind]?.execute(editor, item).run();
}

/** What a toolbar button shows: a dropdown takes the icon and label of its active entry. */
export function itemContent(handlers: EditorHandlers, editor: Editor, item: EditorToolbarItem): { icon?: string, label?: string, trailingIcon?: string } {
  let child: EditorToolbarMenuEntry | undefined;
  if (item.items?.length) {
    const groups = groupsOf(item.items);
    outer: for (let g = 0; g < groups.length; g++) {
      const group = groups[g]!;
      for (let i = 0; i < group.length; i++) {
        const entry = group[i]!;
        if (entry.kind && isItemActive(handlers, editor, entry)) {
          child = entry;
          break outer;
        }
      }
    }
  }
  return {
    icon: child?.icon ?? item.icon,
    label: item.label !== undefined && child?.label ? child.label : item.label,
    trailingIcon: item.trailingIcon,
  };
}

/** The accessible name of an item with no visible label. */
export const itemName = (item: EditorToolbarItem): string | undefined => item["aria-label"] ?? (item.label ? undefined : item.tooltip?.text);

export interface BubbleOptionsInput {
  editor: Editor;
  pluginKey: PluginKey | string;
  /** Called when the toolbar shows or hides, so the framework renders the buttons only while it is visible. */
  visible: (visible: boolean) => void;
  /** Runs a callback once the framework has drawn the buttons. */
  afterRender: (run: () => void) => void;
  options?: Record<string, unknown>;
}

/** The options of Tiptap's bubble menu: the offset, the padding, and a new position once the buttons are drawn. */
export function bubbleOptions({ editor, pluginKey, visible, afterRender, options }: BubbleOptionsInput): Record<string, unknown> {
  const onShow = typeof options?.onShow === "function" ? options.onShow : undefined;
  const onHide = typeof options?.onHide === "function" ? options.onHide : undefined;
  return {
    offset: 8,
    shift: { padding: 8 },
    ...options,
    onShow: () => {
      visible(true);
      onShow?.();
      afterRender(() => {
        if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(pluginKey, "updatePosition"));
      });
    },
    onHide: () => {
      visible(false);
      onHide?.();
    },
  };
}

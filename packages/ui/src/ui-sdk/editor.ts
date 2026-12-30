import type { Editor } from "@tiptap/core";
import DragHandle from "@tiptap/extension-drag-handle-vue-3";
import { PluginKey } from "@tiptap/pm/state";
import { BubbleMenu as TiptapBubbleMenu } from "@tiptap/vue-3/menus";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/vue/menu";
import { Toggle, ToggleIcon } from "@ui-sdk/vue/toggle";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "@ui-sdk/vue/toolbar";
import { Tooltip, TooltipContent, TooltipShortcut, TooltipTrigger } from "@ui-sdk/vue/tooltip";
import {
  type TextEditorAdapter,
  TriggerMenu,
  TriggerMenuContent,
  TriggerMenuGroup,
  TriggerMenuGroupLabel,
  TriggerMenuItem,
  TriggerMenuItemIcon,
  TriggerMenuList,
  TriggerMenuSeparator,
  TriggerMenuStatus,
} from "@ui-sdk/vue/trigger-menu";
import { type Component, computed, defineComponent, getCurrentInstance, h, inject, nextTick, onBeforeUnmount, onMounted, type PropType, type Ref, ref, shallowRef, type VNode } from "vue";

import { useViteHubUIIcons } from "../internal/config-base.ts";
import { createEditorHandlers, type EditorHandlers, editorHandlersKey } from "../editor/handlers.ts";
import { dragHandleClass, dragHandlePosition, type EditorDragHandleNode, followPlace, nodeAt, selectBlock } from "../editor/drag-handle.ts";
import { type EditorSuggestionMenuItem, runSuggestion, suggestionGroups, suggestionTrigger, tiptapAdapter } from "../editor/suggestions.ts";
import { bubbleOptions, type EditorToolbarItem, type EditorToolbarMenuEntry, groupsOf, isItemActive, isItemDisabled, itemContent, itemName, runItem, shortcutOf } from "../editor/toolbar.ts";
import { ViteHubButton, ViteHubIcon } from "./stand-ins.ts";

const ToggleButton: Component = Toggle;
const ToggleButtonIcon: Component = ToggleIcon;
const Bar: Component = Toolbar;
const BarButton: Component = ToolbarButton;
const BarGroup: Component = ToolbarGroup;
const BarSeparator: Component = ToolbarSeparator;
const Tip: Component = Tooltip;
const TipTrigger: Component = TooltipTrigger;
const TipContent: Component = TooltipContent;
const TipShortcut: Component = TooltipShortcut;
const DropdownMenu: Component = Menu;
const DropdownTrigger: Component = MenuTrigger;
const DropdownContent: Component = MenuContent;
const DropdownItem: Component = MenuItem;
const SlashMenu: Component = TriggerMenu;
const SlashContent: Component = TriggerMenuContent;
const SlashList: Component = TriggerMenuList;
const SlashItem: Component = TriggerMenuItem;
const SlashStatus: Component = TriggerMenuStatus;
const BlockHandle: Component = DragHandle;
const BubbleMenu: Component = TiptapBubbleMenu;

function useHandlers(): Ref<EditorHandlers> {
  return inject<Ref<EditorHandlers>>(editorHandlersKey, computed(createEditorHandlers), true);
}

export type { EditorToolbarTooltip } from "../editor/toolbar.ts";
export type { EditorDragHandleNode, EditorSuggestionMenuItem, EditorToolbarItem, EditorToolbarMenuEntry };
export { tiptapAdapter };

/** Nuxt UI's editor toolbar, in its `fixed` and `bubble` layouts, on ui-sdk's `Toolbar`, `Toggle`, and `Menu`. */
export const EditorToolbar = defineComponent({
  name: "EditorToolbar",
  inheritAttrs: false,
  props: {
    editor: { required: true, type: Object as PropType<Editor> },
    items: { default: () => [], type: Array as PropType<EditorToolbarItem[] | EditorToolbarItem[][]> },
    layout: { default: "fixed", type: String as PropType<"bubble" | "fixed"> },
    size: { default: "sm", type: String },
    /** For the `bubble` layout, as Tiptap's `BubbleMenu` takes them. */
    appendTo: { default: undefined, type: [Object, Function] as PropType<HTMLElement | (() => HTMLElement)> },
    getReferencedVirtualElement: { default: undefined, type: Function as PropType<() => { getBoundingClientRect: () => DOMRect } | null> },
    options: { default: undefined, type: Object as PropType<Record<string, unknown>> },
    pluginKey: { default: undefined, type: [String, Object] as PropType<string | PluginKey> },
    resizeDelay: { default: undefined, type: Number },
    shouldShow: { default: undefined, type: Function as PropType<(props: { editor: Editor, state: Editor["state"], view: Editor["view"], from: number, to: number }) => boolean> },
    updateDelay: { default: undefined, type: Number },
    ui: { default: () => ({}), type: Object as PropType<{ root?: string, base?: string, group?: string, separator?: string }> },
  },
  setup(props, { attrs, slots }) {
    const handlers = useHandlers();
    const icons = useViteHubUIIcons();
    const defaultPluginKey = new PluginKey("bubbleMenu");
    const bubbleVisible = ref(false);
    const openMenus = ref<Record<string, boolean>>({});
    const resolvedPluginKey = () => props.pluginKey ?? defaultPluginKey;

    const isActive = (item: EditorToolbarItem | EditorToolbarMenuEntry): boolean => isItemActive(handlers.value, props.editor, item);
    const isDisabled = (item: EditorToolbarItem | EditorToolbarMenuEntry): boolean => isItemDisabled(handlers.value, props.editor, item);
    const onClick = (event: MouseEvent | Event, item: EditorToolbarItem | EditorToolbarMenuEntry): void => runItem(handlers.value, props.editor, item, event);

    const renderContent = (icon: string | undefined, label: string | undefined, trailingIcon: string | undefined, toggle = false) => {
      const glyph = icon ? h(ViteHubIcon, { name: icon }) : null;
      return [
        toggle && glyph ? h(ToggleButtonIcon, () => glyph) : glyph,
        label ? h("span", { "data-slot": "editor-toolbar-label" }, label) : null,
        trailingIcon ? h(ViteHubIcon, { "data-slot": "editor-toolbar-trailing-icon", name: trailingIcon }) : null,
      ];
    };
    const content = (item: EditorToolbarItem, toggle = false) => {
      const { icon, label, trailingIcon } = item.items?.length ? itemContent(handlers.value, props.editor, item) : item;
      return renderContent(icon, label, trailingIcon, toggle);
    };
    const dropdownState = (item: EditorToolbarItem, groups: EditorToolbarMenuEntry[][]) => {
      let activeChild: EditorToolbarMenuEntry | undefined;
      if (props.editor.isEditable) {
        outer: for (let g = 0; g < groups.length; g++) {
          const group = groups[g]!;
          for (let i = 0; i < group.length; i++) {
            const entry = group[i]!;
            if (isActive(entry)) {
              activeChild = entry;
              break outer;
            }
          }
        }
      }
      return {
        active: activeChild !== undefined,
        icon: activeChild?.kind ? (activeChild.icon ?? item.icon) : item.icon,
        label: activeChild?.kind && item.label !== undefined && activeChild.label ? activeChild.label : item.label,
        trailingIcon: item.trailingIcon,
      };
    };
    const named = (item: EditorToolbarItem) => ({ "aria-label": itemName(item) });

    const withTooltip = (item: EditorToolbarItem, disabled: boolean, control: (trigger: Record<string, unknown>) => VNode): VNode => {
      if (!item.tooltip?.text) return control({});
      const shortcut = shortcutOf(item.tooltip.kbds);
      return h(Tip, { disabled, shortcut, type: "description" }, () => [
        h(TipTrigger, null, { render: ({ props: trigger }: { props: Record<string, unknown> }) => control(trigger) }),
        h(TipContent, { sideOffset: 6 }, () => [item.tooltip?.text, shortcut ? h(TipShortcut) : null]),
      ]);
    };

    const menuEntry = (entry: EditorToolbarMenuEntry, index: number) => {
      if (entry.type === "label") return h(MenuGroupLabel, { key: index }, () => entry.label);
      if (entry.type === "separator") return h(MenuSeparator, { key: index });
      const active = Boolean(entry.kind) && isActive(entry);
      return h(DropdownItem, {
        "data-active": active ? "" : undefined,
        disabled: isDisabled(entry),
        key: index,
        label: entry.label,
        onSelect: (event: Event) => (entry.kind ? onClick(event, entry) : entry.onSelect?.(event)),
      }, () => [
        entry.icon ? h(MenuItemIcon, () => h(ViteHubIcon, { name: entry.icon })) : null,
        h("span", entry.label),
        active ? h(ViteHubIcon, { "data-slot": "editor-toolbar-check", name: icons.value.check }) : null,
      ]);
    };

    const control = (item: EditorToolbarItem, index: number, groupIndex: number): VNode | VNode[] | undefined => {
      const slot = slots[item.slot ?? "item"];
      if (slot) return slot({ index, isActive, isDisabled, item, onClick });
      const data = { "data-size": props.size, key: index };
      const disabled = isDisabled(item);
      if (item.items?.length) {
        const groups = groupsOf(item.items);
        const menuKey = `${groupIndex}:${index}`;
        const { active, icon, label, trailingIcon } = dropdownState(item, groups);
        return h(DropdownMenu, {
          key: index,
          onOpenChange: (open: boolean) => { openMenus.value[menuKey] = open; },
        }, () => [
          withTooltip(item, disabled, trigger => h(BarButton, { ...data, disabled }, {
            render: ({ props: button }: { props: Record<string, unknown> }) => h(DropdownTrigger, { ...trigger, ...button, ...named(item), "data-active": active ? "" : undefined, "data-slot": "toggle" }, () => renderContent(icon, label, trailingIcon)),
          })),
          h(DropdownContent, { align: item.content?.align ?? "start", class: item.ui?.content, side: item.content?.side, sideOffset: item.content?.sideOffset ?? 8 }, () => (
            openMenus.value[menuKey]
              ? groups.flatMap((group, gIndex) => [
                  gIndex ? h(MenuSeparator, { key: `separator-${gIndex}` }) : null,
                  h(MenuGroup, { key: `group-${gIndex}` }, () => group.map(menuEntry)),
                ])
              : []
          )),
        ]);
      }
      if (item.kind) {
        return withTooltip(item, disabled, trigger => h(ToggleButton, {
          ...trigger,
          ...data,
          ...named(item),
          disabled,
          pressed: isActive(item),
          onPressedChange: (_pressed: boolean, details: { event?: Event }) => onClick(details.event ?? new Event("click"), item),
        }, () => content(item, true)));
      }
      return withTooltip(item, disabled, trigger => h(BarButton, {
        ...trigger,
        ...data,
        ...named(item),
        "data-active": isActive(item) ? "" : undefined,
        "data-slot": "toggle",
        disabled,
        onClick: (event: MouseEvent) => onClick(event, item),
      }, () => content(item)));
    };

    const renderBar = (baseClass: unknown, rootAttrs: Record<string, unknown>, includeRootAttrs: boolean) => {
      const groups = groupsOf(props.items);
      return h(Bar, {
        "aria-label": "Formatting",
        ...(includeRootAttrs ? rootAttrs : {}),
        class: ["vh-editor-toolbar", props.ui.base, baseClass],
        "data-layout": props.layout,
      }, () => groups.flatMap((group, groupIndex) => [
        h(BarGroup, { class: props.ui.group, key: `group-${groupIndex}` }, () => group.map((item, index) => control(item, index, groupIndex))),
        groupIndex < groups.length - 1 ? h(BarSeparator, { class: props.ui.separator, key: `separator-${groupIndex}` }) : null,
      ]));
    };

    return () => {
      const { class: baseClass, ...rootAttrs } = attrs;
      if (props.layout !== "bubble") {
        void props.editor.state;
        return renderBar(baseClass, rootAttrs, true);
      }
      const visible = bubbleVisible.value;
      if (visible) void props.editor.state;
      return h(BubbleMenu, {
        ...rootAttrs,
        appendTo: props.appendTo,
        class: ["vh-editor-toolbar-root", props.ui.root],
        editor: props.editor,
        getReferencedVirtualElement: props.getReferencedVirtualElement,
        options: bubbleOptions({
          editor: props.editor,
          pluginKey: resolvedPluginKey(),
          visible: shown => (bubbleVisible.value = shown),
          afterRender: run => void nextTick(() => bubbleVisible.value && run()),
          options: props.options,
        }),
        pluginKey: resolvedPluginKey(),
        resizeDelay: props.resizeDelay,
        shouldShow: props.shouldShow ?? null,
        tabindex: -1,
        updateDelay: props.updateDelay,
      }, () => (visible ? renderBar(baseClass, rootAttrs, false) : null));
    };
  },
});

/**
 * Nuxt UI's editor suggestion menu on ui-sdk's `TriggerMenu`. Typing `char` opens a list at the caret, the text after
 * it filters `items` with Nuxt UI's ranking, the arrow keys move the highlight and wrap, Enter or Tab runs it, and
 * Escape closes the list until the trigger is typed again. The caret stays in the editor, which points at the list
 * with `aria-controls` and `aria-activedescendant`.
 */
export const EditorSuggestionMenu = defineComponent({
  name: "EditorSuggestionMenu",
  inheritAttrs: false,
  props: {
    editor: { required: true, type: Object as PropType<Editor> },
    items: { default: () => [], type: Array as PropType<EditorSuggestionMenuItem[] | EditorSuggestionMenuItem[][]> },
    char: { default: "/", type: String },
    filterFields: { default: () => ["label"], type: Array as PropType<string[]> },
    limit: { default: 42, type: Number },
    ui: { default: () => ({}), type: Object as PropType<{ content?: string }> },
  },
  setup(props, { attrs }) {
    const handlers = useHandlers();
    const query = ref("");
    const adapter = shallowRef<TextEditorAdapter>();
    onMounted(() => {
      if (!props.editor.isDestroyed) adapter.value = tiptapAdapter(props.editor);
    });

    const shown = computed(() => suggestionGroups({ items: props.items, query: query.value, filterFields: props.filterFields, limit: props.limit }));
    const triggers = computed(() => [suggestionTrigger(props.char)]);

    const onSelect = (value: string, details: { match: { end: number, start: number }, preventDefault: () => void }) => {
      details.preventDefault();
      runSuggestion(props.editor, handlers.value, shown.value.flat, value, details.match);
    };

    return () => h(SlashMenu, {
      editor: adapter.value,
      loop: true,
      triggers: triggers.value,
      onQueryChange: (next: string) => (query.value = next),
      onSelect,
    }, () => [
      h(SlashStatus, { class: "vh-editor-suggestion-menu__status" }),
      h(SlashContent, {
        ...attrs,
        align: "start",
        class: ["vh-editor-suggestion-menu", props.ui.content, attrs.class],
        collisionPadding: 8,
        side: "bottom",
        sideOffset: 8,
      }, () => h(SlashList, { "aria-label": "Insert block" }, () => shown.value.groups.flatMap((group, groupIndex) => [
        groupIndex ? h(TriggerMenuSeparator, { key: `separator-${groupIndex}` }) : null,
        h(TriggerMenuGroup, { key: `group-${groupIndex}` }, () => group.map((item, index) => {
          if (item.type === "label") return h(TriggerMenuGroupLabel, { class: item.class, key: `label-${index}` }, () => item.label);
          if (item.type === "separator") return h(TriggerMenuSeparator, { key: `separator-${index}` });
          const value = String(shown.value.indexOf.get(item) ?? -1);
          return h(SlashItem, { class: item.class, disabled: item.disabled, key: value, keywords: item.keywords, label: item.label, value }, () => [
            item.icon ? h(TriggerMenuItemIcon, () => h(ViteHubIcon, { name: item.icon })) : null,
            h("span", { "data-slot": "editor-suggestion-text" }, [
              h("span", { "data-slot": "editor-suggestion-label" }, item.label),
              item.description ? h("span", { "data-slot": "editor-suggestion-description" }, item.description) : null,
            ]),
          ]);
        })),
      ]))),
    ]);
  },
});

/**
 * Nuxt UI's editor drag handle: a handle beside the block under the pointer, which drags the block to move it. A press
 * selects the block and emits `nodeChange`. The default slot replaces the button and gets `onClick`, which selects the
 * block and returns it, and `ui.handle()`, the class of a handle button.
 */
export const EditorDragHandle = defineComponent({
  name: "EditorDragHandle",
  inheritAttrs: false,
  props: {
    editor: { required: true, type: Object as PropType<Editor> },
    icon: { default: undefined, type: String },
    nested: { default: false, type: [Boolean, Object] as PropType<boolean | Record<string, unknown>> },
    pluginKey: { default: undefined, type: [String, Object] as PropType<string | PluginKey> },
    ui: { default: () => ({}), type: Object as PropType<{ root?: string, handle?: string }> },
  },
  emits: { hover: (_node: EditorDragHandleNode) => true, nodeChange: (_node: EditorDragHandleNode) => true },
  setup(props, { attrs, emit, slots }) {
    const instance = getCurrentInstance();
    const current = ref<number>();

    const onNodeChange = ({ pos }: { pos: number }) => {
      current.value = pos;
      const vnodeProps = instance?.vnode.props;
      if (!vnodeProps?.onHover && !vnodeProps?.onHoverOnce) return;
      const found = nodeAt(props.editor, pos);
      if (found) emit("hover", found);
    };
    const onClick = (): EditorDragHandleNode | undefined => {
      const found = selectBlock(props.editor, current.value);
      if (found) emit("nodeChange", found);
      return found;
    };
    const ui = { handle: (options?: { class?: unknown }) => dragHandleClass(props.ui, options?.class) };
    const handle = ref<{ $el?: unknown }>();
    let stopFollowing: (() => void) | undefined;
    onMounted(() => {
      const element = handle.value?.$el;
      if (element instanceof HTMLElement) stopFollowing = followPlace(element);
    });
    onBeforeUnmount(() => stopFollowing?.());

    return () => h(BlockHandle, {
      class: ["vh-editor-drag-handle", props.ui.root].filter(Boolean).join(" "),
      computePositionConfig: dragHandlePosition,
      ref: handle,
      "data-slot": "editor-drag-handle",
      editor: props.editor,
      nested: props.nested,
      onClick,
      onNodeChange,
      ...(props.pluginKey ? { pluginKey: props.pluginKey } : {}),
    }, () => slots.default
      ? slots.default({ onClick, ui })
      : h(ViteHubButton, {
          "aria-label": "Drag to move, or press to select the block",
          color: "neutral",
          icon: props.icon ?? "i-lucide-grip-vertical",
          size: "sm",
          variant: "ghost",
          ...attrs,
          class: ui.handle({ class: attrs.class }),
          "data-slot": "editor-drag-handle-button",
        }));
  },
});

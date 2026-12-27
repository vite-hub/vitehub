import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@ui-sdk/vue/dialog";
import { Input, InputGroup } from "@ui-sdk/vue/input";
import { Menu, MenuCheckboxItem, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIcon, MenuItemIndicator, MenuSeparator, MenuTrigger } from "@ui-sdk/vue/menu";
import { Tabs, TabsList, TabsTab } from "@ui-sdk/vue/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/vue/tooltip";
import { cloneVNode, computed, defineComponent, h, isVNode, nextTick, onMounted, ref, type PropType, type VNode, watch } from "vue";

import { useViteHubUIIcons } from "../internal/config-base.ts";
import { text, ViteHubButton, ViteHubIcon } from "./stand-ins.ts";

export { ViteHubButton, ViteHubIcon };

/**
 * The input: a frame with the `leading` and `trailing` slots around the input. `class` goes to the frame, and
 * a part's `data-slot` goes to `data-part` of the input, as on `ViteHubButton`.
 */
export const ViteHubInput = defineComponent({
  name: "ViteHubInput",
  inheritAttrs: false,
  props: {
    autofocus: { default: false, type: Boolean },
    disabled: { default: false, type: Boolean },
    modelValue: { type: [String, Number] },
    size: { default: "md", type: String },
    type: { default: "text", type: String },
    ui: { type: Object },
  },
  emits: { "update:modelValue": (_value: string) => true },
  setup(props, { attrs, emit, slots }) {
    const input = ref<{ $el?: Element } | null>(null);
    onMounted(() => {
      if (props.autofocus) void nextTick(() => (input.value?.$el as HTMLElement | undefined)?.focus());
    });
    return () => {
      const { class: frameClass, "data-slot": part, style, ...field } = attrs;
      return h(InputGroup, { class: frameClass, "data-size": props.size, style }, () => [
        slots.leading?.(),
        h(Input, {
          ...field,
          "data-part": text(part),
          disabled: props.disabled,
          ref: input,
          type: props.type,
          value: props.modelValue === undefined ? "" : String(props.modelValue),
          "onUpdate:value": (value: string) => emit("update:modelValue", value),
        }),
        slots.trailing?.(),
      ]);
    };
  },
});

function asTrigger(children: VNode[] | undefined, props: Record<string, unknown>): VNode | null {
  const vnode = children?.find(isVNode);
  if (!vnode) return null;
  const { "data-slot": _slot, ...trigger } = props;
  return cloneVNode(vnode, trigger, true);
}

/**
 * The dialog: the default slot opens it, and `content` replaces the title, the description, `body`, and
 * `footer`. `open` with `update:open` controls it. `ui.overlay` and `ui.content` style the backdrop and the dialog.
 */
export const ViteHubModal = defineComponent({
  name: "ViteHubModal",
  inheritAttrs: false,
  props: {
    close: { default: true, type: Boolean },
    description: { type: String },
    dismissible: { default: true, type: Boolean },
    open: { default: undefined, type: Boolean },
    title: { type: String },
    transition: { default: true, type: Boolean },
    ui: { default: () => ({}), type: Object as PropType<{ content?: string, overlay?: string }> },
  },
  emits: { "update:open": (_open: boolean) => true },
  setup(props, { emit, slots }) {
    const icons = useViteHubUIIcons();
    const inner = ref(false);
    const open = computed(() => props.open ?? inner.value);
    const setOpen = (value: boolean) => {
      inner.value = value;
      emit("update:open", value);
    };
    const close = () => setOpen(false);
    return () => h(Dialog, { dismissible: props.dismissible, open: open.value, onOpenChange: setOpen }, () => [
      slots.default ? h(DialogTrigger, null, { render: ({ props: trigger }: { props: Record<string, unknown> }) => asTrigger(slots.default?.(), trigger) }) : null,
      h(DialogBackdrop, { class: props.ui.overlay }),
      h(DialogContent, { "aria-label": slots.content ? props.title : undefined, class: props.ui.content }, () => slots.content
        ? slots.content({ close })
        : [
            props.title ? h(DialogTitle, () => props.title) : null,
            props.description ? h(DialogDescription, () => props.description) : null,
            slots.body?.({ close }),
            slots.footer ? h("div", { "data-slot": "dialog-footer" }, slots.footer({ close })) : null,
            props.close ? h(DialogClose, { "aria-label": "Close" }, () => h(ViteHubIcon, { "data-slot": "dialog-close-icon", name: icons.value.close })) : null,
          ]),
    ]);
  },
});

interface TabsItem { badge?: string | number | boolean, disabled?: boolean, icon?: string, label?: string, value: string | number }

export interface TabListProps {
  defaultValue?: string | number;
  items?: TabsItem[];
  modelValue?: string | number;
}
export interface TabListEmits { "update:modelValue": [value: string | number] }
export interface TabListSlots {
  default?: (props: { item: TabsItem }) => unknown;
  leading?: (props: { item: TabsItem }) => unknown;
}

/** A tab list for an external panel. The model keeps its original value type. */
export const ViteHubTabs = defineComponent({
  name: "ViteHubTabs",
  inheritAttrs: false,
  props: {
    defaultValue: { type: [String, Number] },
    items: { default: () => [], type: Array as PropType<TabsItem[]> },
    modelValue: { type: [String, Number] },
  },
  emits: { "update:modelValue": (_value: string | number) => true },
  setup(props, { attrs, emit, slots }) {
    return () => {
      const { "aria-label": label, ...root } = attrs;
      return h(Tabs, {
        ...root,
        "data-slot": "tab-list",
        defaultValue: props.defaultValue === undefined ? undefined : String(props.defaultValue),
        value: props.modelValue === undefined ? undefined : String(props.modelValue),
        "onUpdate:value": (value: string | null) => {
          const item = props.items.find(entry => String(entry.value) === value);
          if (item) emit("update:modelValue", item.value);
        },
      }, () => h(TabsList, { "aria-label": text(label) }, () => props.items.map(item => h(TabsTab, { disabled: item.disabled, key: item.value, value: String(item.value) }, () => [
        slots.leading ? slots.leading({ item }) : item.icon ? h(ViteHubIcon, { name: item.icon }) : null,
        slots.default ? slots.default({ item }) : item.label,
        item.badge === undefined || item.badge === false ? null : h("span", { "data-slot": "tabs-tab-badge" }, item.badge === true ? "" : String(item.badge)),
      ]))));
    };
  },
});

interface MenuEntry { checked?: boolean, description?: string, disabled?: boolean, icon?: string, label?: string, onSelect?: (event: Event) => void, type?: "label" | "separator" | "link" | "checkbox" }

/**
 * The menu: the default slot opens it, and `items` holds groups of entries, or one group.
 * `update:open` tells when it opens and closes.
 */
export const ViteHubDropdownMenu = defineComponent({
  name: "ViteHubDropdownMenu",
  inheritAttrs: false,
  props: {
    content: { default: () => ({}), type: Object as PropType<{ align?: "start" | "center" | "end", side?: "top" | "right" | "bottom" | "left", sideOffset?: number }> },
    items: { default: () => [], type: Array as PropType<MenuEntry[] | MenuEntry[][]> },
    ui: { default: () => ({}), type: Object as PropType<{ content?: string }> },
  },
  emits: { "update:open": (_open: boolean) => true },
  setup(props, { emit, slots }) {
    const entry = (item: MenuEntry, index: number, group: number) => {
      if (item.type === "label") return h(MenuGroupLabel, { key: index }, () => item.label);
      if (item.type === "separator") return h(MenuSeparator, { key: index });
      const body = () => [
        item.icon ? h(MenuItemIcon, () => h(ViteHubIcon, { name: item.icon })) : null,
        h("span", item.label),
        item.description ? h("span", { "data-slot": "menu-item-description" }, item.description) : null,
      ];
      if (item.type === "checkbox") {
        return h(MenuCheckboxItem, {
          checked: item.checked ?? false,
          closeOnSelect: true,
          disabled: item.disabled,
          key: index,
          label: item.label,
          value: `${group}-${index}`,
          onCheckedChange: (_checked: boolean, details: { event?: Event }) => item.onSelect?.(details.event ?? new Event("select")),
        }, () => [h(MenuItemIndicator), ...body()]);
      }
      return h(MenuItem, { disabled: item.disabled, key: index, label: item.label, onSelect: item.onSelect }, body);
    };
    return () => {
      const groups = (props.items.length && Array.isArray(props.items[0]) ? props.items : [props.items]) as MenuEntry[][];
      return h(Menu, { onOpenChange: (open: boolean) => emit("update:open", open) }, () => [
        h(MenuTrigger, null, { render: ({ props: trigger }: { props: Record<string, unknown> }) => asTrigger(slots.default?.(), trigger) }),
        h(MenuContent, { ...props.content, class: props.ui.content }, () => groups.flatMap((group, index) => [
          index ? h(MenuSeparator, { key: `separator-${index}` }) : null,
          h(MenuGroup, { key: `group-${index}` }, () => group.map((item, position) => entry(item, position, index))),
        ])),
      ]);
    };
  },
});

export interface TooltipProps {
  content?: { side?: "top" | "right" | "bottom" | "left", sideOffset?: number };
  delay?: number;
  disabled?: boolean;
  text?: string;
}
export interface TooltipSlots { default?: () => unknown, content?: () => unknown }

export const ViteHubTooltip = defineComponent({
  name: "ViteHubTooltip",
  inheritAttrs: false,
  props: {
    content: { default: () => ({}), type: Object as PropType<NonNullable<TooltipProps["content"]>> },
    delay: { type: Number },
    disabled: { type: Boolean },
    text: { type: String },
  },
  setup(props, { slots }) {
    const open = ref(false);
    watch(() => props.disabled, (disabled) => {
      if (disabled) open.value = false;
    });
    return () => h("span", { "data-slot": "tooltip", style: { display: "contents" } }, [
      h(Tooltip, {
        delay: props.delay,
        disabled: props.disabled,
        open: open.value,
        "onUpdate:open": (value: boolean) => { open.value = value && !props.disabled; },
      }, () => [
        h(TooltipTrigger, null, { render: ({ props: trigger }: { props: Record<string, unknown> }) => asTrigger(slots.default?.(), trigger) }),
        slots.content || props.text
          ? h(TooltipContent, { "data-slot": "tooltip-content", side: props.content.side ?? "top", sideOffset: props.content.sideOffset ?? 6 }, () => slots.content ? slots.content() : props.text)
          : null,
      ]),
    ]);
  },
});

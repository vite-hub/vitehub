<script setup lang="ts">
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuContextTrigger,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@ui-sdk/vue/menu";
import { h, mergeProps, ref, useAttrs, useSlots, type VNode } from "vue";

import Icon from "./console-icon.vue";
import { type ConsoleMenuItem, overlayTrigger } from "./console-overlay";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    items?: ConsoleMenuItem[] | ConsoleMenuItem[][];
    content?: {
      side?: "top" | "right" | "bottom" | "left";
      align?: "start" | "center" | "end";
      sideOffset?: number;
      alignOffset?: number;
      collisionPadding?: number;
    };
    ui?: { content?: string; item?: string; itemLabel?: string; itemDescription?: string };
    size?: "sm" | "md";
    disabled?: boolean;
    modal?: boolean;
    context?: boolean;
  }>(),
  { items: () => [], content: () => ({}), ui: () => ({}), size: "md", disabled: false, modal: true, context: false },
);
const emit = defineEmits<{ "update:open": [open: boolean] }>();
const slots = useSlots();
const attrs = useAttrs();

const open = ref(false);
const container = typeof document === "undefined" ? undefined : document.body;

function onOpenChange(next: boolean) {
  open.value = next;
  emit("update:open", next);
}

function groupsOf(items: ConsoleMenuItem[] | ConsoleMenuItem[][]): ConsoleMenuItem[][] {
  if (!items.length) return [];
  return Array.isArray(items[0]) ? (items as ConsoleMenuItem[][]) : [items as ConsoleMenuItem[]];
}

function TriggerNode({ trigger }: { trigger: Record<string, unknown> }) {
  return overlayTrigger(slots.default?.({ open: open.value }), trigger, attrs);
}

function itemClass(item: ConsoleMenuItem) {
  return [
    "console-menu__item",
    { "console-menu__item--active": item.active, "console-menu__item--error": item.color === "error" },
    props.ui.item,
    item.class,
  ];
}

function itemBody(item: ConsoleMenuItem, index: number, sub: boolean) {
  const scope = { item, active: Boolean(item.active), index };
  const leading = item.slot ? slots[`${item.slot}-leading`] : undefined;
  const trailing = item.slot ? slots[`${item.slot}-trailing`] : undefined;
  return [
    leading ? leading(scope) : item.icon ? h(Icon, { name: item.icon, class: "console-menu__icon" }) : null,
    item.label || item.description
      ? h("span", { class: "console-menu__wrapper" }, [
          h("span", { class: ["console-menu__item-label", props.ui.itemLabel] }, [
            item.label,
            item.target === "_blank" && item.icon !== "i-lucide-external-link" ? h(Icon, { name: "i-lucide-external-link", class: "console-menu__external" }) : null,
          ]),
          item.description ? h("span", { class: ["console-menu__description", props.ui.itemDescription] }, item.description) : null,
        ])
      : null,
    h("span", { class: "console-menu__trailing" }, [
      trailing
        ? trailing(scope)
        : sub
          ? h(Icon, { name: "i-lucide-chevron-right", class: "console-menu__trailing-icon" })
          : item.kbds?.length
            ? h("span", { class: "console-menu__kbds" }, item.kbds.map((kbd, key) => h("kbd", { key }, kbdText(kbd))))
            : null,
      item.type === "checkbox" ? h(MenuItemIndicator, null, () => h(Icon, { name: "i-lucide-check", class: "console-menu__trailing-icon" })) : null,
    ]),
  ];
}

const apple = typeof navigator !== "undefined" && /Macintosh;/.test(navigator.userAgent);
const keys: Record<string, string> = { alt: apple ? "⌥" : "Alt", ctrl: apple ? "⌃" : "Ctrl", meta: apple ? "⌘" : "Ctrl", shift: "⇧" };

function kbdText(kbd: string): string {
  return keys[kbd] ?? kbd.toUpperCase();
}

function entry(item: ConsoleMenuItem, index: number): VNode {
  const key = `item-${index}`;
  if (item.type === "label") return h(MenuGroupLabel, { key, class: ["console-menu__label", item.class] }, () => itemBody(item, index, false));
  if (item.type === "separator") return h(MenuSeparator, { key, class: ["console-menu__separator", item.class] });
  if (item.children?.length) {
    const children = item.children;
    return h(MenuSub, { key }, () => [
      h(MenuSubTrigger, { class: itemClass(item), disabled: item.disabled, label: item.label }, () => itemBody(item, index, true)),
      h(MenuSubContent, { class: contentClass(), align: "start", alignOffset: -4, sideOffset: 3 }, () => viewport(children)),
    ]);
  }
  if (item.type === "checkbox") {
    return h(
      MenuCheckboxItem,
      {
        key,
        class: itemClass(item),
        checked: Boolean(item.checked),
        closeOnSelect: true,
        disabled: item.disabled,
        label: item.label,
        value: `${index}-${item.label ?? ""}`,
        onCheckedChange: (checked: boolean) => {
          item.onUpdateChecked?.(checked);
          item.onSelect?.(new Event("select"));
        },
      },
      () => itemBody(item, index, false),
    );
  }
  const select = (event: Event) => item.onSelect?.(event);
  if (item.to) {
    const href = item.to;
    return h(
      MenuItem,
      { key, disabled: item.disabled, label: item.label, onSelect: select },
      {
        render: ({ props: part }: { props: Record<string, unknown> }) =>
          h(
            "a",
            mergeProps(part, {
              class: itemClass(item),
              href,
              target: item.target,
              rel: item.target === "_blank" ? "noopener noreferrer" : undefined,
            }),
            itemBody(item, index, false),
          ),
      },
    );
  }
  return h(MenuItem, { key, class: itemClass(item), disabled: item.disabled, label: item.label, onSelect: select }, () => itemBody(item, index, false));
}

function viewport(items: ConsoleMenuItem[] | ConsoleMenuItem[][]) {
  return h(
    "div",
    { class: "console-menu__viewport", role: "presentation" },
    groupsOf(items).map((group, index) => h(MenuGroup, { key: `group-${index}`, class: "console-menu__group" }, () => group.map(entry))),
  );
}

function contentClass() {
  return ["console-menu", { "console-menu--sm": props.size === "sm" }, props.ui.content];
}

function Entries() {
  return viewport(props.items);
}
</script>

<template>
  <Menu :open="open" :modal="modal ? 'pointer' : false" :container="container" @open-change="onOpenChange">
    <component :is="context ? MenuContextTrigger : MenuTrigger" :disabled="disabled">
      <template #render="{ props: trigger }">
        <TriggerNode :trigger="trigger" />
      </template>
    </component>
    <MenuContent
      :class="contentClass()"
      :side="content.side ?? 'bottom'"
      :align="content.align ?? 'center'"
      :side-offset="content.sideOffset ?? 8"
      :align-offset="content.alignOffset"
      :collision-padding="content.collisionPadding ?? 8"
      :container="container"
    >
      <Entries />
    </MenuContent>
  </Menu>
</template>

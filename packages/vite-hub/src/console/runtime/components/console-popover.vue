<script setup lang="ts">
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/vue/popover";
import { cloneVNode, Comment, computed, Fragment, mergeProps, useAttrs, useTemplateRef, type VNode } from "vue";

/**
 * A ui-sdk `Popover` on its first child, with the props of Nuxt UI's `UPopover` that the Console used, and a `content`
 * slot that gets `close`. Attributes such as `class` go to the child. The content goes to the parent dialog or
 * `document.body`, or stays in place with `portal: false`. `v-model:open` binds the open state.
 */
export interface ConsolePopoverProps {
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  collisionPadding?: number;
  portal?: boolean;
  contentClass?: string;
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<ConsolePopoverProps>(), { side: "bottom", align: "center", sideOffset: 8, collisionPadding: 8, portal: true });
const open = defineModel<boolean | undefined>("open", { default: undefined });
const slots = defineSlots<{ default(): VNode[]; content(props: { close: () => void }): VNode[] }>();
const attrs = useAttrs();

const triggerPart = useTemplateRef<{ $el: HTMLElement }>("triggerPart");
const container = computed(() => props.portal
  ? triggerPart.value?.$el.closest('[role="dialog"], [role="alertdialog"], dialog') ?? triggerPart.value?.$el.ownerDocument.body
  : undefined);

function close() {
  open.value = false;
}

function firstNode(nodes: unknown): VNode | undefined {
  if (!Array.isArray(nodes)) return undefined;
  for (const node of nodes as VNode[]) {
    if (node.type === Comment) continue;
    if (node.type === Fragment) {
      const inner = firstNode(node.children);
      if (inner) return inner;
      continue;
    }
    return node;
  }
  return undefined;
}

function TriggerNode({ trigger }: { trigger: Record<string, unknown> }) {
  const node = firstNode(slots.default());
  if (!node) return null;
  const { "data-slot": _slot, type, ...rest } = trigger;
  const own = node.props ?? {};
  const extra = { ...rest, ...(node.type === "button" && own.type === undefined ? { type } : {}) };
  return cloneVNode(node, mergeProps(extra, attrs), true);
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger ref="triggerPart">
      <template #render="{ props: trigger }">
        <TriggerNode :trigger="trigger" />
      </template>
    </PopoverTrigger>
    <PopoverContent
      data-console="popover-content"
      :class="contentClass"
      :side="side"
      :align="align"
      :side-offset="sideOffset"
      :collision-padding="collisionPadding"
      :container="container"
      :inline="!portal || undefined"
    >
      <slot name="content" :close="close" />
    </PopoverContent>
  </Popover>
</template>

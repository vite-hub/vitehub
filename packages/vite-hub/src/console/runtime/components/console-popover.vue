<script setup lang="ts">
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/vue/popover";
import { computed, useAttrs, useTemplateRef, type VNode } from "vue";

import { overlayTrigger } from "./console-overlay";

/**
 * A ui-sdk `Popover` on its first child, with a `content` slot that gets `close`. Attributes such as `class` go to the
 * child. The content goes to the enclosing dialog or `document.body`, or stays in place with `portal: false`, and keeps
 * focus inside while it is open. `v-model:open` binds the open state, and the default slot gets `open`. The look comes
 * from `client/overlay.css`.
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
const slots = defineSlots<{ default(props: { open: boolean }): VNode[]; content?(props: { close: () => void }): unknown }>();
const attrs = useAttrs();

const triggerPart = useTemplateRef<{ $el: Node }>("triggerPart");
const container = computed(() => {
  if (!props.portal) return undefined;
  const trigger = triggerPart.value?.$el;
  return trigger?.parentElement?.closest('[role="dialog"], [role="alertdialog"], dialog') ?? trigger?.ownerDocument?.body;
});

function close() {
  open.value = false;
}

function TriggerNode({ trigger }: { trigger: Record<string, unknown> }) {
  const nodes = slots.default({ open: open.value ?? false });
  const { type, ...rest } = trigger;
  const node = nodes.find(node => typeof node.type !== "symbol");
  const keepType = node?.type === "button" && node.props?.type === undefined;
  return overlayTrigger(nodes, keepType ? { ...rest, type } : rest, attrs);
}
</script>

<template>
  <Popover v-model:open="open" modal="trap-focus">
    <PopoverTrigger ref="triggerPart">
      <template #render="{ props: trigger }">
        <TriggerNode :trigger="trigger" />
      </template>
    </PopoverTrigger>
    <PopoverContent
      class="console-popover"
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

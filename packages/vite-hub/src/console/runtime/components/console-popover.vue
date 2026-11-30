<script setup lang="ts">
import { portalTargetInjectionKey } from "@nuxt/ui/composables";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/vue/popover";
import { computed, provide, useAttrs, useId, type VNode } from "vue";

import { overlayTrigger } from "./console-overlay";

/**
 * A ui-sdk `Popover` on its first child, with a `content` slot that gets `close`. Attributes such as `class` go to the
 * child. The content goes to `document.body`, or stays in place with `portal: false`, and keeps focus inside while it
 * is open. `v-model:open` binds the open state, and the default slot gets `open`. Nuxt UI overlays inside the content
 * portal into it. The look comes from `client/overlay.css`.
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
const open = defineModel<boolean>("open", { default: undefined });
const slots = defineSlots<{ default(props: { open: boolean }): VNode[]; content?(props: { close: () => void }): unknown }>();
const attrs = useAttrs();

const container = typeof document === "undefined" || !props.portal ? undefined : document.body;
const portal = useId();
provide(portalTargetInjectionKey, computed(() => `[data-console-portal="${portal}"]`));

function close() {
  open.value = false;
}

function TriggerNode({ trigger }: { trigger: Record<string, unknown> }) {
  const nodes = slots.default({ open: open.value ?? false });
  // The trigger part sets `type="button"`. A native button keeps its own type, and a component gets none.
  const { type, ...rest } = trigger;
  const node = nodes.find(node => typeof node.type !== "symbol");
  const keepType = node?.type === "button" && node.props?.type === undefined;
  return overlayTrigger(nodes, keepType ? { ...rest, type } : rest, attrs);
}
</script>

<template>
  <Popover v-model:open="open" modal="trap-focus">
    <PopoverTrigger>
      <template #render="{ props: trigger }">
        <TriggerNode :trigger="trigger" />
      </template>
    </PopoverTrigger>
    <PopoverContent
      class="console-popover"
      :class="contentClass"
      :data-console-portal="portal"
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

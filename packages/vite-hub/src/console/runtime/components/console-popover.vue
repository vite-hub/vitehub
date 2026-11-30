<script setup lang="ts">
import { portalTargetInjectionKey } from "@nuxt/ui/composables";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/vue/popover";
import { computed, provide, useAttrs, useId, type VNode } from "vue";

import { overlayTrigger } from "./console-overlay";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    content?: {
      side?: "top" | "right" | "bottom" | "left";
      align?: "start" | "center" | "end";
      sideOffset?: number;
      collisionPadding?: number;
    };
    ui?: { content?: string };
  }>(),
  { content: () => ({}), ui: () => ({}) },
);
const open = defineModel<boolean>("open", { default: false });
const slots = defineSlots<{ default(props: { open: boolean }): VNode[]; content?(props: { close: () => void }): unknown }>();
const attrs = useAttrs();

const container = typeof document === "undefined" ? undefined : document.body;
const portal = useId();
provide(portalTargetInjectionKey, computed(() => `[data-console-portal="${portal}"]`));

function close() {
  open.value = false;
}

function TriggerNode({ trigger }: { trigger: Record<string, unknown> }) {
  return overlayTrigger(slots.default({ open: open.value }), trigger, attrs);
}
</script>

<template>
  <Popover v-model:open="open" modal="trap-focus" :container="container">
    <PopoverTrigger>
      <template #render="{ props: trigger }">
        <TriggerNode :trigger="trigger" />
      </template>
    </PopoverTrigger>
    <PopoverContent
      class="console-popover"
      :class="props.ui.content"
      :data-console-portal="portal"
      :side="props.content.side ?? 'bottom'"
      :align="props.content.align ?? 'center'"
      :side-offset="props.content.sideOffset ?? 8"
      :collision-padding="props.content.collisionPadding ?? 8"
      :container="container"
    >
      <slot name="content" :close="close" />
    </PopoverContent>
  </Popover>
</template>

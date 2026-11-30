<script setup lang="ts">
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/vue/tooltip";
import { cloneVNode, Comment, computed, Fragment, mergeProps, useAttrs, type VNode } from "vue";

/**
 * A ui-sdk `Tooltip` on its first child, with the props of Nuxt UI's `UTooltip` that the Console used, and a `content`
 * slot. Attributes such as `class`, or the trigger props of a menu that wraps the tooltip, go to the child. The content
 * goes to `document.body`, so a hidden tooltip never becomes a sibling that `last:` or field group styles count. A
 * native `button` child without a `type` gets `type="button"`, and a disabled tooltip neither names nor describes its
 * child. The look comes from `client/tooltip.css`.
 */
export interface ConsoleTooltipProps {
  text?: string;
  kbds?: string[];
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
  delay?: number;
  disabled?: boolean;
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<ConsoleTooltipProps>(), { side: "bottom", sideOffset: 8, delay: 700 });

const slots = defineSlots<{ default(): VNode[]; content?(): VNode[] }>();
const attrs = useAttrs();

const active = computed(() => !props.disabled && Boolean(props.text || props.kbds?.length || slots.content));
const container = typeof document === "undefined" ? undefined : document.body;
const apple = typeof navigator !== "undefined" && /Macintosh;/.test(navigator.userAgent);
const keys: Record<string, string> = { alt: apple ? "⌥" : "Alt", ctrl: apple ? "⌃" : "Ctrl", enter: "↵", escape: "Esc", meta: apple ? "⌘" : "Ctrl", shift: "⇧" };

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
  const { "data-slot": _slot, type, "aria-labelledby": labelledby, "aria-describedby": describedby, ...rest } = trigger;
  const own = node.props ?? {};
  const extra = {
    ...rest,
    ...(node.type === "button" && own.type === undefined ? { type } : {}),
    ...(active.value ? { "aria-labelledby": labelledby, "aria-describedby": describedby } : {}),
  };
  return cloneVNode(node, mergeProps(extra, attrs), true);
}
</script>

<template>
  <Tooltip :disabled="!active" :delay="delay">
    <TooltipTrigger>
      <template #render="{ props: trigger }">
        <TriggerNode :trigger="trigger" />
      </template>
    </TooltipTrigger>
    <TooltipContent :side="side" :side-offset="sideOffset" :collision-padding="8" :container="container">
      <slot name="content">
        <span v-if="text" data-slot="tooltip-text">{{ text }}</span>
        <span v-if="kbds?.length" data-slot="tooltip-kbds">
          <kbd v-for="(kbd, index) in kbds" :key="index">{{ keys[kbd] ?? kbd }}</kbd>
        </span>
      </slot>
    </TooltipContent>
  </Tooltip>
</template>

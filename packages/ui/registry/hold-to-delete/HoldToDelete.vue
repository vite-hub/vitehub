<script setup lang="ts">
import "../core/vitehub.css";
import "./hold-to-delete.css";
import { createHoldToDelete, type HoldToDelete } from "../../src/motion/hold-to-delete.ts";
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import type { HoldToDeleteEmits, HoldToDeleteExposed, HoldToDeleteProps, HoldToDeleteSlots, HoldToDeleteStatus } from "./types.ts";

const props = withDefaults(defineProps<HoldToDeleteProps>(), {
  label: "Hold to delete",
  undoLabel: "Undo",
  undoFor: 5000,
});
const emit = defineEmits<HoldToDeleteEmits>();
defineSlots<HoldToDeleteSlots>();

const root = useTemplateRef<HTMLButtonElement>("root");
const fill = useTemplateRef<HTMLElement>("fill");
const content = useTemplateRef<HTMLElement>("content");
const icon = useTemplateRef<HTMLElement>("icon");
const text = useTemplateRef<HTMLElement>("text");
const status = ref<HoldToDeleteStatus>("idle");
let hold: HoldToDelete | undefined;
onMounted(() => {
  if (!root.value || !fill.value || !content.value || !icon.value || !text.value) return;
  const { confirm } = props;
  hold = createHoldToDelete(root.value, {
    commit: () => props.commit(),
    confirm: confirm ? () => confirm() : undefined,
    parts: { fill: fill.value, content: content.value, icon: icon.value, text: text.value },
    item: () => props.item?.(),
    label: props.label,
    onDelete: () => emit("delete"),
    onError: error => emit("error", { error }),
    onState: (next) => {
      status.value = next;
      emit("change", { status: next });
    },
    onUndo: () => emit("undo"),
    undoFor: props.undoFor,
    undoLabel: props.undoLabel,
  });
});
onBeforeUnmount(() => hold?.destroy());
defineExpose<HoldToDeleteExposed>({ undo: () => hold?.undo() });
</script>

<template>
  <button ref="root" data-slot="hold-to-delete" type="button" :data-status="status" :data-icon-only="label ? undefined : ''">
    <span ref="fill" />
    <span ref="content">
      <span ref="icon" aria-hidden="true" data-part="icon">
        <slot name="icon">
          <svg data-part="can" fill="none" height="16" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" viewBox="0 0 24 24" width="16">
            <g data-part="lid"><path d="M3 6h18" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></g>
            <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
          </svg>
        </slot>
      </span>
      <span ref="text" />
    </span>
  </button>
</template>

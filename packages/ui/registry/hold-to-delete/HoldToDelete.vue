<script setup lang="ts">
import "../core/vitehub.css";
import "./hold-to-delete.css";
import { createHoldToDelete, type HoldToDelete } from "@vite-hub/ui/motion";
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import type { HoldToDeleteEmits, HoldToDeleteExposed, HoldToDeleteProps, HoldToDeleteStatus } from "./types.ts";

// A delete that can be undone, with hold to delete of `@vite-hub/ui/motion` (docs/design/motion.md, "Something is
// deleted and the delete can be undone"). Hold the button: it fills, and a release before the end cancels. At the end it
// emits `delete`, so hide the item, the item leaves toward the trash, and the button turns into Undo. `commit` runs the
// real delete once the Undo window passes. Undo emits `undo`, so show the item again.
//
// Use it only where the real delete can wait. Unmounting it during the Undo window, or leaving the page, commits.
const props = withDefaults(defineProps<HoldToDeleteProps>(), {
  label: "Hold to delete",
  undoLabel: "Undo",
  undoFor: 5000,
});
const emit = defineEmits<HoldToDeleteEmits>();

const root = useTemplateRef<HTMLButtonElement>("root");
const status = ref<HoldToDeleteStatus>("idle");
let hold: HoldToDelete | undefined;
onMounted(() => {
  if (!root.value) return;
  const { confirm } = props;
  hold = createHoldToDelete(root.value, {
    commit: () => props.commit(),
    confirm: confirm ? () => confirm() : undefined,
    item: () => props.item?.(),
    label: props.label,
    onDelete: () => emit("delete"),
    onError: error => emit("error", { error }),
    onState: (next) => {
      status.value = next;
      emit("update:status", next);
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
  <!-- The engine draws the fill, the trash can and the label inside the button, so the button has no Vue children. -->
  <button ref="root" data-slot="hold-to-delete" type="button" :data-status="status" :data-icon-only="label ? undefined : ''" />
</template>

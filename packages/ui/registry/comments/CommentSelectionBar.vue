<script setup lang="ts">
import "../core/vitehub.css";
import "./comments.css";
import { Pencil } from "@lucide/vue";
import { commentSelectionActions } from "@vite-hub/ui/comments/core";
import { type Component, computed, type FunctionalComponent } from "vue";
import { CommentIcon } from "./comment-icon.ts";
import type { CommentSelectionBarEmits, CommentSelectionBarProps, CommentSelectionBarSlots, CommentSelectionHintProps } from "./types.ts";

defineOptions({ name: "CommentSelectionBar" });
const { suggest = false, side = "top", tooltip } = defineProps<CommentSelectionBarProps & { tooltip?: Component<CommentSelectionHintProps> }>();
const emit = defineEmits<CommentSelectionBarEmits>();
defineSlots<CommentSelectionBarSlots>();
const NativeHint: FunctionalComponent = (_props, { slots }) => slots.default?.();

const actions = computed(() => commentSelectionActions(suggest).map((action) => ({ ...action, icon: action.name === "comment" ? CommentIcon : Pencil })));

function run(name: "comment" | "suggest") {
  if (name === "comment") emit("comment");
  else emit("suggest");
}
</script>

<template>
  <div
    data-slot="comment-selection-bar"
    :data-side="side"
    role="group"
    aria-label="Selected text"
    @mousedown.prevent
  >
    <component
      v-for="action in actions"
      :key="action.name"
      :is="tooltip || NativeHint"
      v-bind="tooltip ? { side, hint: action.hint, shortcut: action.key } : {}"
    >
      <button
        type="button"
        data-slot="comment-selection-bar-action"
        :data-action="action.name"
        :aria-keyshortcuts="action.key"
        :title="tooltip ? undefined : `${action.hint} (${action.key})`"
        @click="run(action.name)"
      >
        <slot :name="`${action.name}-icon`"><component :is="action.icon" data-slot="comment-icon" aria-hidden="true" /></slot>{{ action.label }}
      </button>
    </component>
  </div>
</template>

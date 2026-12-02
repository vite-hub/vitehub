<script setup lang="ts">
import "../core/vitehub.css";
import "@vite-hub/ui/comment-marks.css";
import "./comments.css";
import { computed } from "vue";
import { AvatarStack } from "../avatar-stack/index.ts";
import { displayName, toPerson } from "./person.ts";
import type { CommentPinEmits, CommentPinProps } from "./types.ts";

defineOptions({ name: "CommentPin" });
const { number, author, status = "open", excerpt, active = false, draft = false } = defineProps<CommentPinProps>();
const emit = defineEmits<CommentPinEmits>();

const label = computed(() => {
  if (draft) return "New comment";
  const by = author ? ` by ${displayName(author)}` : "";
  const text = excerpt ? `: ${excerpt}` : "";
  const shown = number === undefined ? "" : ` ${number}`;
  return `Comment${shown}${by}${text}${status === "resolved" ? ", resolved" : ""}`;
});

let pointed = false;
let focused = false;
function onFocus() {
  focused = true;
  emit("hover");
}
function onBlur() {
  focused = false;
  if (!pointed) emit("leave");
}
function onPointerenter() {
  pointed = true;
  emit("hover");
}
function onPointerleave() {
  pointed = false;
  if (!focused) emit("leave");
}
</script>

<template>
  <button
    type="button"
    data-slot="comment-pin"
    :data-status="status"
    :data-active="active ? 'true' : undefined"
    :data-draft="draft ? 'true' : undefined"
    :aria-expanded="draft ? undefined : active"
    :aria-label="label"
    @click="emit('select')"
    @focus="onFocus"
    @blur="onBlur"
    @pointerenter="onPointerenter"
    @pointerleave="onPointerleave"
  >
    <AvatarStack v-if="author" aria-hidden="true" :people="[toPerson(author)]" size="sm" />
    <span v-if="!draft && number !== undefined" data-slot="comment-pin-number">{{ number }}</span>
  </button>
</template>

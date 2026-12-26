<script setup lang="ts">
import "../core/vitehub.css";
import "@vite-hub/ui/comment-marks.css";
import "./comments.css";
import { commentPinLabel, createPinHover } from "@vite-hub/ui/comments/core";
import { computed } from "vue";
import { AvatarStack } from "../avatar-stack/index.ts";
import { toPerson } from "./person.ts";
import type { CommentPinEmits, CommentPinProps } from "./types.ts";

defineOptions({ name: "CommentPin" });
const { number, author, status = "open", excerpt, active = false, draft = false } = defineProps<CommentPinProps>();
const emit = defineEmits<CommentPinEmits>();

const label = computed(() => commentPinLabel({ author, draft, excerpt, number, status }));
const hover = createPinHover({ hover: () => emit("hover"), leave: () => emit("leave") });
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
    @focus="hover.focus"
    @blur="hover.blur"
    @pointerenter="hover.pointerenter"
    @pointerleave="hover.pointerleave"
  >
    <AvatarStack v-if="author" aria-hidden="true" :people="[toPerson(author)]" size="sm" />
    <span v-if="!draft && number !== undefined" data-slot="comment-pin-number">{{ number }}</span>
  </button>
</template>

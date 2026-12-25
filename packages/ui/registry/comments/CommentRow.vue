<script setup lang="ts">
import "../core/vitehub.css";
import "./comments.css";
import { computed } from "vue";
import { AvatarStack } from "../avatar-stack/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { writerName, writerPerson } from "./person.ts";
import { threadPreview } from "./row.ts";
import type { CommentRowPartSlots, CommentRowProps } from "./types.ts";

defineOptions({ name: "CommentRow" });
const { thread, detached = false, site = false, unnumbered = false } = defineProps<CommentRowProps>();
defineSlots<CommentRowPartSlots>();
const replies = computed(() => thread.messages.length - 1);
</script>

<template>
  <span v-if="!unnumbered" data-slot="comment-list-number">{{ thread.n ? String(thread.n) : "" }}</span>
  <AvatarStack aria-hidden="true" :people="[writerPerson(thread)]" size="sm" />
  <span data-slot="comment-list-body">
    <span data-slot="comment-list-text"><slot name="preview">{{ threadPreview(thread) }}</slot></span>
    <span data-slot="comment-list-meta">
      <span>{{ writerName(thread) }}</span>
      <RelativeTime :at="thread.updatedAt" />
      <span v-if="replies > 0">{{ replies }} {{ replies === 1 ? "reply" : "replies" }}</span>
      <span v-if="thread.status === 'resolved'">Resolved</span>
      <span v-if="detached" data-slot="comment-list-detached">Detached</span>
      <span v-if="site && thread.subject.kind === 'page'">{{ thread.subject.id }}</span>
    </span>
  </span>
</template>

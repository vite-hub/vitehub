<script setup lang="ts">
import "../core/vitehub.css";
import "./comments.css";
import { List, MessageCircle } from "@lucide/vue";
import { useCommentsContext } from "@vite-hub/ui/headless";
import { computed } from "vue";
import { AvatarStack } from "../avatar-stack/index.ts";
import type { CommentToolbarProps, CommentToolbarSlots } from "./types.ts";

defineOptions({ name: "CommentToolbar" });
const props = withDefaults(defineProps<CommentToolbarProps>(), { people: () => [] });
defineSlots<CommentToolbarSlots>();
const comments = useCommentsContext(props.comments);
const open = computed(() => comments.pageThreads.value.length);
</script>

<template>
  <div data-slot="comment-toolbar" data-comments-ui="" role="toolbar" aria-label="Comments">
    <button
      type="button"
      data-slot="comment-toolbar-mode"
      data-comment-button=""
      data-size="sm"
      data-square=""
      :data-variant="comments.active.value ? 'soft' : 'ghost'"
      aria-keyshortcuts="C"
      aria-label="Comment mode"
      :aria-pressed="comments.active.value"
      title="Comment (C)"
      @click="comments.toggle()"
    >
      <slot name="mode-icon"><MessageCircle data-slot="comment-icon" aria-hidden="true" :fill="comments.active.value ? 'currentColor' : 'none'" /></slot>
    </button>
    <button
      type="button"
      data-slot="comment-toolbar-list"
      data-comment-button=""
      data-size="sm"
      :data-variant="comments.listOpen.value ? 'solid' : 'ghost'"
      :aria-label="`Comment list, ${open} on this page`"
      :aria-pressed="comments.listOpen.value"
      @click="comments.listOpen.value = !comments.listOpen.value"
    >
      <slot name="list-icon"><List data-slot="comment-icon" aria-hidden="true" /></slot><span>{{ open }}</span>
    </button>
    <button
      v-if="$slots['page-icon']"
      type="button"
      data-slot="comment-toolbar-page"
      data-comment-button=""
      data-size="sm"
      data-square=""
      data-variant="ghost"
      aria-label="Comment on page"
      title="Comment on the whole page"
      @click="comments.startDraft('page')"
    >
      <slot name="page-icon" />
    </button>
    <AvatarStack v-if="props.people.length > 0" :people="props.people" size="sm" variant="outline" />
    <slot />
  </div>
</template>

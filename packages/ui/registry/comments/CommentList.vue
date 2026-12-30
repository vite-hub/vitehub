<script setup lang="ts">
import "../core/vitehub.css";
import "./comments.css";
import type { CommentThread } from "@vite-hub/comments/client";
import { commentListEmpty, commentScopes as scopes, selectCommentRow } from "@vite-hub/ui/comments/core";
import { useCommentsContext } from "@vite-hub/ui/headless";
import { computed, type VNode } from "vue";
import { MotionList } from "../motion/index.ts";
import CommentFilters from "./CommentFilters.vue";
import CommentRow from "./CommentRow.vue";
import { rowSlotScope } from "./row.ts";
import { deliveryAttributes } from "./status.ts";
import type { CommentListProps } from "./props.ts";
import type { CommentListEmits, CommentListSlots } from "./types.ts";

defineOptions({ name: "CommentList" });
const props = defineProps<CommentListProps>();
const emit = defineEmits<CommentListEmits>();
defineSlots<CommentListSlots<VNode[]>>();
const comments = useCommentsContext(props.comments);

const rows = computed(() => comments.listed.value);
const empty = computed(() => commentListEmpty({ status: comments.status.value, threads: comments.threads.value.length }));

function select(thread: CommentThread, event: MouseEvent) {
  emit("select", { thread });
  selectCommentRow({ close: comments.close, link: comments.link, open: comments.open, subject: comments.subject.value }, thread, event, props.navigate);
}
</script>

<template>
  <section data-slot="comment-list" data-comments-ui="" aria-label="Comments">
    <header data-slot="comment-list-header">
      <div data-slot="comment-list-scopes" role="group" aria-label="Scope">
        <button
          v-for="scope in scopes"
          :key="scope.value"
          type="button"
          data-slot="comment-list-scope"
          data-comment-button=""
          data-size="xs"
          :data-variant="comments.scope.value === scope.value ? 'soft' : 'ghost'"
          :aria-pressed="comments.scope.value === scope.value"
          @click="comments.scope.value = scope.value"
        >
          <span>{{ scope.label }}</span>
        </button>
      </div>
      <CommentFilters :comments="comments" />
    </header>
    <p v-if="rows.length === 0" data-slot="comment-list-empty" role="status">{{ empty }}</p>
    <MotionList v-else>
      <template #render="{ props: list, children }">
        <ol v-bind="list" data-slot="comment-list-items"><component :is="children" /></ol>
      </template>
      <li v-for="thread in rows" :key="thread.id">
        <a
          data-slot="comment-list-item"
          data-focus-inset=""
          :data-status="thread.status"
          :data-detached="comments.positions.value.get(thread.id)?.detached === true ? 'true' : undefined"
          v-bind="deliveryAttributes(thread.delivery)"
          :aria-current="comments.openId.value === thread.id ? 'true' : undefined"
          :href="comments.link(thread)"
          @click="select(thread, $event)"
        >
          <slot name="row" v-bind="rowSlotScope(thread)">
            <CommentRow :thread="thread" :detached="comments.positions.value.get(thread.id)?.detached === true" :site="comments.scope.value === 'site'">
              <template v-if="$slots.preview" #preview><slot name="preview" v-bind="rowSlotScope(thread)" /></template>
            </CommentRow>
          </slot>
        </a>
      </li>
    </MotionList>
  </section>
</template>

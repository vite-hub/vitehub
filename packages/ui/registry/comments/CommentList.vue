<script setup lang="ts">
import "../core/vitehub.css";
import "./comments.css";
import type { CommentThread } from "@vite-hub/comments/client";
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

const scopes = [{ value: "page", label: "This page" }, { value: "site", label: "All pages" }] as const;
const rows = computed(() => comments.listed.value);
const empty = computed(() => {
  if (comments.status.value === "loading" && comments.threads.value.length === 0) return "Loading comments.";
  if (comments.status.value === "error") return "The comments could not load.";
  return "No comments here.";
});

function select(thread: CommentThread, event: MouseEvent) {
  emit("select", { thread });
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  const here = thread.subject.kind === comments.subject.value.kind && thread.subject.id === comments.subject.value.id;
  if (here) comments.open(thread, { scroll: true });
  else if (comments.close()) (props.navigate ?? ((href: string) => window.location.assign(href)))(comments.link(thread));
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

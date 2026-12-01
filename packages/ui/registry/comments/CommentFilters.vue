<script setup lang="ts">
import "../core/vitehub.css";
import "./comments.css";
import { type CommentFilterState, useCommentsContext } from "@vite-hub/ui/headless";
import { computed } from "vue";
import { RollNumber } from "../motion/index.ts";
import type { CommentFiltersProps } from "./types.ts";

defineOptions({ name: "CommentFilters" });
const props = defineProps<CommentFiltersProps>();
const comments = useCommentsContext(props.comments);

const filters = computed((): Array<{ key: keyof CommentFilterState, label: string, count?: number }> => [
  { key: "open", label: "Open", count: comments.counts.value.open },
  { key: "resolved", label: "Resolved", count: comments.counts.value.resolved },
  { key: "mine", label: "Mine" },
]);
</script>

<template>
  <div data-slot="comment-filters" role="group" aria-label="Filter comments">
    <button
      v-for="filter in filters"
      :key="filter.key"
      type="button"
      data-slot="comment-filter"
      data-comment-button=""
      data-size="xs"
      :data-variant="comments.filters[filter.key] ? 'soft' : 'ghost'"
      :data-active="comments.filters[filter.key] ? '' : undefined"
      :aria-pressed="comments.filters[filter.key]"
      @click="comments.filters[filter.key] = !comments.filters[filter.key]"
    >
      <template v-if="filter.count === undefined"><span>{{ filter.label }}</span></template>
      <template v-else>{{ `${filter.label} ` }}<RollNumber :value="filter.count" /></template>
    </button>
  </div>
</template>

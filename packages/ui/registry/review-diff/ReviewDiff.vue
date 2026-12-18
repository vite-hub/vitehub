<script setup lang="ts">
import "../core/vitehub.css";
import "./review-diff.css";
import type { SelectedLineRange } from "@vite-hub/ui/diffs";
import { computed, shallowRef } from "vue";
import { planReviewDiff } from "./plan.ts";
import ReviewDiffItem from "./ReviewDiffItem.vue";
import type { ReviewDiffEmits, ReviewDiffProps, ReviewDiffSlots } from "./types.ts";

defineOptions({ name: "ReviewDiff" });
const { files, groups, annotations, selectedLines, defaultSelectedLines, collapseAbove = 400, otherLabel = "Other changes", noPatchLabel = "No diff: the file is binary or too large." } = defineProps<ReviewDiffProps>();
const emit = defineEmits<ReviewDiffEmits>();
defineSlots<ReviewDiffSlots>();

const sections = computed(() => planReviewDiff(files, groups, otherLabel));
const ownLines = shallowRef(defaultSelectedLines);
const lines = computed(() => selectedLines ?? ownLines.value);

function select(path: string, range: SelectedLineRange) {
  ownLines.value = { ...lines.value, [path]: range };
  emit("update:selectedLines", ownLines.value);
}
</script>

<template>
  <div data-slot="review-diff">
    <component :is="section.group ? 'section' : 'div'" v-for="section in sections" :key="section.group?.id ?? ''" data-slot="review-diff-group">
      <header v-if="section.group" data-slot="review-diff-group-header">
        <h3 data-slot="review-diff-group-title"><slot name="group-header" :group="section.group">{{ section.group.title }}</slot></h3>
        <p v-if="section.group.summary" data-slot="review-diff-group-summary">{{ section.group.summary }}</p>
      </header>
      <ReviewDiffItem
        v-for="part in section.parts"
        :key="part.key"
        :part="part"
        :annotations="annotations?.[part.file.path]"
        :selected-lines="lines && (lines[part.file.path] ?? null)"
        :collapse-above="collapseAbove"
        :no-patch-label="noPatchLabel"
        @select="select(part.file.path, $event.range)"
      >
        <template #file-header="header"><slot name="file-header" v-bind="header" /></template>
        <template #annotation="item"><slot name="annotation" v-bind="item" /></template>
        <template #chevron><slot name="chevron" /></template>
      </ReviewDiffItem>
    </component>
  </div>
</template>

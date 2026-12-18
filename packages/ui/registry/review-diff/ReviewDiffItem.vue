<script setup lang="ts">
import { ChevronRight } from "@lucide/vue";
import type { DiffLineAnnotation, FileDiffOptions, SelectedLineRange } from "@vite-hub/ui/diffs";
import { computed, shallowRef, useId } from "vue";
import { PatchDiff } from "../code-view/index.ts";
import { hasLine, type ReviewDiffPart } from "./plan.ts";
import type { ReviewDiffSlots } from "./types.ts";

defineOptions({ name: "ReviewDiffItem" });
const { part, annotations = [], selectedLines, collapseAbove, noPatchLabel } = defineProps<{
  part: ReviewDiffPart;
  annotations?: DiffLineAnnotation<unknown>[];
  selectedLines?: SelectedLineRange | null;
  collapseAbove: number;
  noPatchLabel: string;
}>();
const emit = defineEmits<{ select: [{ range: SelectedLineRange }] }>();
defineSlots<Pick<ReviewDiffSlots, "file-header" | "annotation" | "chevron">>();

const bodyId = useId();
const open = shallowRef(part.additions + part.deletions <= collapseAbove);
const shownAnnotations = computed(() => annotations.filter((annotation) => hasLine(part, annotation.side, annotation.lineNumber)));
const selectable = computed(() => selectedLines !== undefined);
const shownSelection = computed(() => (selectedLines && !hasLine(part, selectedLines.side, selectedLines.start) ? null : selectedLines));

const options = computed<FileDiffOptions<unknown, unknown>>(() => ({
  disableFileHeader: true,
  ...(selectable.value && {
    enableGutterUtility: true,
    onGutterUtilityClick: (range: SelectedLineRange) => emit("select", { range }),
  }),
}));

function toggle() {
  open.value = !open.value;
}
</script>

<template>
  <div data-slot="review-diff-file" :data-status="part.file.status" :data-open="open && part.patch ? '' : undefined">
    <component
      :is="part.patch ? 'button' : 'div'"
      data-slot="review-diff-file-header"
      :type="part.patch ? 'button' : undefined"
      :aria-expanded="part.patch ? open : undefined"
      :aria-controls="part.patch && open ? bodyId : undefined"
      v-on="part.patch ? { click: toggle } : {}"
    >
      <span v-if="part.patch" data-slot="review-diff-chevron" aria-hidden="true"><slot name="chevron"><ChevronRight /></slot></span>
      <slot name="file-header" :file="part.file" :additions="part.additions" :deletions="part.deletions">
        <span data-slot="review-diff-file-path">{{ part.file.previousPath ? `${part.file.previousPath} → ${part.file.path}` : part.file.path }}</span>
        <span v-if="part.file.status" data-slot="review-diff-file-status">{{ part.file.status }}</span>
        <span v-if="part.patch" data-slot="review-diff-file-stats">
          <span data-slot="review-diff-additions">+{{ part.additions }}</span>
          <span data-slot="review-diff-deletions">−{{ part.deletions }}</span>
        </span>
        <span v-else data-slot="review-diff-file-note">{{ noPatchLabel }}</span>
      </slot>
    </component>
    <div v-if="part.patch && open" :id="bodyId" data-slot="review-diff-file-body">
      <PatchDiff :patch="part.patch" :line-annotations="shownAnnotations" :options="options" :selected-lines="shownSelection">
        <div v-for="(annotation, index) in shownAnnotations" :key="index" :slot="`annotation-${annotation.side}-${annotation.lineNumber}`" data-slot="review-diff-annotation">
          <slot name="annotation" :file="part.file" :annotation="annotation" />
        </div>
      </PatchDiff>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ReviewDiff } from "../review-diff/index.ts";
import type { ReviewDiffFile, ReviewDiffGroup } from "../review-diff/index.ts";

const files: ReviewDiffFile[] = [
  {
    path: "src/status.ts",
    status: "modified",
    patch: `@@ -1,4 +1,5 @@
 export function statusLabel(running: boolean) {
-  return running ? 'Running' : 'Done'
+  if (running) return 'Working'
+  return 'Completed'
 }
 
@@ -12,3 +13,3 @@ export function statusTone(running: boolean) {
   if (running) return 'info'
-  return 'neutral'
+  return 'success'
 }`,
  },
  {
    path: "test/status.test.ts",
    status: "added",
    patch: `@@ -0,0 +1,5 @@
+import { expect, it } from 'vitest'
+import { statusLabel } from '../src/status'
+
+it('names a finished run', () => expect(statusLabel(false)).toBe('Completed'))
+it('names a live run', () => expect(statusLabel(true)).toBe('Working'))`,
  },
  { path: "docs/status.png", status: "modified" },
];

const groups: ReviewDiffGroup[] = [
  {
    id: "labels",
    title: "New status labels",
    summary: "The label of a run changes, and a test covers both labels.",
    files: [{ path: "src/status.ts", hunks: [0] }, { path: "test/status.test.ts" }],
  },
];

const annotations = {
  "src/status.ts": [{ side: "additions" as const, lineNumber: 2, metadata: "Is 'Working' the word the design uses?" }],
};
</script>

<template>
  <div data-slot="example-review-diff" style="min-width: 0; max-width: 44rem">
    <ReviewDiff :files="files" :groups="groups" :annotations="annotations">
      <template #annotation="{ annotation }">
        <p style="margin: 0; padding: 0.5rem 0.75rem; font-size: 0.8125rem">{{ annotation.metadata }}</p>
      </template>
    </ReviewDiff>
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { PullRequestView } from "../../../registry/pull-request-view/index.ts";
import { both, checks, closed, draft, full, hostile, hostileChecks, hostileMerge, merged, mixedChecks, skippedChecks, unknown, unknownChecks } from "./data.ts";

const log = ref<string[]>([]);
const bound = ref<string>();
const owned = ref("");
const note = (name: string, payload: unknown) => log.value.push(`${name} ${JSON.stringify(payload)}`);
</script>

<template>
  <div data-slot="example-pull-request-view" style="max-width: 44rem">
    <div data-slot="example-full">
      <PullRequestView :pull="full" :checks="checks" :max-checks="3" merge-state="blocked" can-review class="example-class" @submit="note('full submit', $event)" @open="note('full open', $event)" @update:summary="note('full summary', $event)">
        <template #review-note>sends 2 comments</template>
        <template #before><p data-slot="example-before">Before</p></template>
        <template #description><p data-slot="example-description">Rendered by the app</p></template>
        <p data-slot="example-default">After</p>
      </PullRequestView>
    </div>
    <div data-slot="example-draft"><PullRequestView :pull="draft" :checks="checks.slice(1, 3)" merge-state="clean" /></div>
    <div data-slot="example-merged"><PullRequestView :pull="merged" /></div>
    <div data-slot="example-closed"><PullRequestView :pull="closed" merge-state="conflicts" /></div>
    <div data-slot="example-both"><PullRequestView :pull="both" :checks="checks.slice(4, 6)" :max-checks="2" merge-state="behind" /></div>
    <div data-slot="example-skipped-list"><PullRequestView :pull="draft" :checks="skippedChecks" /></div>
    <div data-slot="example-mixed-list"><PullRequestView :pull="draft" :checks="mixedChecks" /></div>
    <div data-slot="example-unknown-list"><PullRequestView :pull="draft" :checks="unknownChecks" /></div>
    <div data-slot="example-hostile-list"><PullRequestView :pull="draft" :checks="hostileChecks" /></div>
    <div data-slot="example-unknown"><PullRequestView :pull="unknown" /></div>
    <div data-slot="example-empty"><PullRequestView><p data-slot="example-default">Nothing selected</p></PullRequestView></div>
    <div data-slot="example-loading"><PullRequestView :pull="full" loading can-review /></div>
    <div data-slot="example-hostile"><PullRequestView :pull="hostile" :checks="hostileChecks" :merge-state="hostileMerge" /></div>
    <div data-slot="example-controlled">
      <PullRequestView :pull="draft" can-review :pending="2" summary="Kept" @submit="note('controlled submit', $event)" @update:summary="note('controlled summary', $event)" />
    </div>
    <div data-slot="example-pending"><PullRequestView :pull="draft" can-review :pending="1" default-summary="  " @submit="note('pending submit', $event)" /></div>
    <div data-slot="example-busy">
      <PullRequestView
        :pull="draft"
        can-review
        busy
        default-summary="Typed"
        review-label="Verdict"
        summary-label="Notes"
        summary-placeholder="Write here"
        approve-label="Accept"
        request-changes-label="Ask for changes"
        comment-label="Say something"
      />
    </div>
    <div data-slot="example-bound">
      <PullRequestView :pull="draft" can-review v-model:summary="bound" />
      <output data-slot="example-bound-value">{{ bound ?? "unset" }}</output>
    </div>
    <div data-slot="example-owned"><PullRequestView :pull="draft" can-review v-model:summary="owned" /></div>
    <output data-slot="example-log">{{ log.join(" | ") }}</output>
  </div>
</template>

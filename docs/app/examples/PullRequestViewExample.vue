<script setup lang="ts">
import { PullRequestView } from "@vite-hub/ui";
import type { PullRequestViewCheck, PullRequestViewThread } from "@vite-hub/ui";
import { ref } from "vue";

const pull: PullRequestViewThread = {
  ref: { number: "128", repo: { owner: "acme", name: "calendar" } },
  title: "Fix the month range so it ends on the last day of the month",
  state: "open",
  author: { login: "leo", name: "Leo Park" },
  url: "https://example.com/acme/calendar/pull/128",
  updatedAt: Date.now() - 3 * 3_600_000,
  branches: { head: { ref: "fix/month-range" }, base: { ref: "main" } },
  labels: [{ name: "bug", colour: "d73a4a" }, { name: "calendar", colour: "1d76db" }],
  reviewers: [{ actor: { login: "mira", name: "Mira Chen" }, state: "approved" }, { actor: { login: "sam", name: "Sam Ortiz" }, state: "pending" }],
  stats: { additions: 12, deletions: 3, changedFileCount: 2 },
};

const checks: PullRequestViewCheck[] = [
  { name: "lint", state: "success", url: "https://example.com/checks/1" },
  { name: "typecheck", state: "success" },
  { name: "unit tests", state: "success" },
  { name: "browser tests", state: "pending" },
  { name: "docs build", state: "success" },
  { name: "bundle size", state: "neutral" },
  { name: "preview deploy", state: "success" },
];

const sent = ref("");
</script>

<template>
  <PullRequestView
    :pull="pull"
    :checks="checks"
    merge-state="clean"
    can-review
    class="w-full max-w-md rounded-lg border border-default"
    @submit="sent = `Sent: ${$event.event}`"
  >
    <template #review-note>{{ sent }}</template>
    <template #description>
      <p>Picking June in the range picker also selected 1 July. The range now ends on the last day of the picked month.</p>
    </template>
  </PullRequestView>
</template>

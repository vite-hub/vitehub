<script setup lang="ts">
import { ActivityTimeline, mergeActivity } from "@vite-hub/ui";
import type { ActivityTimelineEvent } from "@vite-hub/ui";

const hour = 3_600_000;
const now = Date.now();
const leo = { login: "leo", name: "Leo Park" };
const mira = { login: "mira", name: "Mira Chen" };

const ticket: ActivityTimelineEvent[] = [
  { id: "t1", source: "ticket", kind: "opened", at: now - 50 * hour, actor: mira, summary: "opened NOR-142" },
  { id: "t2", source: "ticket", kind: "state", at: now - 27 * hour, actor: leo, summary: "moved NOR-142 to In progress" },
  { id: "t3", source: "ticket", kind: "state", at: now - 4 * hour, summary: "NOR-142 moved to In review" },
];
const pull: ActivityTimelineEvent[] = [
  { id: "p1", source: "pull_request", kind: "opened", at: now - 5 * hour, actor: leo, summary: "opened pull request #128", url: "https://example.com/acme/calendar/pull/128" },
  { id: "p2", source: "check", at: now - 4.5 * hour, summary: "7 checks passed" },
];
const comments: ActivityTimelineEvent[] = [
  { id: "c1", source: "comment", at: now - 2 * hour, actor: mira, summary: "commented on the preview", selectable: true },
];

const events = mergeActivity([ticket, pull, comments]);
</script>

<template>
  <ActivityTimeline :events="events" class="w-full max-w-md" />
</template>

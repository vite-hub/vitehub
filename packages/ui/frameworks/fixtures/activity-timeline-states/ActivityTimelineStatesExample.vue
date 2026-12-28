<script setup lang="ts">
import { ref } from "vue";
import { ActivityTimeline, mergeActivity, type ActivityTimelineEvent } from "../../../registry/activity-timeline/index.ts";
import { pull, ticket } from "../../../registry/example-activity-timeline/data.ts";

const others: ActivityTimelineEvent[] = [
  { id: "k1", source: "check", at: "2025-12-18T00:30:00Z", summary: "3 checks passed" },
  { id: "d1", source: "deploy", at: "2025-12-18T11:00:00Z", summary: "deployed to staging" },
  { id: "x1", source: "constructor", at: "2025-12-18T12:00:00Z", summary: "a source named like an object method" },
];
const merged = mergeActivity([ticket, pull, others]);
const choices: ActivityTimelineEvent[] = [
  { id: "button", source: "comment", at: "2025-12-18T10:00:00Z", summary: "selectable", selectable: true },
  { id: "link", source: "pull_request", at: "2025-12-18T10:05:00Z", summary: "with a link", url: "#pull-128" },
  { id: "both", source: "pull_request", at: "2025-12-18T10:10:00Z", summary: "link and selectable", url: "#both", selectable: true },
  { id: "plain", source: "check", at: "2025-12-18T10:15:00Z", summary: "plain" },
];

const selected = ref<string[]>([]);
const select = ({ item, event }: { item: ActivityTimelineEvent; event: MouseEvent }) => selected.value.push(`${item.id} ${event instanceof MouseEvent}`);
</script>

<template>
  <div data-slot="example-activity-timeline" style="max-width: 28rem">
    <div data-slot="example-merged"><ActivityTimeline :events="merged" /></div>
    <div data-slot="example-newest"><ActivityTimeline :events="merged" order="newest" time-zone="Europe/Madrid" label="Newest first" class="example-class" /></div>
    <div data-slot="example-loading"><ActivityTimeline :events="merged" loading /></div>
    <div data-slot="example-empty"><ActivityTimeline :events="[]" /></div>
    <div data-slot="example-empty-label"><ActivityTimeline :events="[]" empty-label="Nothing here" /></div>
    <div data-slot="example-empty-slot">
      <ActivityTimeline :events="[]"><template #empty><p data-slot="example-note">Quiet</p></template></ActivityTimeline>
    </div>
    <div data-slot="example-icons">
      <ActivityTimeline :events="choices.slice(0, 2)">
        <template #icon="{ event }"><b data-slot="example-icon">{{ event.id }}</b></template>
      </ActivityTimeline>
    </div>
    <div data-slot="example-select"><ActivityTimeline :events="choices" label="Choices" @select="select" /></div>
    <output data-slot="example-selected">{{ `Selected: ${selected.join(", ")}` }}</output>
  </div>
</template>

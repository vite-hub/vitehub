<script setup lang="ts">
import { ActivityTimeline, mergeActivity } from "../activity-timeline/index.ts";
import { pull, ticket } from "./data.ts";
</script>

<template>
  <div data-slot="example-activity-timeline">
    <ActivityTimeline :events="mergeActivity([ticket, pull])" />
  </div>
</template>

<script setup lang="ts">
import { RelativeTime } from "../relative-time/index.ts";

const now = Math.floor(Date.now() / 3_600_000) * 3_600_000;
const minute = 60_000;
const day = 86_400_000;
const deploys = [
  { id: "dpl_8f2k", branch: "main", at: now - 4 * minute },
  { id: "dpl_7c1m", branch: "fix/pricing-copy", at: now - 3 * 60 * minute },
  { id: "dpl_6b9q", branch: "main", at: now - 2 * day },
  { id: "dpl_2e5r", branch: "main", at: now - 400 * day },
];
</script>

<template>
  <ul data-slot="example-relative-time" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 24rem; font-size: 0.875rem">
    <li v-for="deploy in deploys" :key="deploy.id" data-slot="example-relative-time-row" style="display: flex; justify-content: space-between; gap: 1rem">
      <span style="font-family: var(--font-mono, monospace)">{{ deploy.branch }}</span>
      <RelativeTime :at="deploy.at" format="short" />
    </li>
  </ul>
</template>

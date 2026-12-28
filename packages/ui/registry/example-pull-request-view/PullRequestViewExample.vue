<script setup lang="ts">
import { ref } from "vue";
import { PullRequestView } from "../pull-request-view/index.ts";
import { checks, full } from "./data.ts";

const verdict = ref("");
</script>

<template>
  <div data-slot="example-pull-request-view">
    <PullRequestView :pull="full" :checks can-review @submit="verdict = $event.event" />
    <output data-slot="example-verdict">{{ verdict }}</output>
  </div>
</template>

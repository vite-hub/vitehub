<script setup lang="ts">
import { Button } from "@vite-hub/ui";
import type { ChatStatus } from "ai";
import { ref } from "vue";

const statuses: ChatStatus[] = ["ready", "submitted", "streaming", "error"];
const status = ref<ChatStatus>("streaming");
const input = ref("Draft the next question while the reply streams.");
const lastEvent = ref("");
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap gap-1" role="group" aria-label="Chat status">
      <Button
        v-for="value in statuses"
        :key="value"
        :label="value"
        size="xs"
        :variant="status === value ? 'solid' : 'outline'"
        :aria-pressed="status === value"
        @click="status = value"
      />
    </div>
    <PromptInput
      v-model="input"
      :status="status"
      @submit="lastEvent = 'submit'"
      @stop="lastEvent = 'stop'"
      @retry="lastEvent = 'retry'"
    />
    <p class="font-mono text-xs text-muted">last event: {{ lastEvent || "none" }}</p>
  </div>
</template>

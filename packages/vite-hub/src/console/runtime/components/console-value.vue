<script setup lang="ts">
import { Status } from "@vite-hub/ui";
import { computed } from "vue";

import { consoleStatusValue, consoleValueParts } from "../client/format";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleCodeText from "./console-code-text.vue";

const props = defineProps<{ value: string }>();

const status = computed(() => consoleStatusValue(props.value));
const statusAt = computed(() => {
  const parts = consoleValueParts(props.value);
  const [first, time] = parts;
  if (parts.length !== 2 || first?.kind !== "text" || time?.kind !== "time" || !first.value.endsWith(" at ")) return undefined;
  const value = consoleStatusValue(first.value.slice(0, -4));
  return value ? { status: value, time: time.value } : undefined;
});
const parts = computed(() => consoleValueParts(props.value));
</script>

<template>
  <Status v-if="status" :label="status.label" :tone="status.tone" :pulse="status.pending" />
  <span v-else-if="statusAt" class="inline-flex min-w-0 items-center gap-1.5">
    <Status :label="statusAt.status.label" :tone="statusAt.status.tone" :pulse="statusAt.status.pending" />
    <span class="text-dimmed" aria-hidden="true">·</span>
    <span class="text-xs text-muted"><ConsoleRelativeTime :value="statusAt.time" /></span>
  </span>
  <span v-else><template v-for="(part, index) in parts" :key="index"><ConsoleRelativeTime v-if="part.kind === 'time'" :value="part.value" /><ConsoleCodeText v-else-if="part.kind === 'code'" code :text="part.value" /><template v-else>{{ part.value }}</template></template></span>
</template>

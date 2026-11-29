<script setup lang="ts">
import type { AgentSessionTitleSlots } from "./types.ts";

defineOptions({ name: "AgentSessionTitle" });
defineSlots<AgentSessionTitleSlots>();
</script>

<template>
  <h2 data-slot="agent-session-title"><slot /></h2>
</template>

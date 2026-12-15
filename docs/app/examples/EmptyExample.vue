<script setup lang="ts">
import { ref } from "vue";

const failed = ref(true);
</script>

<template>
  <Empty
    :tone="failed ? 'error' : 'neutral'"
    :title="failed ? 'File search unavailable' : 'No matching files'"
    :description="failed ? 'Retry to search for “report”.' : 'Try a shorter name or check the spelling.'"
  >
    <template #actions>
      <UButton variant="outline" @click="failed = !failed">{{ failed ? "Retry search" : "Show failure again" }}</UButton>
    </template>
  </Empty>
</template>

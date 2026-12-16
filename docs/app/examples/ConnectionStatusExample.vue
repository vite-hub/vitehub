<script setup lang="ts">
import { Button } from "@vite-hub/ui";
import type { ConnectionStatusValue } from "@vite-hub/ui";

const status = ref<ConnectionStatusValue>("connecting");
</script>

<template>
  <div class="flex flex-col items-start gap-4">
    <ConnectionStatus :delay="0" :status="status" />
    <div class="flex gap-2">
      <Button label="Connect" size="xs" variant="outline" @click="status = 'connected'" />
      <Button label="Drop the connection" size="xs" variant="outline" @click="status = 'disconnected'" />
    </div>
  </div>
</template>

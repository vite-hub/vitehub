<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-8">
    <Marker role="status">
      <MarkerIcon>
        <Icon name="i-lucide-circle-dashed" />
      </MarkerIcon>
      <MarkerContent>Compacting the conversation</MarkerContent>
    </Marker>
    <MarkerSeparator role="status">
      <MarkerIcon>
        <Icon name="i-lucide-circle-dashed" />
      </MarkerIcon>
      <MarkerContent>Running pnpm test</MarkerContent>
    </MarkerSeparator>
  </div>
</template>

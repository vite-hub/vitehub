<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-8">
    <Marker>
      <MarkerIcon>
        <Icon name="i-lucide-git-branch" />
      </MarkerIcon>
      <MarkerContent>Switched to fix/frozen-lockfile</MarkerContent>
    </Marker>
    <Marker role="status">
      <MarkerIcon>
        <Icon name="i-lucide-circle-dashed" />
      </MarkerIcon>
      <MarkerContent>Thinking...</MarkerContent>
    </Marker>
    <MarkerSeparator>
      <MarkerContent>Conversation compacted</MarkerContent>
    </MarkerSeparator>
    <Marker>
      <MarkerIcon>
        <Icon name="i-lucide-search" />
      </MarkerIcon>
      <MarkerContent>Explored 4 files</MarkerContent>
    </Marker>
  </div>
</template>

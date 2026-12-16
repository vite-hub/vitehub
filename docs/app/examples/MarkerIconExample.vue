<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-12">
    <Marker>
      <MarkerIcon>
        <Icon name="i-lucide-git-branch" />
      </MarkerIcon>
      <MarkerContent>Switched to a new branch</MarkerContent>
    </Marker>
    <MarkerSeparator>
      <MarkerIcon>
        <Icon name="i-lucide-search" />
      </MarkerIcon>
      <MarkerContent>Explored 4 files</MarkerContent>
    </MarkerSeparator>
    <Marker class="flex-col">
      <MarkerIcon>
        <Icon name="i-lucide-book-open" />
      </MarkerIcon>
      <MarkerContent>Sync completed</MarkerContent>
    </Marker>
  </div>
</template>

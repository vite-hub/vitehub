<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-3">
    <Marker variant="outline">
      <MarkerIcon>
        <Icon name="i-lucide-git-branch" />
      </MarkerIcon>
      <MarkerContent>Switched to release-candidate</MarkerContent>
    </Marker>
    <Marker variant="outline">
      <MarkerIcon>
        <Icon name="i-lucide-search" />
      </MarkerIcon>
      <MarkerContent>Reviewed 8 related files</MarkerContent>
    </Marker>
    <Marker variant="outline">
      <MarkerIcon>
        <Icon name="i-lucide-file-text" />
      </MarkerIcon>
      <MarkerContent>Opened implementation notes</MarkerContent>
    </Marker>
  </div>
</template>

<script setup lang="ts">
import { GitBranch, LoaderCircle, Search } from "@lucide/vue";
import { Marker, MarkerContent, MarkerIcon, MarkerSeparator } from "../marker/index.ts";
</script>

<template>
  <div data-slot="example-marker" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 28rem">
    <Marker>
      <MarkerIcon><GitBranch /></MarkerIcon>
      <MarkerContent>Switched to fix/frozen-lockfile</MarkerContent>
    </Marker>
    <Marker role="status">
      <MarkerIcon><LoaderCircle /></MarkerIcon>
      <MarkerContent>Thinking...</MarkerContent>
    </Marker>
    <MarkerSeparator>
      <MarkerContent>Conversation compacted</MarkerContent>
    </MarkerSeparator>
    <Marker variant="outline">
      <MarkerIcon><Search /></MarkerIcon>
      <MarkerContent>Explored 4 files</MarkerContent>
    </Marker>
    <Marker>
      <template #render="{ props, children }">
        <a v-bind="props" href="#latest"><component :is="children" /></a>
      </template>
      <MarkerContent>Jump to the latest message</MarkerContent>
    </Marker>
  </div>
</template>

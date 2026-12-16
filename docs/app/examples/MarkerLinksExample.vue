<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
const toast = useDocsToaster();
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-8">
    <Marker>
      <template #render="{ props, children }">
        <a v-bind="props" href="#links-and-buttons"><component :is="children" /></a>
      </template>
      <MarkerIcon>
        <Icon name="i-lucide-git-branch" />
      </MarkerIcon>
      <MarkerContent>View the pull request</MarkerContent>
    </Marker>
    <Marker class="cursor-pointer transition-colors hover:text-highlighted">
      <template #render="{ props, children }">
        <button v-bind="props" type="button" @click="toast('Reverted the change')"><component :is="children" /></button>
      </template>
      <MarkerIcon>
        <Icon name="i-lucide-rotate-ccw" />
      </MarkerIcon>
      <MarkerContent>Revert this change</MarkerContent>
    </Marker>
  </div>
</template>

<script setup lang="ts">
import { ref, useTemplateRef } from "vue";
import { HoldToDelete, type HoldToDeleteStatus } from "../hold-to-delete/index.ts";

const hidden = ref(false);
const deleted = ref(false);
const status = ref<HoldToDeleteStatus>("idle");
const row = useTemplateRef<HTMLElement>("row");
</script>

<template>
  <div data-slot="example-hold-to-delete" style="display: flex; align-items: center; gap: 0.75rem">
    <span v-show="!hidden" ref="row" data-slot="example-hold-to-delete-item">{{ deleted ? "Deleted" : "draft.md" }}</span>
    <HoldToDelete v-model:status="status" :item="() => row" :commit="() => { deleted = true }" @delete="hidden = true" @undo="hidden = false" />
    <HoldToDelete label="" :commit="() => {}" />
  </div>
</template>

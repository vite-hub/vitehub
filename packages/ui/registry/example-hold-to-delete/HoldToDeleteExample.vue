<script setup lang="ts">
import { ref, useTemplateRef } from "vue";
import { Button } from "../button/index.ts";
import { HoldToDelete } from "../hold-to-delete/index.ts";

const hidden = ref(false);
const file = ref("draft.md");
const deleted = ref<string>();
const remove = (name: string) => () => {
  deleted.value = name;
};
const row = useTemplateRef<HTMLElement>("row");
</script>

<template>
  <div data-slot="example-hold-to-delete" style="display: flex; align-items: center; gap: 0.75rem">
    <span v-show="!hidden" ref="row" data-slot="example-hold-to-delete-item">{{ deleted ? `Deleted ${deleted}` : file }}</span>
    <HoldToDelete :item="() => row" :commit="remove(file)" @delete="hidden = true" @undo="hidden = false" />
    <HoldToDelete label="" :commit="() => {}" />
    <Button size="sm" label="Next file" @click="file = 'notes.md'" />
  </div>
</template>

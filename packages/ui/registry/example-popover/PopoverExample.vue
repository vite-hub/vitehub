<script setup lang="ts">
import { Button } from "../button/index.ts";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { ref } from "vue";

const open = ref(false);
</script>

<template>
  <div data-slot="example-popover" style="display: flex; gap: 0.75rem">
    <Popover v-model:open="open">
      <PopoverTrigger>
        <template #render="{ props, children }">
          <Button v-bind="props" data-slot="button" variant="outline"><component :is="children" /></Button>
        </template>
        Share
      </PopoverTrigger>
      <PopoverContent>
        <p style="margin: 0 0 0.5rem">Anyone with the link can view this deployment.</p>
        <PopoverClose>
          <template #render="{ props, children }">
            <Button v-bind="props" data-slot="button" size="sm"><component :is="children" /></Button>
          </template>
          Done
        </PopoverClose>
      </PopoverContent>
    </Popover>
  </div>
</template>

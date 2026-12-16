<script setup lang="ts">
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/vue/popover";
import { Button, Icon } from "@vite-hub/ui";
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-4 py-4">
    <Bubble align="end">
      <BubbleContent>Run the build script.</BubbleContent>
    </Bubble>
    <Bubble variant="destructive">
      <BubbleContent>Failed to run the command.</BubbleContent>
      <BubbleReactions>
        <Popover>
          <PopoverTrigger>
            <template #render="{ props }">
          <Button v-bind="props"
            variant="ghost"
            size="xs"
            aria-label="Show error details"
            class="aria-expanded:text-error"
          >
            <template #icon><Icon name="i-lucide-info" /></template>
          </Button>
          </template>
          </PopoverTrigger>
          <PopoverContent>
            <div class="flex max-w-xs flex-col gap-1 p-3 text-sm">
              <p class="font-medium text-highlighted">Command failed with exit code 1</p>
              <p class="text-muted">ENOENT: no such file or directory, open pnpm-lock.yaml</p>
            </div>
          </PopoverContent>
        </Popover>
      </BubbleReactions>
    </Bubble>
  </div>
</template>

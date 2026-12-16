<script setup lang="ts">
import { Button, Icon, Tooltip } from "@vite-hub/ui";
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-4 py-4">
    <Bubble variant="soft">
      <BubbleContent>Did you remove the stale route?</BubbleContent>
    </Bubble>
    <Bubble align="end">
      <BubbleContent>Yes, I removed it from the registry.</BubbleContent>
      <BubbleReactions>
        <Tooltip text="Read on Jan 5, 2026 at 4:32 PM">
          <Button
            variant="ghost"
            size="xs"
            aria-label="Read on Jan 5, 2026 at 4:32 PM"
          >
            <template #icon><Icon name="i-lucide-check" /></template>
          </Button>
        </Tooltip>
      </BubbleReactions>
    </Bubble>
  </div>
</template>

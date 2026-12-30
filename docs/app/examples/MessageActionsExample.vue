<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui";
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-8">
    <Message>
      <MessageContent>
        <Bubble variant="soft">
          <BubbleContent>The install failure comes from the workspace package.</BubbleContent>
        </Bubble>
        <MessageFooter>
          <Button variant="ghost" size="sm" aria-label="Copy">
            <template #icon><Icon name="i-lucide-copy" /></template>
          </Button>
          <Button variant="ghost" size="sm" aria-label="Like">
            <template #icon><Icon name="i-lucide-thumbs-up" /></template>
          </Button>
          <Button variant="ghost" size="sm" aria-label="Dislike">
            <template #icon><Icon name="i-lucide-thumbs-down" /></template>
          </Button>
        </MessageFooter>
      </MessageContent>
    </Message>
    <Message align="end">
      <MessageContent>
        <Bubble>
          <BubbleContent>Okay, send me a link. I will take a look.</BubbleContent>
        </Bubble>
        <MessageFooter class="gap-2">
          <span class="font-normal text-error">Failed to send</span>
          <Button variant="ghost" size="xs" aria-label="Retry">
            <template #icon><Icon name="i-lucide-refresh-cw" /></template>
          </Button>
        </MessageFooter>
      </MessageContent>
    </Message>
  </div>
</template>

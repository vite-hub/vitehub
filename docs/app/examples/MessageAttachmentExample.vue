<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-8">
    <Message align="end">
      <MessageContent>
        <Attachment orientation="vertical" class="w-40">
          <AttachmentMedia kind="image">
            <img src="/examples/my-pull-requests.jpg" alt="A list of open pull requests">
          </AttachmentMedia>
        </Attachment>
        <Bubble>
          <BubbleContent>Here is the screenshot. Can you add it to the release notes as the cover image?</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
    <Message>
      <MessageContent>
        <Bubble variant="soft">
          <BubbleContent>Done. Here are the release notes with the screenshot as the cover image.</BubbleContent>
        </Bubble>
        <Attachment>
          <AttachmentMedia>
            <Icon name="i-lucide-file-text" />
          </AttachmentMedia>
          <AttachmentContent>
            <AttachmentTitle>release-notes.pdf</AttachmentTitle>
            <AttachmentDescription>PDF · 2.4 MB</AttachmentDescription>
          </AttachmentContent>
          <AttachmentActions>
            <AttachmentAction label="Download release-notes.pdf"><Icon name="i-lucide-download" /></AttachmentAction>
          </AttachmentActions>
        </Attachment>
      </MessageContent>
    </Message>
    <Message align="end">
      <MessageContent>
        <Bubble>
          <BubbleContent>Thanks. Looks good.</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  </div>
</template>

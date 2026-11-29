<script setup lang="ts">
import { Markdown } from "../markdown/index.ts";

const image = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" fill="#e4e4e7"/><circle cx="56" cy="48" r="16" fill="#a1a1aa"/><path d="M0 120 60 70l30 24 28-20 42 46z" fill="#71717a"/></svg>')}`;

const value = `## Deploy notes

The **chat** route streams with \`streamText\`, and the cost grows as $O(n)$ in the message count.

\`\`\`ts [server/api/chat.post.ts]
export default defineEventHandler(async (event) => {
  const { messages } = await readBody(event);
  return streamText({ model, messages }).toUIMessageStreamResponse();
});
\`\`\`

![Preview of the deploy](${image})

- Run \`vitehub deploy\` from the app folder.
- Check the Console for the new version.
`;
</script>

<template>
  <div data-slot="example-markdown" style="min-width: 0; max-width: 36rem">
    <Markdown :value="value" />
  </div>
</template>

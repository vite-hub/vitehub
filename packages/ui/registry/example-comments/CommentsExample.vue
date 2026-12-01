<script setup lang="ts">
import { createCommentsClient, type CommentThread, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { provideComments, useComments } from "@vite-hub/ui/headless";
import { ref } from "vue";
import { CommentList, CommentPin, CommentSelectionBar, CommentToolbar } from "../comments/index.ts";

const ana: CommentUser = { id: "ana", name: "Ana Ruiz" };
const subject = { kind: "page", id: "/" } as const;
const thread: CommentThread = {
  anchor: { kind: "page" },
  author: ana,
  createdAt: 1_000,
  id: "thread-1",
  messages: [{ attachments: [], author: ana, body: "Check the price on this page.", createdAt: 1_000, id: "message-1", mentions: [], threadId: "thread-1" }],
  n: 1,
  scope: "page",
  status: "open",
  subject,
  updatedAt: 1_000,
};
const client = createCommentsClient({ transport: createMemoryTransport({ threads: [thread], user: ana, users: [ana] }), user: ana });
provideComments(useComments({ client, hotkey: false, subject }));

const active = ref(false);
const last = ref("Nothing yet");
</script>

<template>
  <div data-slot="example-comments" style="display: flex; flex-direction: column; gap: 1rem">
    <div data-slot="example-comments-row" style="display: flex; align-items: center; gap: 1rem; padding-top: 2rem">
      <CommentPin :number="1" :author="ana" status="open" excerpt="Check the price on this page." :active="active" @select="active = !active" />
      <CommentSelectionBar suggest @comment="last = 'Comment'" @suggest="last = 'Suggest'" />
    </div>
    <p data-slot="example-comments-last">{{ last }}</p>
    <div data-slot="example-comments-frame" style="height: 360px; overflow: hidden; position: relative; transform: translateZ(0)">
      <CommentToolbar />
      <CommentList />
    </div>
  </div>
</template>

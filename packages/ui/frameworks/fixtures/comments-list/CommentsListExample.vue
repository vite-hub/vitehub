<script setup lang="ts">
import { createCommentsClient, type CommentMessage, type CommentThread as CommentThreadModel, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { type FunctionalComponent, h, ref } from "vue";
import "../../../registry/core/vitehub.css";
import "../../../registry/comments/comments.css";
import { CommentComposer, CommentThread } from "../../../src/components/comments.ts";
import { CommentList, CommentPin, CommentSelectionBar, CommentToolbar, CommentTrigger } from "../../../registry/comments/index.ts";
import { provideComments, useComments } from "../../../src/headless/comments.ts";

const ana: CommentUser = { id: "ana", name: "Ana Ruiz", username: "ana" };
const ben: CommentUser = { id: "ben", name: "Ben Okafor", username: "ben" };
const people = [ana, ben];
const avatars = [{ id: "ana", name: "Ana Ruiz" }, { id: "ben", name: "Ben Okafor" }];
const subject = { kind: "page", id: "/" } as const;

function message(id: string, threadId: string, body: string, author: CommentUser, createdAt: number, attachments: string[] = []): CommentMessage {
  return { attachments, author, body, createdAt, id, mentions: [], threadId };
}

function thread(id: string, n: number, messages: CommentMessage[], status: "open" | "resolved"): CommentThreadModel {
  return { anchor: { kind: "page" }, author: messages[0]!.author, createdAt: messages[0]!.createdAt, id, messages, n, scope: "page", status, subject, updatedAt: messages.at(-1)!.createdAt, ...(status === "resolved" ? { resolvedBy: ben } : {}) };
}

const threads = [
  thread("thread-1", 1, [message("message-1", "thread-1", "Check the price on this page.", ana, 1_700_000_000_000)], "open"),
  thread("thread-2", 2, [message("message-2", "thread-2", "The hero image is too dark.", ben, 1_700_000_060_000)], "open"),
  thread("thread-3", 3, [message("message-3", "thread-3", "The footer link is fixed.", ben, 1_700_000_120_000)], "resolved"),
];

const client = createCommentsClient({ transport: createMemoryTransport({ threads, user: ana, users: people }), user: ana });
const comments = useComments({ client, hotkey: false, subject });
provideComments(comments);

const log = ref("Nothing yet.");
const pictures = ref<string[]>([]);
const reply = ref(thread("thread-4", 4, [message("message-4", "thread-4", "See the screenshots.", ben, 1_700_000_180_000)], "open"));

function addPictures() {
  pictures.value = ["one.png", "two.png"];
  reply.value = { ...reply.value, messages: [message("message-4", "thread-4", "See the screenshots.", ben, 1_700_000_180_000, pictures.value)] };
}

const attachmentUrl = (key: string) => ({ name: key, type: "image/png", url: `/pictures/${key}` });
const pinHover = ref("idle");
let hovers = 0;
function hovered() {
  hovers += 1;
  pinHover.value = `hovered ${hovers}`;
}
const Hint: FunctionalComponent<{ side: string; hint: string; shortcut: string }> = (props, { slots }) => h("span", { "data-slot": "example-hint", "data-side": props.side, "data-shortcut": props.shortcut, title: props.hint }, slots.default?.());
</script>

<template>
  <div data-slot="example-comments-list" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 32rem">
    <p data-slot="example-comments-list-state" role="status">{{ `open ${comments.openId.value ?? "none"}, mode ${comments.active.value ? "on" : "off"}, list ${comments.listOpen.value ? "open" : "closed"}` }}</p>
    <p data-slot="example-comments-list-log" role="status">{{ log }}</p>
    <CommentToolbar :people="avatars" />
    <CommentList />
    <div data-slot="example-comments-list-preview" style="pointer-events: none">
      <CommentList><template #preview="{ thread, text }"><em data-slot="example-preview">#{{ thread.n }} {{ text }}</em></template></CommentList>
    </div>
    <div data-slot="example-comments-list-row" style="pointer-events: none">
      <CommentList><template #row="{ thread, text }"><span data-slot="example-row">{{ thread.id }}: {{ text }}</span></template></CommentList>
    </div>
    <div data-slot="example-comments-list-parts" style="display: flex; gap: 0.5rem; align-items: center">
      <CommentPin :number="1" :author="ana" excerpt="Check the price" :active="comments.openId.value === 'thread-1'" @select="comments.open('thread-1', { scroll: false })" @hover="hovered" @leave="pinHover = 'left'" />
      <span data-slot="example-comments-list-pin">{{ pinHover }}</span>
      <CommentTrigger :count="2" :unseen="1" @click="log = 'Trigger pressed.'"><template #count="{ count }"><span data-slot="comment-count" data-example="">{{ count }} open</span></template></CommentTrigger>
      <CommentSelectionBar suggest :tooltip="Hint" @comment="log = 'Comment on the selection.'" @suggest="log = 'Suggest on the selection.'" />
    </div>
    <div data-slot="example-comments-list-composer">
      <CommentComposer :user="ana" :people="people" accept="image/*" @submit="log = `Sent: ${$event.body}, ${$event.files.length} files`" />
    </div>
    <button type="button" @click="addPictures">Add reply pictures</button>
    <div data-slot="example-comments-list-thread">
      <CommentThread :thread="reply" :user="ana" :people="people" :attachment-url="attachmentUrl" @reply="log = 'Replied.'" />
    </div>
  </div>
</template>

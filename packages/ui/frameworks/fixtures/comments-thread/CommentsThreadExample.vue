<script setup lang="ts">
import { createCommentsClient, type CommentMessage, type CommentThread as CommentThreadModel, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { ref } from "vue";
import "../../../registry/core/vitehub.css";
import "../../../registry/comments/comments.css";
import { CommentThread } from "../../../src/components/comment-thread.ts";
import { provideComments, useComments } from "../../../src/headless/comments.ts";

const ana: CommentUser = { id: "ana", name: "Ana Ruiz", username: "ana" };
const ben: CommentUser = { id: "ben", name: "Ben Okafor", username: "ben" };
const cy: CommentUser = { id: "cy", name: "Cy Lindqvist", username: "cy" };
const subject = { kind: "page", id: "/" } as const;

function message(id: string, threadId: string, body: string, author: CommentUser, createdAt: number): CommentMessage {
  return { attachments: [], author, body, createdAt, id, mentions: [], threadId };
}

function thread(id: string, n: number, messages: CommentMessage[], status: "open" | "resolved"): CommentThreadModel {
  return { anchor: { kind: "page" }, author: messages[0]!.author, createdAt: messages[0]!.createdAt, id, messages, n, scope: "page", status, subject, updatedAt: messages.at(-1)!.createdAt, ...(status === "resolved" ? { resolvedBy: ben } : {}) };
}

const open = ref(thread("thread-1", 1, [
  message("message-1", "thread-1", "Check the price on this page.", ana, 1_700_000_000_000),
  message("message-2", "thread-1", "It still says 12 euros.", ben, 1_700_000_060_000),
], "open"));
const resolved = ref<CommentThreadModel | undefined>(thread("thread-2", 2, [message("message-3", "thread-2", "The footer link is fixed.", ana, 1_700_000_120_000)], "resolved"));

const client = createCommentsClient({ transport: createMemoryTransport({ threads: [], user: ana, users: [ana, ben, cy] }), user: ana });
provideComments(useComments({ client, hotkey: false, subject }));

const people = [ana, ben, cy];
const log = ref("Nothing yet.");
const calls = ref(0);
const closes = ref(0);
const failNext = ref(false);
const hold = ref(false);
const broken = ref(false);
let sent = 0;
let release: (() => void) | undefined;

async function users(query: string) {
  if (broken.value) throw new Error("The lookup is down.");
  return [ben, cy].filter(person => person.name?.toLowerCase().includes(query.toLowerCase()) || person.username?.includes(query.toLowerCase()));
}

async function reply(body: string, mentions: string[]) {
  calls.value++;
  if (hold.value) await new Promise<void>(done => { release = done; });
  if (failNext.value) {
    failNext.value = false;
    throw new Error("The server refused the reply.");
  }
  sent++;
  const next = { ...message(`message-${3 + sent}`, open.value.id, body, ana, 1_700_000_200_000 + sent * 60_000), mentionNames: Object.fromEntries(mentions.map(id => [id, people.find(person => person.id === id)?.name ?? id])), mentions };
  open.value = { ...open.value, messages: [...open.value.messages, next], updatedAt: next.createdAt };
  log.value = `Replied: ${body}`;
}

function edit(messageId: string, body: string, mentions: string[]) {
  open.value = { ...open.value, messages: open.value.messages.map(item => item.id === messageId ? { ...item, body, editedAt: 1_700_000_900_000, mentions } : item) };
  log.value = `Edited: ${body}`;
}

function remove(messageId: string) {
  if (resolved.value?.messages.some(item => item.id === messageId)) resolved.value = undefined;
  log.value = `Deleted: ${messageId}`;
}

function resolve() {
  open.value = { ...open.value, resolvedBy: ben, status: "resolved" };
  log.value = "Resolved.";
}

function reopen() {
  open.value = { ...open.value, resolvedBy: undefined, status: "open" };
  log.value = "Reopened.";
}

function unhold() {
  release?.();
  release = undefined;
  hold.value = false;
}
</script>

<template>
  <div data-slot="example-comments-thread" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 28rem">
    <div>
      <button type="button" @click="failNext = true">Fail next send</button>
      <button type="button" @click="hold = true">Hold sends</button>
      <button type="button" @click="unhold">Release send</button>
      <button type="button" @click="broken = true">Break lookup</button>
      <button type="button" @click="broken = false">Fix lookup</button>
    </div>
    <p data-slot="example-comments-thread-log" role="status">{{ log }}</p>
    <p data-slot="example-comments-thread-calls">{{ `calls ${calls}, closes ${closes}` }}</p>
    <div data-slot="example-comments-thread-open">
      <CommentThread :thread="open" :user="ana" :people="people" :users="users" @reply="reply" @edit="edit" @delete="remove" @resolve="resolve" @reopen="reopen" @close="closes++" />
    </div>
    <div v-if="resolved" data-slot="example-comments-thread-resolved">
      <CommentThread :thread="resolved" :user="ana" :people="people" :users="users" :dismissible="false" @reply="reply" @edit="edit" @delete="remove" />
    </div>
  </div>
</template>

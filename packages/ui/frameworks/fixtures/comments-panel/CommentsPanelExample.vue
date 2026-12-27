<script setup lang="ts">
import { createCommentsClient, type CommentMessage, type CommentStatus, type CommentThread as CommentThreadModel, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { ref } from "vue";
import "../../../registry/core/vitehub.css";
import "../../../registry/comments/comments.css";
import { CommentCard } from "../../../src/components/comment-card.ts";
import { CommentCardComposer } from "../../../src/components/comment-card-composer.ts";
import { CommentPanel } from "../../../src/components/comment-panel.ts";

const ana: CommentUser = { id: "ana", name: "Ana Ruiz", username: "ana" };
const ben: CommentUser = { id: "ben", name: "Ben Okafor", username: "ben" };
const people = [ana, ben];
const subject = { kind: "page", id: "/" } as const;
const sources = [{ id: "web", label: "Web" }, { id: "mail", label: "Mail" }];
const anchor = { attach: "pin" as const, rect: { left: 40, top: 40, right: 64, bottom: 64 } };

function message(id: string, threadId: string, body: string, author: CommentUser, createdAt: number): CommentMessage {
  return { attachments: [], author, body, createdAt, id, mentions: [], threadId };
}

function thread(id: string, n: number, messages: CommentMessage[], status: CommentStatus): CommentThreadModel {
  return { anchor: { kind: "page" }, author: messages[0]!.author, createdAt: messages[0]!.createdAt, id, messages, n, scope: "page", status, subject, updatedAt: messages.at(-1)!.createdAt, ...(status === "resolved" ? { resolvedBy: ben } : {}) };
}

const threads = [
  thread("thread-1", 1, [message("message-1", "thread-1", "Check the price on this page.", ana, 1_700_000_000_000)], "open"),
  thread("thread-2", 2, [message("message-2", "thread-2", "The hero image is too dark.", ben, 1_700_000_060_000)], "open"),
  thread("thread-3", 3, [message("message-3", "thread-3", "The footer link is fixed.", ben, 1_700_000_120_000)], "resolved"),
];
let ids = 0;
crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;
const client = createCommentsClient({ transport: createMemoryTransport({ now: () => 1_700_000_300_000, threads, user: ana, users: people }), user: ana });
const grouped = ref(false);
const current = ref({ ...subject, id: "/" });

const selected = ref<string | null>(null);
const status = ref<CommentStatus>("open");
const active = ref<string[]>(["web", "mail"]);
const picked = ref("none");
const wide = ref(false);
const card = ref(false);
const failNext = ref(false);
const log = ref("Nothing yet.");
const composer = ref<InstanceType<typeof CommentCardComposer>>();

function submit(sent: { body: string }) {
  if (failNext.value) {
    failNext.value = false;
    composer.value?.fail("The server refused the comment.", sent.body);
    return;
  }
  log.value = `Sent: ${sent.body}`;
  card.value = false;
}

function close(reason: string) {
  log.value = reason;
  card.value = false;
}
</script>

<template>
  <div data-slot="example-comments-panel" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 28rem">
    <div>
      <button type="button" @click="grouped = !grouped">Group comments</button>
      <button type="button" @click="card = true">New comment</button>
      <button type="button" @click="failNext = true">Fail next send</button>
      <button type="button" @click="current = { ...subject, id: current.id === '/' ? '/next' : '/' }">Switch page</button>
    </div>
    <p data-slot="example-comments-panel-log" role="status">{{ log }}</p>
    <p data-slot="example-comments-panel-state">{{ `thread ${selected ?? "none"}, status ${status}, sources ${active.join(",") || "none"}, picked ${picked}` }}</p>
    <CommentCard v-if="card" :kind="wide ? 'thread' : 'composer'" :inset="wide ? { left: 140 } : undefined" style="z-index: 101" @keydown.f2="wide = !wide" :anchor="anchor" @close="close('Closed.')">
      <CommentCardComposer ref="composer" :people="people" :user="ana" @submit="submit" @cancel="close('Cancelled.')" />
    </CommentCard>
    <div data-slot="example-comments-panel-panel" style="height: 24rem; display: flex">
      <CommentPanel :inline="grouped" :group="grouped ? item => item.author.name : undefined" :client="client" :subject="current" v-model:thread="selected" v-model:status="status" v-model:active-sources="active" :people="people" :sources="sources" @select="picked = $event.id">
        <template #list-actions><span>Options</span></template>
        <template #group-header="{ group, threads }"><span>{{ `${group} (${threads.length})` }}</span></template>
      </CommentPanel>
    </div>
  </div>
</template>

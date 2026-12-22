<script setup lang="ts">
import { useComments } from "@vite-hub/ui";
import { createCommentsClient, type CommentThread } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";

const ana = { id: "ana", name: "Ana Ruiz" };
const ben = { id: "ben", name: "Ben Soto" };
const subject = { kind: "page", id: "/pricing" };
const now = Date.now();

function thread(n: number, author: typeof ana, body: string, imported = false): CommentThread {
  const id = `thread-${n}`;
  return {
    id,
    scope: "site",
    n,
    subject,
    anchor: { kind: "page" },
    status: "open",
    author,
    createdAt: now - n * 3_600_000,
    updatedAt: now - n * 3_600_000,
    messages: [{ id: `m${n}`, threadId: id, author, ...(imported ? { actor: { id: "import", via: "Import" } } : {}), body, mentions: [], attachments: [], createdAt: now - n * 3_600_000 }],
  };
}

const client = createCommentsClient({
  transport: createMemoryTransport({
    threads: [thread(1, ben, "Can we make the **Pro** price bigger?"), thread(2, ana, "The FAQ link is broken.", true), thread(3, ben, "Add the yearly price.")],
    user: ana,
    users: [ana, ben],
  }),
  user: ana,
});

const sources = [
  { id: "app", label: "App", icon: "i-lucide-message-square" },
  { id: "import", label: "Imported", icon: "i-lucide-download" },
];
const active = ref(["app", "import"]);
const state = useComments({ client, hotkey: false, subject });
const threads = computed(() => state.threads.value.filter((item) => active.value.includes(item.messages[0]?.actor?.via ? "import" : "app")));
const comments = {
  ...state,
  threads,
  counts: computed(() => ({
    open: threads.value.filter((item) => item.status === "open").length,
    resolved: threads.value.filter((item) => item.status === "resolved").length,
  })),
};
</script>

<template>
  <div class="h-[30rem] w-full max-w-sm overflow-hidden rounded-lg border border-default">
    <CommentPanel v-model:active-sources="active" :comments :sources inline unnumbered />
  </div>
</template>

<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { createCommentsClient } from "@vite-hub/comments/client";
import { type CommentAttachmentLink, type CommentCan, CommentThread, provideComments, useComments } from "@vite-hub/ui";
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { consoleDiagnostic } from "../diagnostics";

import type { CommentThread as CommentThreadModel } from "@vite-hub/comments/client";

import {
  consoleCommentsTransport,
  consoleCommentSubjectLabel,
  isConsoleCommentThread,
  readConsoleCommentAttachment,
  readConsoleCommentSession,
} from "../client/comment-thread";
import type { ConsoleCommentSession } from "../client/comment-thread";
import type { ConsoleOperationView } from "../definitions";
import { operationLink } from "../client/operation-view";
import { consoleQueryText } from "../client/route-query";
import { useConsoleToast } from "../client/toast";
import Icon from "./console-icon.vue";
import ConsoleState from "./console-state.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleTooltip from "./console-tooltip.vue";

/**
 * One comment thread in a side panel, opened from the Comments page. It uses the comment parts of `@vite-hub/ui`, and
 * each change runs a `comments.*` operation with the Console user, so the app's `authorize` decides what is allowed.
 * The comments state it provides gives the reply box its `@` mentions.
 */
const props = defineProps<{
  /** The id of the open thread. Without it the panel is closed. */
  id?: string;
  /** The thread as the list has it, so the panel opens without a request. */
  initial?: Record<string, unknown>;
  /** Derive the page link even when this thread is outside the active list filter. */
  view: ConsoleOperationView;
}>();
const emit = defineEmits<{ close: []; changed: [thread: CommentThreadModel]; removed: [id: string] }>();

const toast = useConsoleToast();
const client = createCommentsClient({ refreshOnFocus: false, transport: consoleCommentsTransport(() => props.id) });
const thread = shallowRef<CommentThreadModel>();
const error = shallowRef<unknown>();
const sessionError = shallowRef<unknown>();
const loading = ref(false);
const session = shallowRef<ConsoleCommentSession>();
const canWrite = computed(() => session.value?.capabilities.reply === true);
// What `comments.session` allows for this thread. The parts show only these controls; the operations check again.
const can: CommentCan = (action, { message }) => {
  const capabilities = session.value?.capabilities;
  if (!capabilities) return false;
  if (action === "edit" || action === "delete") return message !== undefined && capabilities[action].includes(message.id);
  return capabilities[action];
};
const link = computed(() => thread.value ? operationLink(thread.value, props.view) : undefined);

// The panel shows one thread and needs no pins, keys, or deep links, so the state does not start. It still gives the
// reply box the people to mention, and the parts the signed-in user and what that user may do.
const comments = useComments({
  autoStart: false,
  can,
  client,
  hotkey: false,
  subject: () => thread.value?.subject ?? { id: "/", kind: "page" },
  user: () => session.value?.user,
});
provideComments(comments);

const threadView = ref<{ close: () => void } | null>(null);
let navigationClosed: (() => void) | undefined;
function close(): void {
  if (navigationClosed) navigationClosed();
  else emit("close");
}

// Cancel URL-driven selection changes before they unmount a dirty reply or edit. A successful guarded close permits
// the requested navigation instead of emitting another URL change to the parent.
function canClose(): boolean {
  if (!threadView.value) return true;
  let allowed = false;
  navigationClosed = () => { allowed = true; };
  try {
    threadView.value.close();
    return allowed;
  } finally {
    navigationClosed = undefined;
  }
}
defineExpose({ canClose });
onBeforeRouteLeave(canClose);
onBeforeRouteUpdate((to, from) => {
  if (consoleQueryText(to.query.thread) !== consoleQueryText(from.query.thread)) return canClose();
});

const open = computed({
  get: () => Boolean(props.id),
  set: (value: boolean) => {
    if (value) return;
    if (threadView.value) threadView.value.close();
    else emit("close");
  },
});
const title = computed(() => (thread.value ? `Comment ${thread.value.n}` : "Comment"));
const where = computed(() => (thread.value ? `On ${consoleCommentSubjectLabel(thread.value.subject)}` : "Loading the thread"));

// Focus lands on the thread, as in CommentPanel, not on the first header button, whose tooltip would cover the title.
const root = ref<HTMLElement | null>(null);
let pendingFocus = false;
function focusLoadedThread(): void {
  if (!pendingFocus) return;
  void nextTick(() => {
    const target = root.value?.querySelector<HTMLElement>("[data-slot='comment-thread']");
    if (!target) return;
    target.focus();
    pendingFocus = false;
  });
}
function focusThread(): HTMLElement | null | undefined {
  pendingFocus = true;
  focusLoadedThread();
  return root.value?.querySelector<HTMLElement>("[data-slot='comment-thread']") ?? root.value?.closest<HTMLElement>("[role='dialog']");
}
watch(thread, focusLoadedThread, { flush: "post" });

let controller: AbortController | undefined;
async function load(): Promise<void> {
  controller?.abort();
  const id = props.id;
  if (!id) return;
  const current = new AbortController();
  controller = current;
  error.value = undefined;
  sessionError.value = undefined;
  loading.value = true;
  try {
    const listed = isConsoleCommentThread(props.initial) && props.initial.id === id ? props.initial : undefined;
    const found = listed ?? (await client.get({ threadId: id }));
    if (current.signal.aborted) return;
    if (!found) throw consoleDiagnostic("CONSOLE_NOT_FOUND", "This thread was deleted, or you may not read it.");
    thread.value = found;
    const currentSession = await readConsoleCommentSession(found.subject, current.signal, found.id);
    if (current.signal.aborted) return;
    session.value = currentSession;
  } catch (cause) {
    if (current.signal.aborted) return;
    error.value = cause;
  } finally {
    if (controller === current) loading.value = false;
  }
}

// Keep the authorized files local to this panel, and release their object URLs when it changes or closes.
const attachmentLinks = shallowRef(new Map<string, CommentAttachmentLink>());
const attachmentError = shallowRef<unknown>();
let attachmentController: AbortController | undefined;
const attachmentUrl = (key: string) => attachmentLinks.value.get(key);
function clearAttachments(): void {
  attachmentController?.abort();
  for (const link of attachmentLinks.value.values()) URL.revokeObjectURL(link.url);
  attachmentLinks.value = new Map();
  attachmentError.value = undefined;
}
async function loadAttachments(): Promise<void> {
  attachmentController?.abort();
  const current = new AbortController();
  attachmentController = current;
  attachmentError.value = undefined;
  const keys = new Set(thread.value?.messages.flatMap(message => message.attachments) ?? []);
  const retained = new Map(attachmentLinks.value);
  for (const [key, link] of retained) {
    if (keys.has(key)) continue;
    URL.revokeObjectURL(link.url);
    retained.delete(key);
  }
  attachmentLinks.value = retained;
  await Promise.all([...keys].filter(key => !retained.has(key)).map(async key => {
    try {
      const file = await readConsoleCommentAttachment(key, current.signal);
      if (current.signal.aborted) return;
      const bytes = Uint8Array.from(atob(file.data), character => character.charCodeAt(0));
      // The operation marks safe preview types; other files download as binary, including HTML and SVG.
      const type = file.inline ? file.type : "application/octet-stream";
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      attachmentLinks.value = new Map(attachmentLinks.value).set(key, { name: file.name, type, url });
    } catch (cause) {
      if (!current.signal.aborted) attachmentError.value = cause;
    }
  }));
}
watch(thread, () => void loadAttachments());

watch(
  () => props.id,
  () => {
    pendingFocus = false;
    clearAttachments();
    thread.value = undefined;
    session.value = undefined;
    void load();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  controller?.abort();
  clearAttachments();
});

async function update(next: CommentThreadModel): Promise<void> {
  if (props.id !== next.id) return;
  thread.value = next;
  emit("changed", next);
  session.value = undefined;
  sessionError.value = undefined;
  const current = controller;
  try {
    const currentSession = await readConsoleCommentSession(next.subject, current?.signal, next.id);
    if (props.id === next.id && !current?.signal.aborted) session.value = currentSession;
  } catch (cause) {
    // The mutation succeeded. A failed capability refresh must not leave a reply looking unsent.
    if (props.id === next.id && !current?.signal.aborted) sessionError.value = cause;
  }
}

function gone(id: string): void {
  toast.show({ title: "Comment deleted" });
  emit("removed", id);
  emit("close");
}

// CommentThread shows a failure of these handlers next to the reply box. Deleting the first message deletes the thread,
// and the part asks first.
async function reply(body: string, mentions: string[]): Promise<void> {
  if (thread.value) await update(await comments.reply(thread.value.id, body, mentions));
}
async function edit(messageId: string, body: string, mentions: string[]): Promise<void> {
  if (thread.value) await update(await comments.edit(thread.value.id, messageId, body, mentions));
}
async function remove(messageId: string): Promise<void> {
  const id = thread.value?.id;
  if (!id) return;
  const next = await comments.remove(id, messageId);
  if (next) await update(next);
  else gone(id);
}
async function resolve(): Promise<void> {
  if (thread.value) await update(await comments.resolve(thread.value.id));
}
async function reopen(): Promise<void> {
  if (thread.value) await update(await comments.reopen(thread.value.id));
}
</script>

<template>
  <ConsoleDialog v-model:open="open" sheet :title="title" :description="where" :initial-focus="focusThread">
    <template #content>
      <div ref="root" class="console-comment-thread flex h-full min-h-0 flex-col">
        <div v-if="error || !thread" class="flex items-center justify-between gap-2 border-b border-default py-1.5 ps-3 pe-2">
          <span class="font-semibold text-highlighted">{{ title }}</span>
          <Button aria-label="Close" data-variant="ghost" data-size="xs" data-square @click="emit('close')"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
        </div>
        <ConsoleState v-if="error" :error="error" title="Couldn't load the thread" :retry="load" />
        <p v-else-if="!thread" role="status" class="p-4 text-sm text-muted">Loading the thread…</p>
        <CommentThread
          v-else
          ref="threadView"
          :attachments="false"
          :attachment-url="attachmentUrl"
          :dismissible="false"
          :error="sessionError ? 'The change was saved, but your permissions could not be refreshed. Reopen the thread to try again.' : undefined"
          :read-only="loading"
          :thread="thread"
          :on-reply="reply"
          :on-edit="edit"
          :on-delete="remove"
          :on-resolve="resolve"
          :on-reopen="reopen"
          @close="close"
        >
          <template #actions>
            <ConsoleTooltip v-if="link" :text="view.link?.label ?? 'Open page'">
              <a data-slot="button" :aria-label="view.link?.label ?? 'Open page'" data-variant="ghost" data-size="xs" data-square :href="link" target="_blank" rel="noreferrer"><Icon name="i-lucide-external-link" data-slot="leadingIcon" /></a>
            </ConsoleTooltip>
          </template>
          <template #anchor="{ thread: current }">
            <p class="mx-3 mt-3 text-xs text-muted">
              On <span class="font-mono text-highlighted">{{ consoleCommentSubjectLabel(current.subject) }}</span>
            </p>
            <blockquote v-if="current.anchor.kind === 'text'" data-slot="comment-thread-quote">{{ current.anchor.exact }}</blockquote>
          </template>
        </CommentThread>
        <p v-if="attachmentError" role="alert" class="border-t border-default px-3 py-2 text-xs text-muted">
          Some attachments could not be loaded.
          <Button data-variant="ghost" data-size="xs" @click="loadAttachments"><span data-slot="label">Retry</span></Button>
        </p>
        <p v-if="thread && !loading && !canWrite && !sessionError" class="border-t border-default px-3 py-2 text-xs text-muted">
          You can read this thread. The app's <code>authorize</code> policy does not let you reply to it.
        </p>
      </div>
    </template>
  </ConsoleDialog>
</template>

<style scoped>
/* The thread fills the panel, its messages scroll, and the reply box stays at the bottom. */
.console-comment-thread :deep([data-slot="comment-thread"]) {
  flex: 1;
  min-height: 0;
}

.console-comment-thread :deep([data-slot="comment-thread-messages"]) {
  flex: 1;
  max-height: none;
}

/* The reply box sits at the bottom of the panel, so its mention menu opens upward. */
.console-comment-thread :deep([data-slot="comment-composer-mentions"]) {
  bottom: 100%;
  margin: 0 0 0.25rem;
  top: auto;
}
</style>

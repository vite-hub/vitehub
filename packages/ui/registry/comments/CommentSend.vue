<script setup lang="ts">
import "../core/vitehub.css";
import "@vite-hub/ui/comment-send.css";
import { ArrowUpRight, Check, CircleAlert, Copy, Inbox, Link, LoaderCircle, RotateCcw, Send, X } from "@lucide/vue";
import type { CommentSendClient, CommentSendState } from "@vite-hub/comments/client";
import { createSpring, isMotionOff } from "@vite-hub/ui/motion";
import { computed, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, shallowRef, useTemplateRef, watch } from "vue";
import { useCopy } from "../copy-button/use-copy.ts";
import { announce, prepareAnnouncer } from "../core/announce.ts";
import { agentLogos } from "./agent-logos.ts";
import type { CommentSendProps } from "./types.ts";

defineOptions({ name: "CommentSend" });
const props = defineProps<CommentSendProps>();

const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const comments = (count: number) => `${count} ${count === 1 ? "comment" : "comments"}`;

function message(state: CommentSendState): string | undefined {
  switch (state.status) {
    case "pairing":
      if (state.reason === "expired") return "Setup code expired.";
      if (state.reason === "refused") return `That URL isn't ${state.agent.host}.`;
      return `Setup prompt copied. Paste it in the ${agentLogos[state.agent.logo].thread} that should get your comments.`;
    case "confirm":
      return `${state.agent.name} at ${state.agent.host} wants your comments from this site.`;
    case "sent":
      return state.inbox ? "In inbox." : "Sent.";
    case "working":
      return "Working.";
    case "failed":
      return "Not delivered.";
    case "limited":
      return `Limit reached, try at ${time.format(state.retryAt)}.`;
    default:
      return undefined;
  }
}

const { copy } = useCopy();
const copyPrompt = (prompt: Promise<string>) => copy(() => prompt);
const state = shallowRef<CommentSendState>(props.client.state);
const root = useTemplateRef<HTMLElement>("root");
let stop: (() => void) | undefined;
let unsubscribe: (() => void) | undefined;

function follow(client: CommentSendClient) {
  unsubscribe?.();
  stop?.();
  state.value = client.state;
  unsubscribe = client.onChange(() => (state.value = client.state));
  stop = client.start();
}
onMounted(() => {
  prepareAnnouncer(root.value);
  follow(props.client);
});
watch(() => props.client, follow);
onBeforeUnmount(() => {
  unsubscribe?.();
  stop?.();
});

watch(() => state.value.status === "pairing" ? `${state.value.status}:${state.value.reason ?? ""}` : state.value.status, () => {
  const text = message(state.value);
  if (text) announce(root.value, text);
});

function onKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (state.value.status !== "pairing" && state.value.status !== "confirm") return;
  event.preventDefault();
  props.client.cancel();
}
watch(() => state.value.status === "pairing" || state.value.status === "confirm", (listening) => {
  if (listening) document.addEventListener("keydown", onKeydown);
  else document.removeEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => document.removeEventListener("keydown", onKeydown));

let before = 0;
let focused = false;
function clearWidth(element: HTMLElement) {
  element.style.removeProperty("width");
  element.style.removeProperty("overflow");
  element.style.removeProperty("box-sizing");
}
function renderWidth(value: number) {
  const element = root.value;
  if (!element) return;
  if (!width.active) return clearWidth(element);
  element.style.boxSizing = "border-box";
  element.style.overflow = "hidden";
  element.style.width = `${value}px`;
}
const width = createSpring(0, renderWidth);
onBeforeUnmount(() => width.stop());
const motionSkipped = (element: Element) => !element.isConnected || typeof requestAnimationFrame !== "function" || isMotionOff(element);
const activeElement = () => {
  const node = root.value?.getRootNode();
  return node instanceof Document || node instanceof ShadowRoot ? node.activeElement : null;
};
onBeforeUpdate(() => {
  before = root.value?.offsetWidth ?? 0;
  const active = activeElement();
  focused ||= Boolean(active && root.value?.contains(active));
});
onUpdated(() => {
  const element = root.value;
  if (!element) return;
  clearWidth(element);
  const after = element.offsetWidth;
  if (before && after && before !== after && !motionSkipped(element)) {
    if (!width.active) width.set(before);
    width.to(after);
    if (width.active) renderWidth(width.value);
  }
  else width.stop();
  const active = activeElement();
  if (!focused || (active && active !== element.ownerDocument.body && !element.contains(active))) return void (focused = false);
  if (active && element.contains(active)) return;
  const next = element.querySelector<HTMLElement>("button, a");
  if (!next) return;
  focused = false;
  void nextTick(() => next.focus({ preventScroll: true }));
});

let lastInbox = false;
const sendAs = computed(() => {
  const current = state.value;
  if (current.status === "idle") return current.count > 0 ? { count: current.count, inbox: current.inbox } : undefined;
  if (current.status === "sent" || current.status === "working") return current.count > 0 ? { count: current.count, inbox: Boolean(current.agent && !current.agent.host) } : undefined;
  return undefined;
});
watch(sendAs, (send) => {
  if (send) lastInbox = send.inbox;
}, { flush: "sync", immediate: true });
const held = computed(() => state.value.status === "sending" ? { count: state.value.count, inbox: lastInbox } : undefined);
const empty = computed(() => state.value.status === "idle" && state.value.count === 0);
const contentKey = computed(() => state.value.status === "pairing" ? `pairing-${state.value.reason ?? ""}` : state.value.status);
const send = () => void props.client.send(copyPrompt);
</script>

<template>
  <div
    ref="root"
    data-slot="comment-send"
    role="group"
    aria-label="Send comments to your agent"
    :data-status="state.status"
    :data-reason="state.status === 'pairing' ? state.reason : undefined"
    :hidden="empty || undefined"
  >
    <span :key="contentKey" data-slot="comment-send-content">
      <template v-if="state.status === 'pairing' && state.reason === 'expired'">
        <span data-slot="comment-send-status" data-tone="warning"><CircleAlert class="vh-comment-send-icon" aria-hidden="true" />Setup code expired</span>
      </template>
      <template v-else-if="state.status === 'pairing' && state.reason === 'refused'">
        <span data-slot="comment-send-status" data-tone="error"><CircleAlert class="vh-comment-send-icon" aria-hidden="true" />That URL isn't {{ state.agent.host }}</span>
      </template>
      <template v-else-if="state.status === 'pairing'">
        <span data-slot="comment-send-status">
          <span aria-hidden="true" :data-logo="state.agent.logo" data-slot="comment-send-logo"><svg fill="currentColor" :viewBox="agentLogos[state.agent.logo].viewBox" xmlns="http://www.w3.org/2000/svg"><path :d="agentLogos[state.agent.logo].path" /></svg></span>
          <span data-slot="comment-send-message"><span data-wide="">Setup prompt copied. </span><b>Paste it in the {{ agentLogos[state.agent.logo].thread }}</b><span data-wide=""> that should get your comments</span></span>
        </span>
        <span data-slot="comment-send-status" aria-label="Waiting for the agent" data-icon="" role="img"><LoaderCircle class="vh-comment-send-icon vh-comment-send-spin" aria-hidden="true" /></span>
      </template>
      <template v-if="state.status === 'pairing' && state.reason">
        <button type="button" data-slot="comment-send-action" data-action="copy-again" @click="void props.client.copyAgain(copyPrompt)"><Copy class="vh-comment-send-icon" aria-hidden="true" />Copy again</button>
      </template>
      <template v-if="state.status === 'confirm'">
        <span data-slot="comment-send-status">
          <span aria-hidden="true" :data-logo="state.agent.logo" data-slot="comment-send-logo"><svg fill="currentColor" :viewBox="agentLogos[state.agent.logo].viewBox" xmlns="http://www.w3.org/2000/svg"><path :d="agentLogos[state.agent.logo].path" /></svg></span>
          <span data-slot="comment-send-message" :title="state.agent.host"><b>{{ state.agent.name }}</b><template v-if="state.agent.host"> · {{ state.agent.host }}</template><span data-wide=""> wants your comments from this site</span></span>
        </span>
        <button type="button" data-slot="comment-send-action" data-action="allow" data-variant="on" @click="void props.client.allow()"><Check class="vh-comment-send-icon" aria-hidden="true" />Allow and send {{ state.count }}</button>
      </template>
      <template v-if="state.status === 'pairing' || state.status === 'confirm'">
        <button
          type="button"
          data-slot="comment-send-action"
          data-action="cancel"
          data-icon=""
          :aria-label="state.status === 'confirm' ? `Don't allow` : 'Cancel connect'"
          :title="`${state.status === 'confirm' ? `Don't allow` : 'Cancel connect'} (Esc)`"
          @click="props.client.cancel()"
        >
          <X class="vh-comment-send-icon" aria-hidden="true" />
        </button>
      </template>
      <span v-if="held" data-slot="comment-send-hold">
        <span data-slot="comment-send-status"><LoaderCircle class="vh-comment-send-icon vh-comment-send-spin" aria-hidden="true" />Sending</span>
        <span aria-hidden="true" data-slot="comment-send-hold-copy"><Inbox v-if="held.inbox" class="vh-comment-send-icon" aria-hidden="true" /><Send v-else class="vh-comment-send-icon" aria-hidden="true" />{{ held.inbox ? "To inbox" : "Send" }}<span data-slot="comment-send-count">{{ held.count }}</span></span>
      </span>
      <span v-if="state.status === 'sent'" data-slot="comment-send-status"><Check class="vh-comment-send-icon" aria-hidden="true" />{{ state.inbox ? "In inbox" : "Sent" }}</span>
      <template v-if="state.status === 'working'">
        <span data-slot="comment-send-status"><span aria-hidden="true" data-slot="comment-send-dot" />Working</span>
        <a
          v-if="state.thread"
          data-slot="comment-send-action"
          data-action="open"
          :aria-label="`Open the ${state.agent?.name ?? 'agent'} thread`"
          :href="state.thread"
          rel="noopener"
          target="_blank"
        >Open thread<ArrowUpRight class="vh-comment-send-icon" aria-hidden="true" /></a>
      </template>
      <button
        v-if="sendAs"
        type="button"
        data-slot="comment-send-action"
        data-action="send"
        :aria-label="`${sendAs.inbox ? 'Send to inbox' : 'Send'}: ${comments(sendAs.count)}`"
        :title="`Send ${comments(sendAs.count)} that wait for an answer to your agent`"
        @click="send"
      ><Inbox v-if="sendAs.inbox" class="vh-comment-send-icon" aria-hidden="true" /><Send v-else class="vh-comment-send-icon" aria-hidden="true" />{{ sendAs.inbox ? "To inbox" : "Send" }}<span data-slot="comment-send-count">{{ sendAs.count }}</span></button>
      <button
        v-if="state.status === 'idle' && state.count > 0 && state.canPairAnother"
        type="button"
        data-slot="comment-send-action"
        data-action="pair-another"
        @click="void props.client.pairAnother(copyPrompt)"
      ><Link class="vh-comment-send-icon" aria-hidden="true" />Pair another agent</button>
      <template v-if="state.status === 'failed'">
        <span data-slot="comment-send-status" data-tone="error" :title="state.reason"><CircleAlert class="vh-comment-send-icon" aria-hidden="true" />Not delivered</span>
        <button type="button" data-slot="comment-send-action" data-action="retry" :aria-label="`Retry: send ${comments(state.count)} again`" @click="send"><RotateCcw class="vh-comment-send-icon" aria-hidden="true" />Retry</button>
      </template>
      <span v-if="state.status === 'limited'" data-slot="comment-send-status" data-tone="warning"><CircleAlert class="vh-comment-send-icon" aria-hidden="true" />Limit reached, try at {{ time.format(state.retryAt) }}</span>
    </span>
  </div>
</template>

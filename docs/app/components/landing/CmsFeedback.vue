<script setup lang="ts">
import { Button, Icon, CommentComposer, CommentPin, CommentSelectionBar } from "@vite-hub/ui";
import { onKeyStroke, useEventListener } from "@vueuse/core";

const props = defineProps<{ title: string; suggestion: string; example?: boolean; pressing?: boolean; target?: HTMLElement | null; selecting?: boolean; message?: string }>();
const emit = defineEmits<{ interact: []; comment: [quote: string, body: string, headline: boolean] }>();
const copy = useTemplateRef("copy");
const bar = useTemplateRef("bar");
const card = useTemplateRef("card");
const pointer = computed(() => bar.value || card.value?.querySelector<HTMLElement>('[data-slot="prompt-input-submit"]') || props.target);
const selection = ref<{ quote: string; headline: boolean }>();
const pending = defineModel<{ quote: string; body: string; top: string; headline: boolean }>({ required: true });
const anchor = ref({ left: "50%", top: "0px" });
const mia = { id: "mia", name: "Mia" };

useEventListener(() => copy.value?.ownerDocument, "selectionchange", () => {
  const selected = window.getSelection();
  selection.value = undefined;
  if (!selected?.rangeCount || selected.isCollapsed || !copy.value) return;
  const range = selected.getRangeAt(0);
  if (!copy.value.contains(range.commonAncestorContainer)) return;
  emit("interact");
  const quote = selected.toString().trim();
  if (!quote) return;
  selection.value = { quote, headline: !!copy.value.querySelector("[data-headline]")?.contains(range.commonAncestorContainer) };
  const box = copy.value.getBoundingClientRect();
  const rect = range.getBoundingClientRect();
  anchor.value = { left: `clamp(4rem, ${rect.left - box.left + rect.width / 2}px, 100% - 4rem)`, top: `${rect.top - box.top}px` };
});

onKeyStroke("c", (event) => {
  if (!selection.value || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  compose();
});

function compose() {
  emit("interact");
  const { quote, headline } = selection.value ?? { quote: props.title, headline: true };
  pending.value = { quote, headline, body: quote === pending.value.quote ? pending.value.body : "", top: anchor.value.top };
  window.getSelection()?.removeAllRanges();
  nextTick(() => card.value?.querySelector("textarea")?.focus());
}

function suggest() {
  pending.value = { ...pending.value, quote: pending.value.quote || props.title, body: `Title: ${props.suggestion}` };
  card.value?.querySelector("textarea")?.focus();
}

function editNote() {
  if (props.message !== undefined) {
    pending.value = { quote: props.title, body: props.message, top: "45%", headline: false };
  }
  emit("interact");
}

function submit(body: string) {
  emit("comment", pending.value.quote || props.title, body, pending.value.headline);
  clear();
}

function clear() {
  pending.value = { quote: "", body: "", top: "", headline: true };
}
</script>

<template>
  <div class="relative">
    <div ref="copy" @pointerdown="emit('interact')">
      <slot :compose="compose" />
    </div>
    <div v-if="selection || selecting" ref="bar" class="ui-sdk absolute z-20 -translate-x-1/2 -translate-y-full pb-2" :style="selecting ? { left: '50%', top: '45%' } : anchor">
      <CommentSelectionBar @comment="compose" />
    </div>
    <div
      v-if="example || pending.quote || message !== undefined" ref="card" class="ui-sdk comment-card absolute inset-x-0 z-10 -mt-2 max-w-sm -translate-y-full rounded-xl border border-accented bg-default p-3 text-sm shadow-lg"
      :class="example ? 'top-0 ml-auto' : 'mx-auto'"
      :style="!example ? { top: message !== undefined ? '45%' : pending.top } : undefined"
      @focusin="editNote"
    >
      <div class="mb-2 flex items-center gap-2">
        <span class="relative size-7 shrink-0"><CommentPin class="top-full left-0" :author="mia" active draft @select="compose" /></span>
        <strong class="shrink-0">Mia</strong>
        <span class="truncate border-l-2 border-warning pl-2 text-muted">{{ pending.quote || title }}</span>
        <Button v-if="!example" class="ml-auto" size="xs" variant="ghost" aria-label="Close comment" @click="emit('interact'); clear()">
          <template #icon><Icon name="i-lucide-x" /></template>
        </Button>
      </div>
      <Button v-if="pending.headline && !pending.body && message === undefined && suggestion" size="xs" variant="outline" class="mb-2" @click="suggest">
        <template #icon><Icon name="i-lucide-pen-line" /></template>
        Title: {{ suggestion }}
      </Button>
      <CommentComposer
        :model-value="message ?? pending.body" :user="mia" size="sm" layout="row" label="Page comment" submit-label="Comment as Mia"
        :guard="false" :attachments="false" :autofocus="false" :maxlength="240"
        @update:model-value="pending = { ...pending, quote: pending.quote || title, body: $event }" @submit="submit($event.body)" @cancel="clear"
      />
    </div>
    <LandingCmsPointer v-if="target && pointer" name="Mia" :pressing="pressing" class="text-error" :target="pointer" />
  </div>
</template>

<style scoped>
.comment-card :deep([data-slot="prompt-input-submit"]) {
  background: var(--color-black);
  color: var(--color-white);
  opacity: 1;
}

.comment-card :deep([data-slot="prompt-input-submit"]:disabled) {
  color: var(--color-neutral-300);
}
</style>

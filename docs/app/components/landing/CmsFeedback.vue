<script setup lang="ts">
import { CommentComposer, CommentPin, CommentSelectionBar } from "@vite-hub/ui";
import { onKeyStroke, useEventListener } from "@vueuse/core";

const props = defineProps<{ title: string; example?: boolean; target?: HTMLElement | null; selecting?: boolean; message?: string }>();
const emit = defineEmits<{ interact: []; comment: [quote: string, body: string] }>();
const copy = useTemplateRef("copy");
const bar = useTemplateRef("bar");
const card = useTemplateRef("card");
const pointer = computed(() => bar.value || card.value?.querySelector<HTMLElement>('[data-slot="prompt-input-submit"]') || props.target);
const selection = ref("");
const quote = ref("");
const note = ref("");
const anchor = ref({ left: "50%", top: "0px" });
const mia = { id: "mia", name: "Mia" };

useEventListener(() => copy.value?.ownerDocument, "selectionchange", () => {
  const selected = window.getSelection();
  selection.value = "";
  if (!selected?.rangeCount || selected.isCollapsed || !copy.value) return;
  const range = selected.getRangeAt(0);
  if (!copy.value.contains(range.commonAncestorContainer)) return;
  emit("interact");
  selection.value = selected.toString().trim();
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
  quote.value = selection.value || props.title;
  window.getSelection()?.removeAllRanges();
  nextTick(() => card.value?.querySelector("textarea")?.focus());
}

function editNote() {
  if (props.message !== undefined) {
    quote.value = props.title;
    note.value = props.message;
  }
  emit("interact");
}

function submit(body: string) {
  emit("comment", quote.value || props.title, body);
  note.value = "";
  quote.value = "";
}
</script>

<template>
  <div class="relative">
    <div ref="copy" @pointerdown="emit('interact')">
      <slot :compose="compose" />
    </div>
    <div v-if="selection || selecting" ref="bar" class="ui-sdk absolute z-10 -translate-x-1/2 -translate-y-full pb-2" :style="selecting ? { left: '50%', top: '45%' } : anchor">
      <CommentSelectionBar @comment="compose" />
    </div>
    <div
      v-if="example || quote || message !== undefined" ref="card" class="ui-sdk rounded-xl border border-accented bg-default p-3 text-sm shadow-lg"
      :class="example ? 'relative mt-5 sm:ml-auto sm:max-w-sm' : 'absolute inset-x-0 z-10 mx-auto max-w-sm -translate-y-full -mt-2'"
      :style="!example ? { top: message !== undefined ? '45%' : anchor.top } : undefined"
      @focusin="editNote"
    >
      <div class="mb-2 flex items-center gap-2">
        <span class="relative size-7 shrink-0"><CommentPin class="top-full left-0" :author="mia" active draft @select="compose" /></span>
        <strong>Mia</strong>
        <span class="truncate border-l-2 border-warning pl-2 text-muted">{{ quote || title }}</span>
        <UButton v-if="!example" class="ml-auto" size="xs" variant="ghost" aria-label="Close comment" icon="i-lucide-x" @click="emit('interact'); quote = ''" />
      </div>
      <CommentComposer
        :model-value="message ?? note" :user="mia" size="sm" layout="row" label="Page comment" submit-label="Comment as Mia"
        :guard="false" :attachments="false" :autofocus="false" :maxlength="240"
        @update:model-value="note = $event" @submit="submit($event.body)" @cancel="quote = ''"
      />
    </div>
    <LandingCmsPointer v-if="target && pointer" name="Mia" class="text-error" :target="pointer" />
  </div>
</template>

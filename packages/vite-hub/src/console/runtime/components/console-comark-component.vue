<script setup lang="ts">
import { NodeViewContent, NodeViewWrapper, nodeViewProps } from "@tiptap/vue-3";
import { sourcePathAt } from "@vite-hub/ui/editor-preview";
import { Button } from "@ui-sdk/vue/button";
import { computed, shallowRef } from "vue";
import { componentPropName, readComponentProp, writeComponentProp } from "../client/editor";
import { useConsoleMediaPicker } from "../client/media";
import type { ConsoleBlockTarget } from "../client/preview";
import { consoleFieldLabel } from "../client/schema-form";

import type { PropType } from "vue";
import type { ConsoleDocumentComponent } from "../definitions";
import Icon from "./console-icon.vue";
import ConsoleMenu from "./console-menu.vue";
import type { ConsoleMenuItem } from "./console-overlay";
import ConsoleComarkProps from "./console-comark-props.vue";
import ConsolePopover from "./console-popover.vue";

const props = defineProps({
  ...nodeViewProps,
  actions: { type: Function as PropType<(getPos: () => number | undefined) => ConsoleMenuItem[][]>, required: true },
  reveal: Function as PropType<(target: ConsoleBlockTarget) => void>,
  editable: { type: Boolean, required: true },
  definition: { type: Object as PropType<ConsoleDocumentComponent>, required: true },
});

const actions = shallowRef<ConsoleMenuItem[][]>([]);
function toggleActions(open: boolean) {
  actions.value = open ? props.actions(props.getPos) : [];
}

const entries = computed(() => Object.entries(props.definition.props).map(([key, prop]) => {
  const attrs = props.node.attrs.props ?? {};
  const name = componentPropName(attrs, key, prop.type);
  const value = readComponentProp(attrs, name, prop.type);
  return {
    ...prop,
    label: consoleFieldLabel(key.replace(/^:/, "")),
    name,
    options: name.startsWith(":") ? undefined : prop.options,
    value: value === undefined ? prop.default : value,
  };
}));
const picker = useConsoleMediaPicker();

function showInPreview(): void {
  const lines: string[] = [];
  props.node.descendants(node => {
    if (node.isTextblock && node.textContent.trim()) lines.push(node.textContent.trim());
    return !node.isTextblock;
  });
  const position = props.getPos();
  props.reveal?.({ path: position === undefined ? undefined : sourcePathAt(props.editor.state.doc, position), text: lines });
}

async function choose(name: string): Promise<void> {
  const entry = entries.value.find(entry => entry.name === name);
  if (!picker || !entry || (entry.type !== "image" && entry.type !== "file")) return;
  const [item] = await picker.pick({ accept: entry.type === "image" ? ["image/*"] : undefined, files: [], kind: entry.type, multiple: false, store: entry.store });
  if (item) update(name, picker.resolveSrc?.(item.src) ?? item.src);
}

function update(name: string, raw: unknown): void {
  if (!props.editable || !props.editor.isEditable) return;
  const type = entries.value.find(entry => entry.name === name)?.type;
  let value: unknown = raw;
  if (type === "number") value = raw === null || raw === undefined || raw === "" ? undefined : Number(raw);
  if (type === "json") {
    try {
      value = String(raw).trim() ? JSON.parse(String(raw)) : undefined;
    }
    catch {
      return;
    }
  }
  props.updateAttributes({ props: writeComponentProp(props.node.attrs.props ?? {}, name, value) ?? null });
}
</script>

<template>
  <NodeViewWrapper
    v-if="definition.kind === 'inline'"
    as="span"
    class="vitehub-comark-inline rounded-md bg-elevated px-1 py-px text-[max(0.9em,0.75rem)] ring-1 ring-default ring-inset"
    :data-component="definition.name"
  >
    <NodeViewContent as="span" />
    <ConsolePopover v-if="entries.length" align="start">
      <!-- Inside running text, so it sizes with the text around it instead of taking a UButton size. -->
      <button
        type="button"
        contenteditable="false"
        class="ms-1 inline-flex rounded-md px-1 align-baseline font-mono text-[max(0.8em,0.75rem)] text-muted hover:bg-accented disabled:pointer-events-none"
        :disabled="!editable"
        :aria-label="`Edit ${definition.label} props`"
      >
        <Icon name="i-lucide-settings-2" class="size-3" aria-hidden="true" />
      </button>
      <template #content>
        <ConsoleComarkProps :entries="entries" :label="definition.label" :picker="Boolean(picker)" @choose="choose" @update="update" />
      </template>
    </ConsolePopover>
  </NodeViewWrapper>
  <NodeViewWrapper v-else class="vitehub-comark-block" :data-component="definition.name">
    <div contenteditable="false" class="vitehub-comark-block__head">
      <span class="vitehub-comark-block__label" :title="definition.description">{{ definition.label }}</span>
      <Button
        v-if="reveal"
        :aria-label="`Show ${definition.label} in Live`"
        title="Show in Live"
        data-variant="ghost"
        data-size="xs"
        data-square
        @click="showInPreview"
      >
        <Icon name="i-lucide-scan-eye" data-slot="leadingIcon" />
      </Button>
      <ConsolePopover v-if="entries.length" align="start">
        <Button
          title="Settings"
          data-square
          :aria-label="`Edit ${definition.label} props`"
          data-variant="ghost"
          data-size="xs"
          :disabled="!editable"
        >
          <Icon name="i-lucide-settings-2" data-slot="leadingIcon" />
        </Button>
        <template #content>
          <ConsoleComarkProps :entries="entries" :label="definition.label" :picker="Boolean(picker)" @choose="choose" @update="update" />
        </template>
      </ConsolePopover>
      <ConsoleMenu v-if="editable" :items="actions" :modal="false" :content="{ align: 'end' }" @update:open="toggleActions">
        <Button class="vitehub-comark-block__menu max-sm:size-11" :aria-label="`${definition.label} actions`" data-variant="ghost" data-size="xs" data-square>
          <Icon name="i-lucide-ellipsis" data-slot="leadingIcon" />
        </Button>
      </ConsoleMenu>
    </div>
    <NodeViewContent class="vitehub-comark-block__body" />
  </NodeViewWrapper>
</template>

<style>
.vitehub-comark-block {
  display: flow-root;
  margin-block: 0.375rem;
  position: relative;
}

.ProseMirror > .vitehub-comark-block:not(:first-child) {
  margin-block-start: 1.25rem;
}

.vitehub-comark-block:has(> .vitehub-comark-block__head:hover)::before {
  background: var(--ui-border-accented);
  content: "";
  inset-block: 0.375rem 0;
  inset-inline-start: -0.75rem;
  position: absolute;
  width: 2px;
}

.vitehub-comark-block__head {
  align-items: center;
  color: var(--ui-text-muted);
  display: flex;
  float: inline-end;
  font-size: 0.75rem;
  gap: 0.125rem;
  margin-inline-start: 0.5rem;
  max-width: 55%;
  min-height: 1.75rem;
  user-select: none;
}

.vitehub-comark-block__label {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vitehub-comark-block__body > :first-child { margin-block-start: 0; }
.vitehub-comark-block__body > :last-child { margin-block-end: 0; }

@media (max-width: 40rem) {
  .vitehub-comark-block__head {
    float: none;
    margin-inline-start: 0;
    max-width: none;
  }

  .vitehub-comark-block__label { margin-inline-end: auto; }
}

@media (hover: hover) and (width > 40rem) {
  .vitehub-comark-block__label { display: none; }

  .vitehub-comark-block__head {
    opacity: 0;
    transition: opacity 120ms ease-out;
  }

  .vitehub-comark-block:is(:hover, :focus-within):not(:has(.vitehub-comark-block:is(:hover, :focus-within))) > .vitehub-comark-block__head,
  .vitehub-comark-block__head:has([aria-expanded="true"]) {
    opacity: 1;
  }
}
</style>

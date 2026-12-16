<script setup lang="ts">
import { NodeViewContent, NodeViewWrapper, nodeViewProps } from "@tiptap/vue-3";
import { Button } from "@ui-sdk/vue/button";
import { computed, shallowRef } from "vue";
import { componentPropName, readComponentProp, writeComponentProp } from "../client/editor";
import { useConsoleMediaPicker } from "../client/media";

import type { PropType } from "vue";
import type { ConsoleDocumentComponent } from "../definitions";
import Icon from "./console-icon.vue";
import ConsoleMenu from "./console-menu.vue";
import type { ConsoleMenuItem } from "./console-overlay";
import ConsoleInput from "./console-input.vue";
import ConsolePopover from "./console-popover.vue";
import ConsoleSwitch from "./console-switch.vue";

const props = defineProps({
  ...nodeViewProps,
  actions: { type: Function as PropType<(getPos: () => number | undefined) => ConsoleMenuItem[][]>, required: true },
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
  return { name, store: prop.store, type: prop.type, value: value === undefined ? prop.default : value };
}));
const picker = useConsoleMediaPicker();

async function choose(name: string, kind: "file" | "image", store: string | undefined): Promise<void> {
  if (!picker) return;
  const [item] = await picker.pick({ accept: kind === "image" ? ["image/*"] : undefined, files: [], kind, multiple: false, store });
  if (item) update(name, kind, picker.resolveSrc?.(item.src) ?? item.src);
}

function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  return String(value) === value ? value : JSON.stringify(value);
}

function update(name: string, type: string, raw: unknown): void {
  if (!props.editable || !props.editor.isEditable) return;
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
        <div class="grid w-64 gap-3 p-3">
          <p class="text-xs font-medium text-highlighted">{{ definition.label }}</p>
          <label v-for="entry in entries" :key="entry.name" class="grid gap-1 text-xs text-muted">
            <span class="font-mono">{{ entry.name }}</span>
            <ConsoleSwitch v-if="entry.type === 'boolean'" :model-value="entry.value === true" @update:model-value="update(entry.name, entry.type, $event)" />
            <span v-else-if="entry.type === 'image' || entry.type === 'file'" class="flex gap-1">
              <ConsoleInput class="min-w-0 flex-1" :model-value="String(entry.value ?? '')" @update:model-value="update(entry.name, entry.type, $event)" />
              <Button
                v-if="picker"
                :aria-label="entry.type === 'image' ? `Choose an image for ${entry.name}` : `Choose a file for ${entry.name}`"
                data-variant="ghost"
                data-size="sm"
                data-square
                @click="choose(entry.name, entry.type, entry.store)"
              >
                <Icon :name="entry.type === 'image' ? 'i-lucide-image-plus' : 'i-lucide-paperclip'" data-slot="leadingIcon" />
              </Button>
            </span>
            <ConsoleInput
              v-else
              :model-value="entry.type === 'json' ? (entry.value === null || entry.value === undefined ? '' : JSON.stringify(entry.value)) : String(entry.value ?? '')"
              :type="entry.type === 'number' ? 'number' : 'text'"
              :class="entry.type === 'json' ? 'font-mono' : undefined"
              @update:model-value="update(entry.name, entry.type, $event)"
            />
          </label>
        </div>
      </template>
    </ConsolePopover>
  </NodeViewWrapper>
  <NodeViewWrapper v-else class="vitehub-comark-block my-3 rounded-lg ring-1 ring-default" :data-component="definition.name">
    <div contenteditable="false" class="flex min-h-8 select-none items-center gap-2 border-b border-default px-3 text-xs text-muted">
      <Icon name="i-lucide-component" class="size-3.5 shrink-0" aria-hidden="true" />
      <span class="font-mono text-highlighted">::{{ definition.name }}</span>
      <ConsolePopover v-if="entries.length" align="start">
        <Button
          class="min-w-0 font-mono"
          :aria-label="`Edit ${definition.label} props`"
          data-variant="ghost"
          data-size="xs"
          :disabled="!editable"
        >
          <span v-for="entry in entries" :key="entry.name" class="truncate">{{ entry.name }}=<span class="text-highlighted">{{ display(entry.value) }}</span></span>
        </Button>
        <template #content>
          <div class="grid w-64 gap-3 p-3">
            <p class="text-xs font-medium text-highlighted">{{ definition.label }}</p>
            <label v-for="entry in entries" :key="entry.name" class="grid gap-1 text-xs text-muted">
              <span class="font-mono">{{ entry.name }}</span>
              <ConsoleSwitch v-if="entry.type === 'boolean'" :model-value="entry.value === true" @update:model-value="update(entry.name, entry.type, $event)" />
              <span v-else-if="entry.type === 'image' || entry.type === 'file'" class="flex gap-1">
                <ConsoleInput class="min-w-0 flex-1" :model-value="String(entry.value ?? '')" @update:model-value="update(entry.name, entry.type, $event)" />
                <Button
                  v-if="picker"
                  :aria-label="entry.type === 'image' ? `Choose an image for ${entry.name}` : `Choose a file for ${entry.name}`"
                  data-variant="ghost"
                  data-size="sm"
                  data-square
                  @click="choose(entry.name, entry.type, entry.store)"
                >
                  <Icon :name="entry.type === 'image' ? 'i-lucide-image-plus' : 'i-lucide-paperclip'" data-slot="leadingIcon" />
                </Button>
              </span>
              <ConsoleInput
                v-else
                :model-value="entry.type === 'json' ? (entry.value === null || entry.value === undefined ? '' : JSON.stringify(entry.value)) : String(entry.value ?? '')"
                :type="entry.type === 'number' ? 'number' : 'text'"
                :class="entry.type === 'json' ? 'font-mono' : undefined"
                @update:model-value="update(entry.name, entry.type, $event)"
              />
            </label>
          </div>
        </template>
      </ConsolePopover>
      <span v-if="definition.description" class="ms-auto hidden truncate sm:inline">{{ definition.description }}</span>
      <ConsoleMenu v-if="editable" :items="actions" :modal="false" :content="{ align: 'end' }" @update:open="toggleActions">
        <Button class="ms-auto shrink-0 max-sm:size-11" :aria-label="`${definition.label} actions`" data-variant="ghost" data-size="xs" data-square>
          <Icon name="i-lucide-ellipsis" data-slot="leadingIcon" />
        </Button>
      </ConsoleMenu>
    </div>
    <NodeViewContent class="px-4 py-1" />
  </NodeViewWrapper>
</template>

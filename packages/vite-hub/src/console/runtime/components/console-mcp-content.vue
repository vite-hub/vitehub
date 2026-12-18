<script setup lang="ts">
import { consoleBytes } from "../client/format";
import { computed, type Component } from "vue";

import type { ConsoleMcpOutcome } from "../mcp-client";
import Icon from "./console-icon.vue";

const props = defineProps<{ code: Component; outcome: ConsoleMcpOutcome }>();

type Block = Record<string, unknown>;

const result = computed(() => props.outcome.result ?? {});

function record(value: unknown): Block | undefined {
  return value instanceof Object && !Array.isArray(value) ? value as Block : undefined;
}

function blocks(value: unknown): Block[] {
  return Array.isArray(value) ? value.flatMap(entry => record(entry) ?? []) : [];
}

function pretty(text: string): string {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return text;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  }
  catch {
    return text;
  }
}

function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const content = computed(() => blocks(result.value.content));
const contents = computed(() => blocks(result.value.contents));
const messages = computed(() => blocks(result.value.messages));
const structured = computed(() => result.value.structuredContent === undefined ? undefined : JSON.stringify(result.value.structuredContent, null, 2));
const empty = computed(() => !props.outcome.error && !content.value.length && !contents.value.length && !messages.value.length && structured.value === undefined);

function mediaSource(block: Block): string | undefined {
  const data = string(block.data);
  const type = string(block.mimeType);
  return data && /^(?:image|audio)\/[\w.+-]+$/.test(type) ? `data:${type};base64,${data}` : undefined;
}

function bytes(base64: string): string {
  return consoleBytes(Math.floor(base64.length * 3 / 4));
}
</script>

<template>
  <div class="grid min-w-0 gap-3 text-[13px]">
    <div v-if="outcome.error" role="alert" class="grid gap-1 rounded-md bg-error/8 px-3 py-2.5">
      <p class="font-medium text-highlighted">{{ outcome.error.message }}</p>
      <p class="font-mono text-xs text-muted">JSON-RPC {{ outcome.error.code }}</p>
      <component :is="code" v-if="outcome.error.data !== undefined" :wrap="true"><code>{{ JSON.stringify(outcome.error.data, null, 2) }}</code></component>
    </div>

    <p v-if="typeof result.description === 'string' && result.description" class="text-pretty text-muted">{{ result.description }}</p>

    <template v-for="(block, index) in content" :key="`content-${index}`">
      <template v-if="block.type === 'text'">
        <component :is="code" :wrap="true"><code>{{ pretty(string(block.text)) }}</code></component>
      </template>
      <img v-else-if="block.type === 'image' && mediaSource(block)" :src="mediaSource(block)" alt="Image from the tool result" class="max-h-80 w-fit max-w-full rounded-md outline outline-1 -outline-offset-1 outline-(--border)">
      <audio v-else-if="block.type === 'audio' && mediaSource(block)" :src="mediaSource(block)" controls class="w-full" />
      <div v-else-if="block.type === 'resource_link'" class="flex min-w-0 items-center gap-2">
        <Icon name="i-lucide-link" class="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span class="min-w-0">
          <span class="block truncate font-medium text-highlighted">{{ string(block.title) || string(block.name) }}</span>
          <span class="block truncate font-mono text-xs text-dimmed">{{ string(block.uri) }}</span>
        </span>
      </div>
      <div v-else-if="block.type === 'resource' && record(block.resource)" class="grid gap-1.5">
        <p class="truncate font-mono text-xs text-dimmed">{{ string(record(block.resource)!.uri) }}</p>
        <component :is="code" :wrap="true"><code>{{ string(record(block.resource)!.text) || `Binary, ${bytes(string(record(block.resource)!.blob))}` }}</code></component>
      </div>
      <component :is="code" v-else :wrap="true"><code>{{ JSON.stringify(block, null, 2) }}</code></component>
    </template>

    <section v-if="structured !== undefined" class="grid gap-1.5" aria-label="Structured content">
      <h4 class="text-xs font-medium text-muted">Structured content</h4>
      <component :is="code" :wrap="true"><code>{{ structured }}</code></component>
    </section>

    <div v-for="(entry, index) in contents" :key="`resource-${index}`" class="grid gap-1.5">
      <p class="flex min-w-0 items-center gap-2 text-xs">
        <span class="truncate font-mono text-dimmed">{{ string(entry.uri) }}</span>
        <span v-if="string(entry.mimeType)" class="shrink-0 text-dimmed">{{ string(entry.mimeType) }}</span>
      </p>
      <img v-if="string(entry.blob) && string(entry.mimeType).startsWith('image/')" :src="`data:${string(entry.mimeType)};base64,${string(entry.blob)}`" :alt="string(entry.uri)" class="max-h-80 w-fit max-w-full rounded-md">
      <p v-else-if="string(entry.blob)" class="text-muted">Binary content, {{ bytes(string(entry.blob)) }}.</p>
      <component :is="code" v-else :wrap="true"><code>{{ pretty(string(entry.text)) }}</code></component>
    </div>

    <ol v-if="messages.length" class="grid gap-2">
      <li v-for="(message, index) in messages" :key="`message-${index}`" class="grid gap-1">
        <span class="text-xs font-medium capitalize text-muted">{{ string(message.role) }}</span>
        <component :is="code" :wrap="true"><code>{{ record(message.content)?.type === "text" ? string(record(message.content)!.text) : JSON.stringify(message.content, null, 2) }}</code></component>
      </li>
    </ol>

    <p v-if="empty" class="text-muted">The server returned no content.</p>
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { DocumentEditor } from "../../../registry/document-editor/index.ts";
import { DocumentHeaderRow } from "../../../registry/document-header/index.ts";

const markdown = ref("# Hello\n");
const mode = ref<"rich" | "source">("rich");
const expandedLog = ref<string[]>([]);
const localLog = ref<string[]>([]);
const refused = ref<string[]>([]);
</script>

<template>
  <div data-slot="example-document-editor" style="max-width: 36rem">
    <div data-slot="example-bare">
      <DocumentEditor><div data-slot="example-own-editor">Own editor</div></DocumentEditor>
    </div>
    <div data-slot="example-full">
      <DocumentEditor
        v-model="markdown"
        v-model:mode="mode"
        title="Release notes"
        source-toggle
        @update:expanded="expandedLog.push(String($event))"
      >
        <template #eyebrow><span data-slot="example-eyebrow">Blog / Drafts</span></template>
        <template #actions><button type="button">Publish</button></template>
        <template #properties><DocumentHeaderRow label="Author">Ada Lovelace</DocumentHeaderRow></template>
        <template #more><DocumentHeaderRow label="Slug">release-notes</DocumentHeaderRow></template>
        <div data-slot="example-own-editor">{{ markdown }}</div>
      </DocumentEditor>
      <output data-slot="example-value">{{ `Markdown: ${markdown.trim()}, mode: ${mode}` }}</output>
      <output data-slot="example-expanded">{{ `Expanded: ${expandedLog.join(", ")}` }}</output>
    </div>
    <div data-slot="example-local">
      <DocumentEditor
        default-value="Draft"
        default-mode="source"
        source-toggle
        mode-label="View"
        rich-label="Page"
        source-label="Text"
        @update:model-value="localLog.push(`value ${$event}`)"
        @update:mode="localLog.push(`mode ${$event}`)"
      >
        <div data-slot="example-own-editor">Page view</div>
      </DocumentEditor>
      <output data-slot="example-local-log">{{ `Local: ${localLog.join(", ")}` }}</output>
    </div>
    <div data-slot="example-refused">
      <DocumentEditor
        model-value="Fixed"
        mode="source"
        source-toggle
        title="Refused"
        :expanded="false"
        @update:model-value="refused.push(`value ${$event}`)"
        @update:mode="refused.push(`mode ${$event}`)"
        @update:expanded="refused.push(`expanded ${$event}`)"
      >
        <template #more><DocumentHeaderRow label="Id">7</DocumentHeaderRow></template>
        <div data-slot="example-own-editor">Fixed page</div>
      </DocumentEditor>
      <output data-slot="example-refused-log">{{ `Asked: ${refused.join(", ")}` }}</output>
    </div>
    <div data-slot="example-slots">
      <DocumentEditor default-value="Source text" default-mode="source" source-toggle>
        <template #toolbar="{ mode: current }"><span data-slot="example-toolbar">{{ `Toolbar in ${current}` }}</span></template>
        <template #source><pre data-slot="example-source">Whole file</pre></template>
        <div data-slot="example-own-editor">Page view</div>
      </DocumentEditor>
    </div>
    <div data-slot="example-body">
      <DocumentEditor default-mode="source">
        <template #body="{ mode: current }"><p data-slot="example-own-body">{{ `Own ${current} body` }}</p></template>
      </DocumentEditor>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Editor } from "@tiptap/vue-3";
import { computed, defineComponent, ref, useTemplateRef, watchEffect, type PropType } from "vue";
import type { BrowserFrameViewport } from "../../../registry/browser-frame/index.ts";
import { EditorPreview } from "../../../registry/editor-preview/index.ts";
import { MarkdownEditor } from "../../../registry/markdown-editor/index.ts";

const markdown = ref("# Title\n\nFirst.\n\n## Part\n\nSecond.\n\nThird.\n");
const hovered = ref<string>();
const active = ref<string>();
const viewport = ref<BrowserFrameViewport>("desktop");
const rulers = ref(false);
const frameLast = ref("1");
const custom = ref("Alpha\n\nBeta\n");
const windowed = ref(false);
const switched = ref<string>();
const bound = useTemplateRef<{ revealInPreview: (path: string) => void; focusInEditor: (path: string) => void }>("bound");
const blocks = (value: string) => value.split(/\n{2,}/).map(block => block.trim()).filter(Boolean).map((block) => {
  const level = block.match(/^#+/)?.[0].length ?? 0;
  return { tag: level ? `h${level}` : "p", text: block.replace(/^#+\s*/, "") };
});
const shown = computed(() => blocks(markdown.value));
const page = (value: string) => `<body>${blocks(value).map((block, index) => `<p data-source-path="${index}" tabindex="0">${block.text}</p>`).join("")}</body>`;
const Link = defineComponent({
  props: { editor: { required: true, type: Object as PropType<Editor> }, connect: { required: true, type: Function as PropType<(editor: Editor) => void> } },
  setup(props) {
    watchEffect(() => props.connect(props.editor));
    return () => null;
  },
});
</script>

<template>
  <div data-slot="example-editor-preview-states" style="max-width: 64rem">
    <div data-slot="example-bound">
      <div style="display: grid; height: 24rem">
        <EditorPreview ref="bound" v-model="markdown" v-model:active-path="active" v-model:hovered-path="hovered" v-model:rulers="rulers" v-model:viewport="viewport" url="example.com/bound" window-url="notes.example.com/bound">
          <article><component :is="block.tag" v-for="(block, index) in shown" :key="index" :data-source-path="index" tabindex="0">{{ block.text }}</component></article>
          <template #status>{{ shown.length }} blocks</template>
        </EditorPreview>
      </div>
      <output data-slot="example-bound-state">{{ JSON.stringify({ markdown, hovered: hovered ?? null, active: active ?? null, viewport, rulers }) }}</output>
      <button data-slot="example-reveal" type="button" @click="bound?.revealInPreview('1')">Reveal 1</button>
      <button data-slot="example-focus" type="button" @click="bound?.focusInEditor('3')">Focus 3</button>
    </div>
    <div data-slot="example-frame">
      <div style="display: grid; height: 24rem">
        <EditorPreview :default-value="'One\n\nTwo\n\nThree\n'" default-hovered-path="1" default-active-path="2" default-viewport="mobile" :default-rulers="true" @update:hovered-path="frameLast = String($event)">
          <template #default="{ value }"><iframe :srcdoc="page(value)" title="Page" style="border: 0; height: 12rem; width: 100%" /></template>
        </EditorPreview>
      </div>
      <output data-slot="example-frame-last">{{ frameLast }}</output>
    </div>
    <div data-slot="example-custom">
      <div style="display: grid; height: 24rem">
        <EditorPreview v-model="custom">
          <template #editor="{ value, update, connect }">
            <MarkdownEditor v-slot="{ editor }" :model-value="value" @update:model-value="update"><Link :connect="connect" :editor="editor" /></MarkdownEditor>
          </template>
          <template #preview="{ value }"><div><p v-for="(block, index) in blocks(value)" :key="index" :data-source-path="index">{{ block.text }}</p></div></template>
        </EditorPreview>
      </div>
      <output data-slot="example-custom-value">{{ JSON.stringify(custom) }}</output>
    </div>
    <div data-slot="example-switch">
      <div style="display: grid; height: 24rem">
        <EditorPreview :default-value="'Left\n\nRight\n'" :window-url="windowed ? 'notes.example.com/switch' : undefined" @update:active-path="switched = $event">
          <template #default="{ value }"><div><p v-for="(block, index) in blocks(value)" :key="index" :data-source-path="index">{{ block.text }}</p></div></template>
        </EditorPreview>
      </div>
      <output data-slot="example-switch-active">{{ switched ?? "" }}</output>
      <button data-slot="example-switch-window" type="button" @click="windowed = !windowed">Window</button>
    </div>
  </div>
</template>

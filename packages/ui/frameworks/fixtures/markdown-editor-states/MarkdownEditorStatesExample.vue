<script setup lang="ts">
import StarterKit from "@tiptap/starter-kit";
import { Editor } from "@tiptap/vue-3";
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { MarkdownEditor } from "../../../registry/markdown-editor/index.ts";

const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const own = ref("# Hello\n\nWorld\n");
const moved = ref("First\n\nSecond\n");
const refused = ref<string[]>([]);
const local = ref<string[]>([]);
const given = shallowRef<Editor>();
const givenShown = ref(true);
const givenLog = ref<string[]>([]);
const uploaded = ref("");
const uploadLog = ref<string[]>([]);
const working = ref(false);
const failing = async () => {
  throw new Error("Upload refused");
};
const succeeding = async () => pixel;

onMounted(() => {
  given.value = new Editor({ extensions: [StarterKit], content: "<p>Given</p>" });
  (window as unknown as { givenEditor?: Editor }).givenEditor = given.value;
});
onBeforeUnmount(() => given.value?.destroy());
</script>

<template>
  <div data-slot="example-markdown-editor-states" style="max-width: 36rem">
    <div data-slot="example-own">
      <MarkdownEditor v-model="own" />
      <button type="button" data-slot="example-set" @click="own = '# From parent\n'">Set from parent</button>
      <output data-slot="example-own-value">{{ JSON.stringify(own) }}</output>
    </div>
    <div data-slot="example-refused">
      <MarkdownEditor :model-value="'Fixed\n'" @update:model-value="refused.push($event)" />
      <output data-slot="example-refused-log">{{ JSON.stringify(refused) }}</output>
    </div>
    <div data-slot="example-defaults">
      <MarkdownEditor default-value="Draft" @update:model-value="local.push($event)" />
      <output data-slot="example-defaults-log">{{ JSON.stringify(local) }}</output>
    </div>
    <div data-slot="example-drag">
      <MarkdownEditor v-model="moved" />
      <output data-slot="example-drag-value">{{ JSON.stringify(moved) }}</output>
    </div>
    <div data-slot="example-given">
      <MarkdownEditor v-if="given && givenShown" :editor="given" @update:model-value="givenLog.push($event)" />
      <button type="button" data-slot="example-hide" @click="givenShown = false">Hide</button>
      <output data-slot="example-given-log">{{ JSON.stringify(givenLog) }}</output>
    </div>
    <div data-slot="example-upload">
      <MarkdownEditor v-model="uploaded" :upload="working ? succeeding : failing" @error="uploadLog.push(($event.error as Error).message)" />
      <button type="button" data-slot="example-working" @click="working = true">Use a working upload</button>
      <output data-slot="example-upload-value">{{ JSON.stringify(uploaded) }}</output>
      <output data-slot="example-upload-log">{{ JSON.stringify(uploadLog) }}</output>
    </div>
  </div>
</template>

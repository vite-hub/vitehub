<script setup lang="ts">
import { computed, ref } from "vue";
import { EditorPreview } from "../editor-preview/index.ts";

const markdown = ref(`# A walk to the lake

The trail starts behind the old mill and follows the river.

## What to bring

Water, a map, and a jacket for the ridge.

## Getting there

Take the morning bus and get off at the last stop.
`);

const blocks = computed(() =>
  markdown.value.split(/\n{2,}/).map(block => block.trim()).filter(Boolean).map((block) => {
    const level = block.match(/^#+/)?.[0].length ?? 0;
    return { tag: level ? `h${level}` : "p", text: block.replace(/^#+\s*/, "") };
  }));
</script>

<template>
  <div data-slot="example-editor-preview" style="display: flex; flex-direction: column; height: 32rem">
    <EditorPreview v-model="markdown" style="flex: 1 1 0" url="example.com/blog/a-walk-to-the-lake" window-url="notes.example.com/a-walk-to-the-lake">
      <article style="display: flex; flex-direction: column; gap: 0.75rem; padding: 1.5rem; font-size: 0.875rem">
        <component :is="block.tag" v-for="(block, index) in blocks" :key="index" :data-source-path="index" style="margin: 0" tabindex="0">
          {{ block.text }}
        </component>
      </article>
      <template #status>
        {{ blocks.length }} blocks
      </template>
    </EditorPreview>
  </div>
</template>

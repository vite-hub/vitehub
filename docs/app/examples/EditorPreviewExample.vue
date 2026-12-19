<script setup lang="ts">
import { EditorPreview } from "@vite-hub/ui/editor-preview";
import { computed, ref } from "vue";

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
  <ClientOnly>
    <div class="flex h-[32rem] flex-col">
      <EditorPreview v-model="markdown" class="flex-1" url="example.com/blog/a-walk-to-the-lake" window-url="notes.example.com/a-walk-to-the-lake">
        <article class="flex flex-col gap-3 p-6 text-sm">
          <component :is="block.tag" v-for="(block, index) in blocks" :key="index" :data-source-path="index" class="m-0" tabindex="0">
            {{ block.text }}
          </component>
        </article>
        <template #status>
          {{ blocks.length }} blocks
        </template>
      </EditorPreview>
    </div>
  </ClientOnly>
</template>

<script setup lang="ts">
import { reactive, ref } from "vue"

import NoteEditor from "./NoteEditor.vue"

const pages = [
  { path: "welcome.md", name: "Welcome" },
  { path: "ideas.md", name: "Ideas" },
  { path: "todo.md", name: "To do" },
]
const current = ref(pages[0]!.path)
const titles = reactive<Record<string, string>>({})
</script>

<template>
  <div class="layout">
    <nav class="sidebar" aria-label="Pages">
      <h2>Pages</h2>
      <button
        v-for="page in pages"
        :key="page.path"
        type="button"
        :aria-current="current === page.path ? 'page' : undefined"
        @click="current = page.path"
      >
        {{ titles[page.path] || page.name }}
      </button>
      <p class="demo">Public demo. Everyone sees and edits the same pages.</p>
    </nav>
    <NoteEditor
      :key="current"
      :path="current"
      :fallback-title="pages.find(page => page.path === current)!.name"
      @title="title => (titles[current] = title)"
    />
  </div>
</template>

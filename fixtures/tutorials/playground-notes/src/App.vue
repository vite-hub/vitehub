<script setup lang="ts">
import NoteEditor from "./NoteEditor.vue"

defineProps<{ local?: boolean }>()
const emit = defineEmits<{ state: [value: string] }>()
const people = ["Maya", "Leo"]
</script>

<template>
  <main class="notes">
    <header>
      <span>Edit either view. Type <kbd>/</kbd> to add a block.</span>
      <span v-if="local">Syncing in this tab</span>
    </header>
    <NoteEditor
      v-for="(person, index) in people"
      :key="person"
      :name="person"
      :seed="index === 0"
      :local="local"
      @state="emit('state', $event)"
    />
  </main>
</template>

<style scoped>
.notes {
  height: 100%;
  overflow: auto;
  color: var(--foreground);
  background: var(--background);
  font: 15px/1.5 var(--font-sans, system-ui);
}

header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 1rem 1.5rem;
  color: var(--muted-foreground);
  font-size: 0.8125rem;
}

kbd {
  border: 1px solid var(--border);
  border-radius: 0.25rem;
  padding: 0 0.25rem;
}
</style>

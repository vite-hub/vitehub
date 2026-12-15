<script setup lang="ts">
import { useEditor } from "@tiptap/vue-3"
import { useRealtimeTiptap } from "vite-hub/realtime/vue"
import { ConnectionStatus, InlineEdit } from "vite-hub/ui"
import { MarkdownEditor } from "vite-hub/ui/markdown-editor"
import { computed, onMounted, onScopeDispose, ref, watch } from "vue"

const props = defineProps<{ name: string, seed: boolean, local?: boolean }>()
const emit = defineEmits<{ state: [value: string] }>()
const { extensions, fields, people, status, synced } = useRealtimeTiptap("docs", "plan.md", {
  identity: { id: props.name, name: props.name },
  local: props.local,
})
const color = computed(() => people.value.find(person => person.id === props.name)?.color)
const editor = useEditor({
  extensions: extensions.value,
  editorProps: { attributes: { "aria-label": props.name + " note" } },
})
const title = ref("")
const data = fields.value!

function save(value: string) {
  data.set("title", value)
}

function read() {
  title.value = String(data.get("title") ?? "")
}

function snapshot() {
  if (props.local && props.seed) emit("state", JSON.stringify({ title: title.value, body: editor.value?.getJSON() }))
}

data.observe(read)
onScopeDispose(() => data.unobserve(read))
onMounted(() => {
  read()
  if (!props.seed) return
  watch(synced, async (ready) => {
    if (!ready || data.has("title")) return
    const initial = "vitehubPreviewState" in window ? await window.vitehubPreviewState : undefined
    const note = typeof initial === "string" ? JSON.parse(initial) : undefined
    save(note?.title ?? "Team retreat")
    editor.value?.commands.setContent(note?.body ?? "<p>Friday in Lisbon</p><ul><li>Lunch at the market</li></ul>")
  }, { immediate: true })
  editor.value?.on("update", snapshot)
  watch(title, snapshot)
})
</script>

<template>
  <section :data-editor="name" :aria-label="name + ' editor'">
    <div class="author">
      <strong :style="{ color }">{{ name }}</strong>
      <ConnectionStatus v-if="!local" :status="status" />
    </div>
    <h1>
      <InlineEdit :label="name + ' page title'" :model-value="title" :save="save" required />
    </h1>
    <MarkdownEditor v-if="editor" :editor="editor" />
  </section>
</template>

<style scoped>
section {
  min-height: 15rem;
  padding: 1.25rem clamp(1.5rem, 6%, 3rem);
  border-top: 1px solid var(--border);
}

.author {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-size: 0.875rem;
}

h1 {
  margin: 0.5rem 0;
  font-size: 1.5rem;
  font-weight: 600;
  line-height: 1.3;
}
</style>

<script setup lang="ts">
import { EditorContent, useEditor } from "@tiptap/vue-3"
import { useRealtimeTiptap } from "@vite-hub/realtime/vue"
import { AvatarStack, ConnectionStatus, InlineEdit } from "@vite-hub/ui"
import { onScopeDispose, ref, watch } from "vue"

const props = defineProps<{ path: string, fallbackTitle: string }>()
const emit = defineEmits<{ title: [title: string] }>()

const realtime = useRealtimeTiptap("docs", props.path)
const { people, status } = realtime
const editor = useEditor({ extensions: realtime.extensions.value })

const title = ref(props.fallbackTitle)
watch(realtime.fields, (fields, _old, onCleanup) => {
  if (!fields) return
  const read = () => {
    const value = fields.get("title")
    title.value = typeof value === "string" && value ? value : props.fallbackTitle
    emit("title", title.value)
  }
  read()
  fields.observe(read)
  onCleanup(() => fields.unobserve(read))
}, { immediate: true })

function saveTitle(value: string) {
  realtime.fields.value?.set("title", value)
}

onScopeDispose(() => realtime.destroy())
</script>

<template>
  <main class="page">
    <div class="bar">
      <AvatarStack :people="people" size="sm" variant="outline" />
      <ConnectionStatus :status="status" />
    </div>
    <h1><InlineEdit :model-value="title" :save="saveTitle" label="Page title" required /></h1>
    <EditorContent class="editor" :editor="editor" />
  </main>
</template>

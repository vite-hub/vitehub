<script setup lang="ts">
import { TabList } from "@vite-hub/ui"
import { useLocalStorage } from "@vueuse/core"
import registry from "#vitehub-ui-registry"

const props = defineProps<{ name?: string }>()
const route = useRoute()
const router = useRouter()
const tabs = [
  { label: "Vue", value: "vue" },
  { label: "React", value: "react" },
  { label: "Svelte", value: "svelte" },
]
const saved = useLocalStorage("vitehub-ui-framework", "vue", { initOnMounted: true })
const framework = computed(() => {
  const value = route.query.framework ?? saved.value
  return value === "react" || value === "svelte" ? value : "vue"
})
provide("ui-framework", framework)
function select(value: string | number) {
  router.replace({ query: { ...route.query, framework: String(value) }, hash: route.hash })
}
onMounted(() => watch(framework, value => { saved.value = value }, { immediate: true }))

const selected = ref("button")
const item = computed(() => props.name ?? selected.value)
const entry = computed(() => registry[framework.value][item.value])
const example = computed(() => `example-${item.value}`)
const path = computed(() => `/r/${framework.value === "vue" ? "" : framework.value + "/"}${example.value}.json`)
const command = computed(() => {
  if (framework.value === "svelte") return `pnpm dlx shadcn-svelte@1.8.2 add https://vitehub.dev${path.value}`
  const cli = framework.value === "vue" ? "shadcn-vue@2.9.0" : "shadcn@4.24.1"
  return `pnpm dlx ${cli} add @vitehub/${example.value}`
})
interface ExampleFile { path?: string, target?: string, content: string }
const { data, error, refresh } = useAsyncData(() => path.value, async () => {
  if (!entry.value) return []
  const { files } = await $fetch<{ files: ExampleFile[] }>(path.value)
  return files
}, { server: false })

const api = computed(() => registry.api.filter(part => part.item === item.value))
function model(name: string) {
  return name === "modelValue" ? "value" : name
}
function callback(event: string) {
  const name = event.startsWith("update:") ? model(event.slice(7)) + "Change" : event
  return "on" + name.charAt(0).toUpperCase() + name.slice(1)
}
</script>

<template>
  <section aria-label="Registry example" class="my-5 min-w-0">
    <TabList :items="tabs" :model-value="framework" aria-label="UI framework" @update:model-value="select" />
    <slot />
    <select v-if="!name" v-model="selected" aria-label="Component" class="rounded-md border border-default bg-default px-2 py-1 text-sm">
      <option v-for="key in Object.keys(registry.vue).sort()" :key="key">{{ key }}</option>
    </select>
    <p v-if="!entry">Vue only. Select Vue to see this example.</p>
    <template v-else>
      <details v-if="entry.uiRange" :key="path">
        <summary>Show install command for <code>@vite-hub/ui {{ entry.uiRange }}</code></summary>
        <p>Run this command only when a release in this range is available.</p>
        <pre class="overflow-x-auto"><code>{{ command }}</code></pre>
      </details>
      <pre v-else class="overflow-x-auto"><code>{{ command }}</code></pre>
      <p v-if="error">Could not load the example. <button type="button" @click="refresh()">Retry</button></p>
      <details v-for="file in data" :key="file.path ?? file.target" :data-file="file.path ?? file.target">
        <summary class="break-all">{{ file.path ?? file.target }}</summary>
        <pre class="max-h-96 overflow-auto"><code>{{ file.content }}</code></pre>
      </details>
      <details v-if="api.length" class="overflow-x-auto">
        <summary>API names</summary>
        <table>
          <thead><tr><th>Part</th><th>Props</th><th>Events</th><th>Slots</th></tr></thead>
          <tbody>
            <tr v-for="part in api" :key="part.name">
              <th>{{ part.name }}</th>
              <td>{{ (framework === "vue" ? part.props : part.props.map(model)).join(", ") }}</td>
              <td>{{ (framework === "vue" ? part.events : part.events.map(callback)).join(", ") }}</td>
              <td>{{ (framework === "vue" ? part.slots : part.portSlots).join(", ") }}</td>
            </tr>
          </tbody>
        </table>
      </details>
    </template>
  </section>
</template>

<script setup lang="ts">
import { defineAsyncComponent } from "vue"
import { render, webContainer, Workspace, type WorkspaceExample, type WorkspaceRunner, type WorkspaceSnapshot } from "@vite-hub/ui/workspace"
import { fetchSnapshot } from "@vite-hub/web-container"
import { defineConnect, type ConnectConfig } from "@vite-hub/web-container/connect"
import { useMounted } from "@vueuse/core"
import { docsAppPath } from "#docs/navigation"
import { docsFilesFooterKey } from "../composables/headerActions"
import { docsPlaygroundExampleQuery } from "../utils/docs-playground"

import type { DocsWorkspaceData } from "#docs/runnable"
import type { DocsPageResponse } from "@vite-hub/docs"

const props = defineProps<{ response: DocsPageResponse, data: Exclude<DocsWorkspaceData, { layout: "learn" }> }>()
const route = useRoute()
const router = useRouter()
const { page } = props.response
const { appBase, site } = useDocsConfig()
useDocsKitCss()

const initialPreviews = new Map(Object.entries(props.data.initialPreviews ?? {}).map(([id, component]) => [id, defineAsyncComponent(component)]))
const snapshots = new Map<string, WorkspaceSnapshot>()
const snapshotOf = new Map<string, string>()
const examples: WorkspaceExample[] = props.data.examples.map(({ snapshot: prebuilt, snapshotOf: key, ...example }) => {
  if (key && prebuilt && !snapshots.has(key)) {
    snapshots.set(key, () => fetchSnapshot(prebuilt.parts, { cache: `vitehub-tutorial-${key}`, sha256: prebuilt.sha256 }))
  }
  if (key) snapshotOf.set(example.id, key)
  return example
})
const connectConfig: ConnectConfig = {}
for (const name of props.data.connect ?? []) connectConfig[name] = true
const connect = props.data.connect?.length ? defineConnect(connectConfig) : undefined
const load = props.data.render
const runner: WorkspaceRunner = load
  ? render(async (files, context) => (await load()).default(files, context))
  : webContainer({
      connect,
      env: props.data.env,
      port: props.data.port,
      initialPreview: example => initialPreviews.get(example.id),
      snapshot: example => snapshots.get(snapshotOf.get(example.id) ?? ""),
    })
const zipPrefix = site.name.toLowerCase().replace(/[^a-z\d]+/g, "-").replace(/^-|-$/g, "")
const tabs = (props.data.tabs ?? []).map(tab => ({ value: tab.value, label: tab.label, component: defineAsyncComponent(async () => (await tab.component()).default) }))
const tabItems = tabs.map(({ value, label }) => ({ value, label }))

const mounted = useMounted()
const example = computed(() => [route.query.example, route.query.template].find((value): value is string => typeof value === "string" && examples.some(example => example.id === value)))
const open = ref(false)
const filesFooter = inject(docsFilesFooterKey, shallowRef(null))

function keep(id: string) {
  void router.replace({ query: { ...route.query, example: docsPlaygroundExampleQuery(examples, id), template: undefined }, hash: "" })
}
function exampleHref(id: string) {
  const query = docsPlaygroundExampleQuery(examples, id)
  return docsAppPath(query ? `${page.path}?example=${encodeURIComponent(query)}` : page.path, appBase)
}
</script>

<template>
  <div class="vh-docs-workspace ui-sdk" :data-path="page.path">
    <!-- An app playground shows the title over its examples until it opens. The open workspace has no place for a title. -->
    <h1 v-if="load || open" class="sr-only">{{ page.sourceTitle }}</h1>
    <Workspace
      v-model:open="open"
      :examples="examples"
      :example="mounted ? example : undefined"
      :runner="runner"
      :tabs="tabItems"
      :start="(props.data.start ?? examples.length > 1) && !example"
      label="playground"
      local
      :name="zipPrefix"
      @update:example="keep"
    >
      <template v-for="tab in tabs" :key="tab.value" #[tab.value]>
        <component :is="tab.component" />
      </template>

      <template #files-footer>
        <div ref="filesFooter" class="hidden shrink-0 lg:block" />
      </template>

      <template #intro="{ example: current }">
        <h1 class="text-balance text-3xl font-semibold text-highlighted">{{ page.sourceTitle }}</h1>
        <p v-if="page.tagline" class="mt-3 text-muted">{{ page.tagline }}</p>
        <p v-if="examples.length > 1" class="mt-3 font-medium text-highlighted">{{ current.label }} example</p>
        <p v-else-if="current.description" class="mt-3 text-muted">{{ current.description }}</p>
      </template>

      <template #fallback="{ example: current }">
        <template v-if="examples.length > 1">
          <h2 class="mt-8 text-lg font-semibold text-highlighted">Examples</h2>
          <ul class="vh-docs-playground-list">
            <li v-for="item in examples" :key="item.id">
              <!-- A new document boots the example, as a link from another page does. -->
              <a :href="exampleHref(item.id)" :aria-current="item.id === current.id ? 'true' : undefined" class="font-medium text-highlighted underline underline-offset-4 aria-current:font-bold">{{ item.label }}</a>
              <span v-if="item.description" class="text-muted">: {{ item.description }}</span>
            </li>
          </ul>
        </template>
        <div class="docs-content mt-8">
          <DocsMarkdown :document="response.document" />
        </div>
      </template>
    </Workspace>
  </div>
</template>

<style scoped>
.vh-docs-workspace {
  --vh-ws-frame-radius: 0px;
  --vh-ws-frame-width: 0px;
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
}

.vh-docs-workspace :deep(.vh-workspace) {
  flex: 1 1 0;
  min-height: 0;
}

.vh-docs-workspace :deep(.vh-workspace-gate-content) {
  width: 100%;
  max-width: calc(65ch + 2rem);
  margin-inline: auto;
  padding: 1.5rem 1rem 4rem;
}

.vh-docs-playground-list {
  margin-top: 0.75rem;
  display: grid;
  gap: 0.5rem;
  padding-inline-start: 1.25rem;
  list-style: disc;
}
</style>

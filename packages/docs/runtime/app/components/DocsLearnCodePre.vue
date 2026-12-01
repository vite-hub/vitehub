<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button"
import { parseCurl } from "#docs/runnable"
import { docsLearnActionsKey } from "../utils/docs-learn"

const props = defineProps<{
  code?: string
  language?: string | null
  filename?: string | null
  highlights?: number[]
  meta?: string | null
  class?: string | null
}>()

const actions = inject(docsLearnActionsKey, undefined)
const root = useTemplateRef<HTMLElement>("root")
const command = ref(props.code)
onMounted(() => { command.value ??= root.value?.querySelector("pre")?.textContent ?? undefined })
const isFile = computed(() => !!props.filename && !!actions?.available && actions.paths.includes(props.filename))
const isRequest = computed(() => !!actions?.available && !!command.value && parseCurl(command.value) !== undefined)
const output = ref<string>()
const pending = ref(false)

async function run() {
  if (!actions || !command.value) return
  pending.value = true
  try {
    output.value = await actions.run(command.value)
  }
  catch (error) {
    output.value = `The request did not run: ${error instanceof Error ? error.message : String(error)}`
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <div ref="root" class="vh-docs-learn-code">
    <DocsCodePre v-bind="props"><slot /></DocsCodePre>
    <Button v-if="isFile" class="vh-docs-learn-code-action" data-variant="ghost" data-size="xs" @click="actions?.show(filename!)">
      <Icon name="i-lucide-file-code" data-slot="leadingIcon" />
      <span data-slot="label">Show in editor</span>
    </Button>
    <div v-if="isRequest" class="vh-docs-learn-run">
      <Button data-variant="outline" data-size="xs" :disabled="!actions?.running || pending" :aria-busy="pending || undefined" @click="run">
        <Icon :name="pending ? 'i-lucide-loader-circle' : 'i-lucide-play'" :data-slot="pending ? 'spinner' : 'leadingIcon'" />
        <span data-slot="label">{{ pending ? "Running" : "Run in workspace" }}</span>
      </Button>
      <span v-if="!actions?.running" class="text-xs text-muted">Available when the dev server runs.</span>
    </div>
    <pre v-if="output !== undefined" class="vh-docs-learn-output" aria-live="polite"><code>{{ output }}</code></pre>
  </div>
</template>

<style scoped>
.vh-docs-learn-code {
  position: relative;
}

/* Inside the file name bar, before the copy button. */
.vh-docs-learn-code-action {
  position: absolute;
  top: 0.4375rem;
  right: 2.5rem;
}

.vh-docs-learn-run {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-top: -0.5rem;
  margin-bottom: 1rem;
}

.vh-docs-learn-output {
  margin-block: 0 1rem;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-muted);
  padding: 0.75rem;
  font-size: 0.8125rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>

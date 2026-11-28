<script setup lang="ts">
import { Markdown } from "@comark/vue"
import { ArrowLeftIcon } from "@lucide/vue"
import { connectRealtimeRoom } from "vite-hub/realtime/client"
import type { RunNotice } from "#shared/jobs"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

const route = useRoute()
const id = String(route.params.id)
const { data: run, refresh } = await useFetch(`/api/runs/${id}`)
useSeoMeta({ title: () => run.value ? `${run.value.source} run` : "Run" })

const logBox = useTemplateRef("logBox")

function isRunNotice(body: unknown): body is RunNotice {
  return typeof body === "object" && body !== null && "runId" in body && "type" in body
}

onMounted(() => {
  if (!run.value) return
  const room = connectRealtimeRoom("repositories", run.value.repositoryId)
  const stop = room.onNotice((notice) => {
    if (!run.value || !isRunNotice(notice) || notice.runId !== id) return
    if (notice.type === "log") {
      run.value.log.push(notice.line)
      nextTick(() => logBox.value?.scrollTo({ top: logBox.value.scrollHeight }))
      return
    }
    run.value.status = notice.status
    const index = run.value.steps.findIndex(step => step.name === notice.step.name)
    run.value.steps[index] = notice.step
    if (notice.step.status !== "running") refresh()
  })
  onBeforeUnmount(() => {
    stop()
    room.destroy()
  })
})
</script>

<template>
  <div v-if="run" class="flex flex-col gap-6">
    <NuxtLink to="/" class="flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeftIcon aria-hidden="true" class="size-4" />
      Repositories
    </NuxtLink>

    <header class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h1 class="min-w-0 truncate font-mono text-xl font-semibold">
        {{ run.source }}
      </h1>
      <StatusBadge :status="run.status" />
      <p class="m-0 w-full text-sm text-muted-foreground">
        {{ run.trigger === "schedule" ? "Nightly run" : "Manual run" }} started <NuxtTime :datetime="run.createdAt" relative />
        <template v-if="run.commit">
          on <code class="font-mono text-xs">{{ run.commit.slice(0, 7) }}</code>
        </template>
      </p>
    </header>

    <ol class="divide-y rounded-lg border" aria-label="Steps">
      <li v-for="step in run.steps" :key="step.name" class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
        <span class="w-20 font-medium capitalize">{{ step.name }}</span>
        <span class="min-w-0 flex-1 text-sm text-muted-foreground text-pretty">{{ step.detail }}</span>
        <StatusBadge :status="step.status" />
      </li>
    </ol>

    <section class="flex flex-col gap-3" aria-labelledby="log">
      <h2 id="log" class="text-sm font-medium">
        Log
      </h2>
      <div ref="logBox" tabindex="0" class="max-h-80 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-5 focus-visible:outline-2" aria-live="polite">
        <p v-if="!run.log.length" class="m-0 text-muted-foreground">
          Waiting for the first step.
        </p>
        <div v-for="(line, index) in run.log" :key="index" class="flex gap-3 whitespace-pre-wrap break-all">
          <span class="w-16 shrink-0 text-muted-foreground">{{ line.step }}</span>
          <span>{{ line.text }}</span>
        </div>
      </div>
    </section>

    <Card v-if="run.report">
      <CardHeader>
        <CardTitle>Report</CardTitle>
      </CardHeader>
      <CardContent>
        <Markdown :value="run.report" class="report text-sm" />
      </CardContent>
    </Card>
  </div>
</template>

<style scoped>
.report :deep(h1) { display: none; }
.report :deep(p) { margin: 0 0 0.75rem; }
.report :deep(table) { width: 100%; border-collapse: collapse; margin-bottom: 0.75rem; }
.report :deep(th), .report :deep(td) { border-bottom: 1px solid var(--color-border); padding: 0.375rem 0.5rem; text-align: start; }
.report :deep(code) { font-family: var(--font-mono); font-size: 0.75rem; }
.report :deep(a) { text-decoration: underline; text-underline-offset: 2px; }
.report { overflow-x: auto; }
</style>

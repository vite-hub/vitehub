<script setup lang="ts">
import { InboxIcon, SparklesIcon, XIcon } from "@lucide/vue"
import { useChoices } from "vite-hub/choices/vue"
import { t } from "vite-hub/i18n"
import type { inboxFilters } from "~~/server/utils/inbox-filters"
import type { Preferences } from "~~/shared/preferences"
import { statuses, topics } from "~~/shared/feedback"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { NativeSelect } from "@/components/ui/native-select"
import { Skeleton } from "@/components/ui/skeleton"

definePageMeta({ layout: "dashboard" })
useSeoMeta({ title: "Inbox" })

const inbox = useSync("feedback", {
  actions: { setStatus: (local, { id, status }) => local.update(id, { status }) },
})
const { data: stats } = await useFetch("/api/dashboard/stats")
const { data: preferences } = await useFetch<Preferences>("/api/dashboard/preferences")

const manualStatus = ref(preferences.value?.inboxStatus ?? "open")
const manualTopics = ref<string[]>([])
type Constraint = { include: readonly string[], exclude: readonly string[] }
const statusFilter = ref<Constraint>()
const topicFilter = ref<Constraint>()
const customerFilter = ref<Constraint>()

function matches(value: string, filter: Constraint) {
  return (!filter.include.length || filter.include.includes(value)) && !filter.exclude.includes(value)
}

const visibleStatuses = computed(() => statuses.filter(status => statusFilter.value
  ? matches(status, statusFilter.value)
  : manualStatus.value === "all" || status === manualStatus.value))
const statusControl = computed({
  get: () => visibleStatuses.value.length === statuses.length ? "all" : visibleStatuses.value.length === 1 ? visibleStatuses.value[0]! : "custom",
  set: (value) => {
    if (value === "custom") return
    statusFilter.value = undefined
    manualStatus.value = value
  },
})
const topicsSelected = computed(() => topicFilter.value
  ? topics.filter(topic => matches(topic, topicFilter.value!))
  : manualTopics.value)

function toggleTopic(topic: string) {
  const selected = topicsSelected.value
  manualTopics.value = selected.includes(topic) ? selected.filter(item => item !== topic) : [...selected, topic]
  topicFilter.value = undefined
}

watch(manualStatus, async (inboxStatus) => {
  if (!preferences.value || preferences.value.inboxStatus === inboxStatus) return
  preferences.value = await $fetch<Preferences>("/api/dashboard/preferences", { method: "PUT", body: { ...preferences.value, inboxStatus } })
})

const ask = useChoices<typeof inboxFilters>({
  resolve: (text, { signal }) => $fetch("/api/dashboard/filters", { method: "POST", body: { text }, signal }),
  onSelect: (selection) => {
    statusFilter.value = selection.status
    topicFilter.value = selection.topic.include.length || selection.topic.exclude.length ? selection.topic : undefined
    customerFilter.value = selection.customer.include.length || selection.customer.exclude.length ? selection.customer : undefined
  },
  onClear: () => {
    statusFilter.value = undefined
    topicFilter.value = undefined
    customerFilter.value = undefined
    manualTopics.value = []
  },
})

const rows = computed(() => inbox.rows
  .filter(row => visibleStatuses.value.includes(row.status))
  .filter(row => topicFilter.value ? matches(row.topic, topicFilter.value) : !manualTopics.value.length || manualTopics.value.includes(row.topic))
  .filter(row => !customerFilter.value || matches(row.customerId, customerFilter.value))
  .toSorted((a, b) => b.createdAt - a.createdAt))

const statusLabels = computed<Record<string, string>>(() => ({ all: t`All`, open: t`Open`, planned: t`Planned`, done: t`Done` }))
const topicLabels = computed<Record<string, string>>(() => ({ bug: t`Bug`, idea: t`Idea`, question: t`Question`, praise: t`Praise` }))
const topicVariant = { bug: "error", idea: "info", question: "default", praise: "success" } as const
const { locale } = useLocale()

async function setStatus(id: string, status: string) {
  const next = statuses.find(value => value === status)
  if (next) await inbox.actions.setStatus({ id, status: next })
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-5xl flex-col gap-6">
    <dl class="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-4">
      <div v-for="status in statuses" :key="status" class="bg-background p-4">
        <dt class="text-xs text-muted-foreground">{{ statusLabels[status] }}</dt>
        <dd class="mt-1 text-2xl font-semibold tabular-nums">{{ stats?.status[status] ?? 0 }}</dd>
      </div>
      <div class="bg-background p-4">
        <dt class="text-xs text-muted-foreground">{{ t`Customers` }}</dt>
        <dd class="mt-1 text-2xl font-semibold tabular-nums">{{ stats?.customers ?? 0 }}</dd>
      </div>
    </dl>

    <div class="flex flex-col gap-3">
      <form class="relative" @submit.prevent="ask.submit()">
        <SparklesIcon class="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          v-model="ask.text.value"
          name="ask"
          class="ps-8 pe-9"
          :placeholder="t`Filter in words, like open bugs from Acme`"
          :aria-label="t`Filter in words`"
          :aria-busy="ask.status.value === 'thinking' || undefined"
        />
        <button v-if="ask.text.value" type="button" class="absolute end-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground" :aria-label="t`Clear filters`" @click="ask.clear()">
          <XIcon class="size-4" aria-hidden="true" />
        </button>
      </form>
      <p v-if="ask.error.value" role="alert" class="text-sm text-vh-text-error">{{ ask.error.value.message }}</p>
      <div class="flex flex-wrap items-center gap-2">
        <NativeSelect v-model="statusControl" class="w-36" :aria-label="t`Status`">
          <option v-if="statusControl === 'custom'" value="custom" disabled>{{ visibleStatuses.join(", ") || t`No statuses` }}</option>
          <option v-for="(label, value) in statusLabels" :key="value" :value="value">{{ label }}</option>
        </NativeSelect>
        <Button v-for="topic in topics" :key="topic" size="sm" :variant="topicsSelected.includes(topic) ? 'secondary' : 'ghost'" :aria-pressed="topicsSelected.includes(topic)" @click="toggleTopic(topic)">
          {{ topicLabels[topic] }}
        </Button>
        <Badge v-if="customerFilter" variant="outline">
          {{ t`Customer filter` }}
          <button type="button" class="cursor-pointer" :aria-label="t`Clear customers`" @click="customerFilter = undefined"><XIcon aria-hidden="true" /></button>
        </Badge>
        <span class="ms-auto flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="sync-status">
          <span class="size-1.5 rounded-full" :class="inbox.live ? 'bg-ui-success' : 'bg-ui-border-accented'" aria-hidden="true" />
          {{ inbox.live ? t`Live` : inbox.status }}
        </span>
      </div>
    </div>

    <div v-if="inbox.status === 'idle' || (inbox.status === 'loading' && !inbox.rows.length)" class="flex flex-col gap-2">
      <Skeleton v-for="index in 4" :key="index" class="h-20" />
    </div>
    <p v-else-if="inbox.status === 'error' && !inbox.rows.length" role="alert" class="rounded-lg border border-dashed p-4 text-sm text-vh-text-error" data-testid="inbox-error">
      {{ t`The inbox could not load: ${inbox.error?.message ?? inbox.status}` }}
    </p>
    <Empty v-else-if="!rows.length" class="border">
      <EmptyHeader>
        <EmptyMedia><InboxIcon aria-hidden="true" /></EmptyMedia>
        <EmptyTitle>{{ t`No feedback here` }}</EmptyTitle>
        <EmptyDescription>{{ t`Change the filters, or share the form on the landing page.` }}</EmptyDescription>
      </EmptyHeader>
    </Empty>
    <ul v-else class="flex flex-col divide-y rounded-lg border" data-testid="inbox">
      <li v-for="row in rows" :key="row.id" class="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-4" :class="[preferences?.density === 'compact' ? 'px-4 py-2.5' : 'p-4', { 'opacity-60': inbox.pending(row.id) }]">
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span class="font-medium">{{ row.name }}</span>
            <span class="truncate text-muted-foreground">{{ row.email }}</span>
            <Badge :variant="topicVariant[row.topic]">{{ topicLabels[row.topic] }}</Badge>
          </div>
          <p class="text-sm text-pretty">{{ row.message }}</p>
          <NuxtTime :datetime="row.createdAt" :locale="locale" date-style="medium" time-style="short" class="text-xs text-muted-foreground tabular-nums" />
        </div>
        <NativeSelect :model-value="row.status" class="sm:w-32" :aria-label="t`Status of the message from ${row.name}`" @update:model-value="setStatus(row.id, $event ?? '')">
          <option v-for="status in statuses" :key="status" :value="status">{{ statusLabels[status] }}</option>
        </NativeSelect>
      </li>
    </ul>
  </div>
</template>

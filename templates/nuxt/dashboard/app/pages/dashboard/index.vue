<script setup lang="ts">
import { InboxIcon, SparklesIcon, XIcon } from "@lucide/vue"
import { useChoices } from "vite-hub/choices/vue"
import { t } from "vite-hub/i18n"
import type { inboxFilters } from "~~/server/utils/inbox-filters"
import type { Preferences } from "~~/server/api/dashboard/preferences"
import { statuses, topics } from "~~/shared/feedback"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { NativeSelect } from "@/components/ui/native-select"
import { Skeleton } from "@/components/ui/skeleton"

definePageMeta({ layout: "dashboard" })
useSeoMeta({ title: "Inbox" })

const inbox = useSync("feedback")
const { data: stats } = await useFetch("/api/dashboard/stats")
const { data: preferences } = await useFetch<Preferences>("/api/dashboard/preferences")

const filters = reactive({
  status: preferences.value?.inboxStatus ?? "open",
  topics: [] as string[],
  customers: [] as string[],
})

watch(() => filters.status, async (inboxStatus) => {
  if (!preferences.value || preferences.value.inboxStatus === inboxStatus) return
  preferences.value = await $fetch<Preferences>("/api/dashboard/preferences", { method: "PUT", body: { ...preferences.value, inboxStatus } })
})

const ask = useChoices<typeof inboxFilters>({
  resolve: (text, { signal }) => $fetch("/api/dashboard/filters", { method: "POST", body: { text }, signal }),
  onSelect: (selection) => {
    filters.status = selection.status.include.length === 1 ? selection.status.include[0]! : "all"
    filters.topics = selection.topic.include
    filters.customers = selection.customer.include
  },
  onClear: () => {
    filters.topics = []
    filters.customers = []
  },
})

const rows = computed(() => inbox.rows
  .filter(row => filters.status === "all" || row.status === filters.status)
  .filter(row => !filters.topics.length || filters.topics.includes(row.topic))
  .filter(row => !filters.customers.length || filters.customers.includes(row.customerId))
  .toSorted((a, b) => b.createdAt - a.createdAt))

const statusLabels = computed<Record<string, string>>(() => ({ all: t`All`, open: t`Open`, planned: t`Planned`, done: t`Done` }))
const topicVariant = { bug: "error", idea: "info", question: "default", praise: "success" } as const
const { locale } = useLocale()

async function setStatus(id: string, status: string) {
  const next = statuses.find(value => value === status)
  if (next) await inbox.update(id, { status: next })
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
        <NativeSelect v-model="filters.status" class="w-36" :aria-label="t`Status`">
          <option v-for="(label, value) in statusLabels" :key="value" :value="value">{{ label }}</option>
        </NativeSelect>
        <Button v-for="topic in topics" :key="topic" size="sm" :variant="filters.topics.includes(topic) ? 'secondary' : 'ghost'" :aria-pressed="filters.topics.includes(topic)" @click="filters.topics = filters.topics.includes(topic) ? filters.topics.filter(item => item !== topic) : [...filters.topics, topic]">
          {{ topic }}
        </Button>
        <Badge v-if="filters.customers.length" variant="outline">
          {{ t`${filters.customers.length} customers` }}
          <button type="button" class="cursor-pointer" :aria-label="t`Clear customers`" @click="filters.customers = []"><XIcon aria-hidden="true" /></button>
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
            <Badge :variant="topicVariant[row.topic]">{{ row.topic }}</Badge>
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

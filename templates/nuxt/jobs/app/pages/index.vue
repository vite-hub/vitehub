<script setup lang="ts">
import { FolderGitIcon, MoonStarIcon, PlayIcon, Trash2Icon } from "@lucide/vue"
import { Button, buttonVariants } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"

useSeoMeta({ title: "Jobs", description: "A nightly repository reviewer that runs on a schedule." })

const { data: repositories, error, refresh } = await useFetch("/api/repositories", { default: () => [] })
const { data: runs, refresh: refreshRuns } = await useFetch("/api/runs", { default: () => [] })
const source = ref("")
const busy = ref(false)

const lastRun = (repositoryId: string) => runs.value.find(run => run.repositoryId === repositoryId)

async function add() {
  busy.value = true
  try {
    await $fetch("/api/repositories", { method: "POST", body: { source: source.value } })
    source.value = ""
    await refresh()
  }
  catch {
    toast.error("Use owner/name for GitHub, or a git URL.")
  }
  finally {
    busy.value = false
  }
}

async function remove(id: string) {
  await $fetch(`/api/repositories/${id}`, { method: "DELETE" })
  await refresh()
}

async function runNow(id: string) {
  const run = await $fetch(`/api/repositories/${id}/run`, { method: "POST" })
  await navigateTo(`/runs/${run.id}`)
}

async function runNightly() {
  await $fetch("/api/nightly", { method: "POST" })
  toast.success("The nightly review started for every repository.")
  setTimeout(refreshRuns, 1500)
}
</script>

<template>
  <div class="flex flex-col gap-8">
    <header class="flex flex-wrap items-end gap-3">
      <div class="flex min-w-0 flex-1 flex-col gap-1.5">
        <h1 class="text-2xl font-semibold">
          Repositories
        </h1>
        <p class="m-0 text-sm text-muted-foreground text-pretty">
          Every night at 03:00 UTC, Jobs clones each repository, runs its test and lint scripts in a Sandbox, and emails a digest.
        </p>
      </div>
      <Button variant="outline" :disabled="!repositories.length" @click="runNightly">
        <MoonStarIcon aria-hidden="true" />
        Run nightly now
      </Button>
    </header>

    <Empty v-if="error?.statusCode === 401" class="border">
      <EmptyHeader>
        <EmptyTitle>Sign in first</EmptyTitle>
        <EmptyDescription>This app has an admin token. Enter it on the Setup page.</EmptyDescription>
      </EmptyHeader>
      <NuxtLink to="/setup" :class="buttonVariants({ variant: 'outline', size: 'sm' })">
        Open Setup
      </NuxtLink>
    </Empty>

    <template v-else>
      <form class="flex gap-2" @submit.prevent="add">
        <label for="source" class="sr-only">Repository</label>
        <Input id="source" v-model="source" placeholder="owner/name or a git URL" autocomplete="off" spellcheck="false" required />
        <Button type="submit" :disabled="busy || !source.trim()">
          Add
        </Button>
      </form>

      <Empty v-if="!repositories.length" class="border">
        <EmptyHeader>
          <EmptyMedia>
            <FolderGitIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>No repositories yet</EmptyTitle>
          <EmptyDescription>Add a public GitHub repository, such as vitejs/vite-plugin-vue, to see a first run.</EmptyDescription>
        </EmptyHeader>
      </Empty>

      <ul v-else class="divide-y rounded-lg border">
        <li v-for="repository in repositories" :key="repository.id" class="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          <div class="flex min-w-0 flex-1 basis-full flex-col gap-0.5 sm:basis-0">
            <span class="truncate font-mono text-[0.8125rem] font-medium">{{ repository.source }}</span>
            <NuxtLink v-if="lastRun(repository.id)" :to="`/runs/${lastRun(repository.id)!.id}`" class="w-fit rounded-sm text-xs text-muted-foreground hover:text-foreground">
              Last run <NuxtTime :datetime="lastRun(repository.id)!.createdAt" relative />
            </NuxtLink>
            <span v-else class="text-xs text-muted-foreground">No runs yet</span>
          </div>
          <div class="ml-auto flex items-center gap-3">
            <StatusBadge v-if="lastRun(repository.id)" :status="lastRun(repository.id)!.status" />
            <Button variant="outline" size="sm" @click="runNow(repository.id)">
              <PlayIcon aria-hidden="true" />
              Run now
            </Button>
            <Button variant="ghost" size="icon-sm" :aria-label="`Remove ${repository.source}`" @click="remove(repository.id)">
              <Trash2Icon aria-hidden="true" />
            </Button>
          </div>
        </li>
      </ul>

      <section v-if="runs.length" class="flex flex-col gap-3" aria-labelledby="runs">
        <h2 id="runs" class="text-sm font-medium">
          Recent runs
        </h2>
        <ul class="divide-y rounded-lg border">
          <li v-for="run in runs.slice(0, 10)" :key="run.id">
            <NuxtLink :to="`/runs/${run.id}`" class="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
              <span class="min-w-0 flex-1 truncate font-mono text-[0.8125rem]">{{ run.source }}</span>
              <span class="hidden text-xs text-muted-foreground sm:inline">{{ run.trigger === "schedule" ? "Nightly" : "Manual" }}</span>
              <NuxtTime :datetime="run.createdAt" relative class="text-xs text-muted-foreground" />
              <StatusBadge :status="run.status" />
            </NuxtLink>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"

useSeoMeta({ title: "Setup" })

const { data: setup, error, refresh, status } = await useFetch("/api/setup")
const missing = computed(() => setup.value?.keys.filter(key => !key.set).length ?? 0)
const errorMessage = computed(() => {
  const data: unknown = error.value?.data
  return typeof data === "object" && data !== null && "message" in data && typeof data.message === "string" ? data.message : error.value?.message
})
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto">
    <div v-if="setup" class="mx-auto flex w-full max-w-2xl flex-col gap-10 px-4 pt-4 pb-16">
      <header class="flex flex-col gap-1.5">
        <h1 class="text-2xl font-semibold">
          Setup
        </h1>
        <p class="m-0 text-sm text-muted-foreground text-pretty">
          The assistant runs without any key. Each key below turns on one more thing. Set it as an environment variable, then restart or redeploy.
        </p>
      </header>

      <section class="flex flex-col gap-3" aria-labelledby="status">
        <h2 id="status" class="text-sm font-medium">
          Status
        </h2>
        <ul class="divide-y rounded-lg border">
          <li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
            <span class="font-medium">Model</span>
            <span class="min-w-0 flex-1 text-sm text-muted-foreground">
              {{ setup.model === "gateway" ? "Answers come from the AI gateway." : "The AI emulator answers with scripted replies." }}
            </span>
            <Badge :variant="setup.model === 'gateway' ? 'success' : 'warning'">
              {{ setup.model === "gateway" ? "Gateway" : "Emulator" }}
            </Badge>
          </li>
          <li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
            <span class="font-medium">Google</span>
            <span class="min-w-0 flex-1 text-sm text-muted-foreground">
              {{ setup.google === "connected" ? "The assistant can search and read Gmail." : setup.connectGoogle ? "Connect an account to let the assistant read Gmail." : "Set the Google keys below, then connect an account." }}
            </span>
            <a v-if="setup.google !== 'connected' && setup.connectGoogle" :href="setup.connectGoogle" :class="buttonVariants({ variant: 'outline', size: 'sm' })">Connect</a>
            <Badge v-else :variant="setup.google === 'connected' ? 'success' : 'default'">
              {{ setup.google === "connected" ? "Connected" : "Not connected" }}
            </Badge>
          </li>
          <li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
            <span class="font-medium">Pages</span>
            <span class="min-w-0 flex-1 text-sm text-muted-foreground">
              {{ setup.pageHosts.length ? `Browser runs on Cloudflare only. There, the assistant can read pages on ${setup.pageHosts.join(", ")}.` : "Browser runs on Cloudflare only. Set READ_PAGE_HOSTS to let the assistant read pages there." }}
            </span>
          </li>
          <li v-for="channel in setup.channels" :key="channel.path" class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
            <span class="font-medium">{{ channel.name }}</span>
            <code class="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{{ channel.path }}</code>
          </li>
        </ul>
      </section>

      <section class="flex flex-col gap-3" aria-labelledby="keys">
        <div class="flex items-center gap-2">
          <h2 id="keys" class="text-sm font-medium">
            Keys
          </h2>
          <Badge v-if="missing > 0">
            {{ missing }} missing
          </Badge>
        </div>
        <ul class="divide-y rounded-lg border">
          <li v-for="key in setup.keys" :key="key.name" class="flex flex-col gap-1 px-4 py-3">
            <div class="flex items-center gap-3">
              <code class="min-w-0 flex-1 truncate font-mono text-[0.8125rem]">{{ key.name }}</code>
              <Badge :variant="key.set ? 'success' : 'default'">
                {{ key.set ? "Set" : "Missing" }}
              </Badge>
            </div>
            <p class="m-0 text-sm text-muted-foreground text-pretty">
              {{ key.unlocks }}
            </p>
          </li>
        </ul>
      </section>
    </div>
    <div v-else-if="error" class="mx-auto flex w-full max-w-2xl flex-col items-start gap-3 px-4 pt-4 pb-16" role="alert">
      <h1 class="text-2xl font-semibold">
        Setup
      </h1>
      <p class="m-0 text-sm text-muted-foreground text-pretty">
        The Setup page did not load: {{ errorMessage }}
      </p>
      <Button variant="outline" size="sm" :disabled="status === 'pending'" @click="refresh()">
        Try again
      </Button>
    </div>
  </div>
</template>

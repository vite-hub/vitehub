<script setup lang="ts">
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"

useSeoMeta({ title: "Setup" })

const { data: setup, refresh } = await useFetch("/api/setup")
const missing = computed(() => setup.value?.keys.filter(key => !key.set).length ?? 0)
const token = ref("")

async function signIn() {
  try {
    await $fetch("/api/session", { method: "POST", body: { token: token.value } })
    token.value = ""
    await refresh()
    toast.success("Signed in.")
  }
  catch {
    toast.error("Wrong token.")
  }
}

const sandbox = computed(() => {
  const last = setup.value?.sandbox
  if (!last) return { badge: "default" as const, label: "Unknown", text: "No run has used the Sandbox yet. Start a run to check it." }
  if (last.status === "ran") return { badge: "success" as const, label: "Ready", text: "The last run cloned and tested its repository in the Sandbox." }
  if (last.status === "not-configured") return { badge: "warning" as const, label: "Not configured", text: `This host has no Sandbox, so runs skip the checks. Use Docker in dev and on Node, or set VERCEL_TOKEN on Vercel. ${last.message}` }
  return { badge: "error" as const, label: "Failed", text: last.message }
})
</script>

<template>
  <div v-if="setup" class="flex flex-col gap-10">
    <header class="flex flex-col gap-1.5">
      <h1 class="text-2xl font-semibold">
        Setup
      </h1>
      <p class="m-0 text-sm text-muted-foreground text-pretty">
        Jobs runs without any key. Each key below turns on one more thing. Set it as an environment variable, then restart or redeploy.
      </p>
    </header>

    <section v-if="!setup.admin" class="flex flex-col gap-3" aria-labelledby="sign-in">
      <h2 id="sign-in" class="text-sm font-medium">
        Sign in
      </h2>
      <form class="flex gap-2" @submit.prevent="signIn">
        <label for="token" class="sr-only">Admin token</label>
        <Input id="token" v-model="token" type="password" placeholder="JOBS_ADMIN_TOKEN" autocomplete="current-password" required />
        <Button type="submit" :disabled="!token">
          Sign in
        </Button>
      </form>
    </section>

    <section class="flex flex-col gap-3" aria-labelledby="status">
      <h2 id="status" class="text-sm font-medium">
        Status
      </h2>
      <ul class="divide-y rounded-lg border">
        <li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
          <span class="font-medium">Sandbox</span>
          <span class="min-w-0 flex-1 text-sm text-muted-foreground text-pretty">{{ sandbox.text }}</span>
          <Badge :variant="sandbox.badge">
            {{ sandbox.label }}
          </Badge>
        </li>
        <li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
          <span class="font-medium">Schedule</span>
          <span class="min-w-0 flex-1 text-sm text-muted-foreground">Every day at 03:00 UTC.</span>
          <code class="font-mono text-xs text-muted-foreground">0 3 * * *</code>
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
</template>

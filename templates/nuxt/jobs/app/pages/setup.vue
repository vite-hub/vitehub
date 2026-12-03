<script setup lang="ts">
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"

useSeoMeta({ title: "Setup" })

const { data: setup, error, refresh } = await useFetch("/api/setup")
const missing = computed(() => setup.value?.keys.filter(key => key.status === "missing").length ?? 0)
const status = computed(() => {
  if (!setup.value) return []
  const { sandbox, forge, email, publicUrl, dev } = setup.value
  return [
    sandbox.ready
      ? { name: "Sandbox", badge: "success" as const, label: "Ready", text: `Runs test and lint scripts with the ${sandbox.provider} provider.` }
      : { name: "Sandbox", badge: "warning" as const, label: "Not configured", text: `Runs skip the checks. Use Docker in dev and on Node. ${sandbox.message}` },
    forge.ready
      ? { name: "GitHub", badge: "success" as const, label: "Ready", text: `Signs in with a ${forge.auth === "app" ? "GitHub App" : "token"}, reads private repositories and posts commit statuses.` }
      : { name: "GitHub", badge: forge.missing ? "default" as const : "error" as const, label: forge.missing ? "Not configured" : "Invalid", text: forge.missing ? "Public repositories clone without credentials. Commit statuses are off." : forge.message },
    !email.to
      ? { name: "Email", badge: "default" as const, label: "Not configured", text: "Set DIGEST_TO to send the digest. Each digest is still saved." }
      : email.canSend
        ? { name: "Email", badge: "success" as const, label: "Ready", text: dev ? "The dev outbox keeps each digest. It sends no email." : "Sends the digest through Resend." }
        : { name: "Email", badge: "warning" as const, label: "Not configured", text: "Set RESEND_API_KEY to send the digest. Each digest is still saved." },
    publicUrl
      ? { name: "Links", badge: "success" as const, label: "Ready", text: `The digest and commit statuses link to ${publicUrl}.` }
      : { name: "Links", badge: "default" as const, label: dev ? "Dev" : "Not configured", text: dev ? "In dev, the digest and commit statuses have no links." : "Set VITEHUB_PUBLIC_URL so the digest and commit statuses link to Jobs." },
  ]
})
</script>

<template>
  <ClaimOwner v-if="error?.statusCode === 403" @claimed="refresh()" />
  <Empty v-else-if="error" class="border">
    <EmptyHeader>
      <EmptyTitle>Jobs could not load Setup</EmptyTitle>
      <EmptyDescription>The server answered {{ error.statusCode ?? "with an error" }}. Check the server log.</EmptyDescription>
    </EmptyHeader>
    <Button variant="outline" @click="refresh()">
      Try again
    </Button>
  </Empty>
  <div v-else-if="setup" class="flex flex-col gap-10">
    <header class="flex flex-col gap-1.5">
      <h1 class="text-2xl font-semibold">
        Setup
      </h1>
      <p class="m-0 text-sm text-muted-foreground text-pretty">
        Jobs runs without any key. Each key below turns on one more thing. Set it as an environment variable, then restart or redeploy.
      </p>
    </header>

    <section class="flex flex-col gap-3" aria-labelledby="status">
      <h2 id="status" class="text-sm font-medium">
        Status
      </h2>
      <ul class="divide-y rounded-lg border">
        <li v-for="row in status" :key="row.name" class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
          <span class="w-20 shrink-0 font-medium">{{ row.name }}</span>
          <span class="min-w-0 flex-1 basis-48 text-sm text-muted-foreground text-pretty">{{ row.text }}</span>
          <Badge :variant="row.badge">
            {{ row.label }}
          </Badge>
        </li>
        <li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
          <span class="w-20 shrink-0 font-medium">Schedule</span>
          <span class="min-w-0 flex-1 basis-48 text-sm text-muted-foreground text-pretty">{{ setup.schedule.cronSecretMissing ? "Set CRON_SECRET in the Vercel project. Until then, Vercel cron gets 401 and the nightly review does not run." : "Every day at 03:00 UTC." }}</span>
          <Badge v-if="setup.schedule.cronSecretMissing" variant="error">
            Not configured
          </Badge>
          <code v-else class="font-mono text-xs text-muted-foreground">0 3 * * *</code>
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
            <Badge :variant="key.status === 'available' ? 'success' : key.status === 'missing' ? 'default' : key.status === 'defaulted' ? 'outline' : 'error'">
              {{ { available: "Set", defaulted: "Default", missing: "Missing", invalid: "Invalid", error: "Error" }[key.status] }}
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

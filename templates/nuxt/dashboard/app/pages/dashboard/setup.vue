<script setup lang="ts">
import { CircleCheckIcon, CircleDashedIcon } from "@lucide/vue"
import { Badge } from "@/components/ui/badge"

definePageMeta({ layout: "dashboard" })
useSeoMeta({ title: "Setup" })

const { data, error } = await useFetch("/api/dashboard/setup")
const keys = computed(() => data.value?.keys ?? [])
const missing = computed(() => keys.value.filter(key => key.status !== "available").length)
const errorMessage = computed(() => {
  const data: unknown = error.value?.data
  return typeof data === "object" && data !== null && "message" in data && typeof data.message === "string" ? data.message : error.value?.message
})
const { locale } = useLocale()
</script>

<template>
  <div class="mx-auto flex w-full max-w-2xl flex-col gap-8">
    <section class="flex flex-col gap-4">
      <p v-if="error" role="alert" class="rounded-lg border border-dashed p-4 text-sm text-vh-text-error" data-testid="setup-error">
        {{ t`Setup could not load: ${errorMessage}` }}
      </p>
      <div v-else class="flex flex-col gap-1">
        <h2 class="text-base font-semibold">{{ missing ? t`${missing} optional keys are not set` : t`Every key is set` }}</h2>
        <p class="text-sm text-pretty text-muted-foreground">
          {{ t`The app works without them. Set a key on your host to turn on its feature. Values never leave the server.` }}
        </p>
      </div>
      <ul v-if="!error" class="flex flex-col divide-y rounded-lg border" data-testid="setup">
        <li v-for="key in keys" :key="key.name" class="flex items-start gap-3 p-3">
          <CircleCheckIcon v-if="key.status === 'available'" class="mt-0.5 size-4 shrink-0 text-vh-text-success" aria-hidden="true" />
          <CircleDashedIcon v-else class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <code class="font-mono text-sm break-all">{{ key.name }}</code>
            <p v-if="key.description" class="text-sm text-pretty text-muted-foreground">{{ key.description }}</p>
          </div>
          <Badge v-if="key.secret" variant="outline">{{ t`secret` }}</Badge>
          <Badge :variant="key.status === 'available' ? 'success' : 'default'">{{ key.status === "available" ? t`set` : t`missing` }}</Badge>
        </li>
      </ul>
    </section>

    <section v-if="!error" class="flex flex-col gap-3">
      <div class="flex flex-col gap-1">
        <h2 class="text-base font-semibold">{{ t`Webhook deliveries` }}</h2>
        <p class="text-sm text-pretty text-muted-foreground">
          {{ t`Each new feedback message posts to FEEDBACK_WEBHOOK_URL, signed with FEEDBACK_WEBHOOK_SECRET.` }}
        </p>
      </div>
      <ul v-if="data?.deliveries.length" class="flex flex-col divide-y rounded-lg border" data-testid="deliveries">
        <li v-for="delivery in data.deliveries" :key="delivery.id" class="flex items-center gap-3 p-3 text-sm">
          <code class="min-w-0 flex-1 truncate font-mono">{{ delivery.event }}</code>
          <NuxtTime :datetime="delivery.createdAt" :locale="locale" date-style="medium" time-style="short" class="text-muted-foreground tabular-nums" />
          <Badge :variant="delivery.state === 'sent' ? 'success' : 'default'">{{ delivery.state }}</Badge>
        </li>
      </ul>
      <p v-else class="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{{ t`No deliveries yet.` }}</p>
    </section>

    <section v-if="!error" class="flex flex-col gap-1">
      <h2 class="text-base font-semibold">{{ t`Product analytics` }}</h2>
      <p class="text-sm text-pretty text-muted-foreground">
        {{ data?.observability.configured
          ? t`PostHog receives the app events. ${data.observability.accepted} sent, ${data.observability.failed} failed.`
          : t`Events go to the server log. Set POSTHOG_API_KEY to send them to PostHog.` }}
      </p>
    </section>
  </div>
</template>

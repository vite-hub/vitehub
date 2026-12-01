<script setup lang="ts">
import { PlugIcon } from "@lucide/vue"
import { t } from "vite-hub/i18n"
import { isTeamMember } from "~~/shared/team"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"

definePageMeta({ layout: false })
useSeoMeta({ title: "Connect an MCP client" })

const route = useRoute()
const { refresh } = useUserSession()
const oauthQuery = route.fullPath.split("#", 1)[0]?.split(/\?(.*)/s)[1] ?? ""
const session = await refresh()
const allowed = isTeamMember(session?.user)
const clientId = new URLSearchParams(oauthQuery).get("client_id")
const client = allowed && clientId ? await useRequestFetch()<{ client_name?: string }>("/api/auth/oauth2/public-client", { query: { client_id: clientId } }).catch(() => undefined) : undefined
const clientName = client?.client_name || "This MCP client"
const pending = ref<"allow" | "deny">()
const failure = ref("")

async function consent(accept: boolean) {
  pending.value = accept ? "allow" : "deny"
  failure.value = ""
  try {
    const { url } = await $fetch<{ url: string }>("/api/auth/oauth2/consent", {
      method: "POST",
      body: { accept, oauth_query: oauthQuery },
    })
    window.location.assign(url)
  }
  catch {
    failure.value = t`Could not finish the authorization. Start again from your MCP client.`
    pending.value = undefined
  }
}
</script>

<template>
  <main class="flex min-h-dvh flex-col items-center justify-center gap-6 bg-ui-bg-muted px-4 py-12">
    <NuxtLink to="/" class="flex items-center gap-2 text-sm font-semibold">
      <AppLogo />
      Feedback
    </NuxtLink>
    <Card class="w-full max-w-sm">
      <CardHeader>
        <div class="mb-2 flex size-9 items-center justify-center rounded-md border bg-background">
          <PlugIcon class="size-4" aria-hidden="true" />
        </div>
        <CardTitle class="text-base">{{ t`Connect an MCP client` }}</CardTitle>
        <CardDescription v-if="!allowed">{{ t`Only team members can share the feedback inbox with an MCP client.` }}</CardDescription>
        <CardDescription v-else-if="client">
          {{ t`${clientName} wants to read the customer feedback and the inbox counts as you.` }}
        </CardDescription>
        <CardDescription v-else>{{ t`The client details are not available. Start again from your MCP client.` }}</CardDescription>
      </CardHeader>
      <CardContent v-if="!allowed">
        <NuxtLink to="/team-access" :class="buttonVariants({ size: 'lg' })" class="w-full">{{ t`Get team access` }}</NuxtLink>
      </CardContent>
      <template v-else-if="client">
        <CardContent v-if="failure">
          <p role="alert" class="text-sm text-vh-text-error">{{ failure }}</p>
        </CardContent>
        <CardFooter class="grid grid-cols-2 gap-2">
          <Button variant="outline" size="lg" :disabled="!!pending" @click="consent(false)">{{ pending === "deny" ? t`Denying` : t`Deny` }}</Button>
          <Button size="lg" :disabled="!!pending" :aria-busy="pending === 'allow' || undefined" @click="consent(true)">{{ pending === "allow" ? t`Allowing` : t`Allow` }}</Button>
        </CardFooter>
      </template>
    </Card>
  </main>
</template>

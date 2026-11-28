<script setup lang="ts">
import { Button } from "@/components/ui/button"
import { isTeamMember } from "~~/shared/team"

definePageMeta({ layout: false })

const route = useRoute()
const { refresh } = useUserSession()
const oauthQuery = route.fullPath.split("#", 1)[0]?.split(/\?(.*)/s)[1] ?? ""
const session = await refresh()
const allowed = isTeamMember(session?.user)
const clientId = new URLSearchParams(oauthQuery).get("client_id")
const client = allowed && clientId ? await useRequestFetch()<{ client_name?: string }>("/api/auth/oauth2/public-client", { query: { client_id: clientId } }).catch(() => undefined) : undefined
const pending = ref(false)
const failure = ref("")

async function consent(accept: boolean) {
  pending.value = true
  failure.value = ""
  try {
    const { url } = await $fetch<{ url: string }>("/api/auth/oauth2/consent", {
      method: "POST",
      body: { accept, oauth_query: oauthQuery },
    })
    window.location.assign(url)
  }
  catch {
    failure.value = "Could not finish authorization. Start again from your MCP client."
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <main class="mx-auto grid max-w-md gap-4 p-8">
    <h1 class="text-xl font-semibold">Connect an MCP client</h1>
    <template v-if="!allowed">
      <p>Only approved team members can share the feedback inbox.</p>
      <NuxtLink to="/team-access" class="underline">Get team access</NuxtLink>
    </template>
    <template v-else-if="client">
      <p>Allow {{ client.client_name || "this MCP client" }} to read customer feedback and inbox statistics?</p>
      <div class="flex gap-2">
        <Button :disabled="pending" @click="consent(true)">Allow</Button>
        <Button :disabled="pending" variant="outline" @click="consent(false)">Deny</Button>
      </div>
      <p v-if="failure" role="alert">{{ failure }}</p>
    </template>
    <p v-else>Client details are unavailable. Start again from your MCP client.</p>
  </main>
</template>

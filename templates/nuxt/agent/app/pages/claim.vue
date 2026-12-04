<script setup lang="ts">
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

definePageMeta({ layout: false })
useSeoMeta({ title: "Claim this assistant" })

const { refresh, signOut } = useUserSession()
const code = ref("")
const pending = ref(false)
const failure = ref("")

async function claim() {
  pending.value = true
  failure.value = ""
  try {
    await $fetch("/api/auth/vitehub/admin-claim", { method: "POST", body: { code: code.value } })
    await refresh()
    await navigateTo("/")
  }
  catch {
    failure.value = "This code does not work. Run vitehub auth claim again and set the new VITEHUB_ADMIN_CLAIM on the host."
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <main class="flex min-h-dvh flex-col items-center justify-center gap-6 bg-muted px-4 py-12">
    <p class="m-0 text-sm font-semibold">
      Agent
    </p>
    <Card class="w-full max-w-sm">
      <CardHeader>
        <CardTitle class="text-base">
          Owner access required
        </CardTitle>
        <CardDescription>
          Only the owner can use this assistant. If you set up this app, enter the code that vitehub auth claim printed.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form class="grid gap-4" @submit.prevent="claim">
          <div class="grid gap-1.5">
            <Label for="claim-code">Setup code</Label>
            <Input id="claim-code" v-model="code" autocomplete="one-time-code" spellcheck="false" required />
          </div>
          <p v-if="failure" role="alert" class="m-0 text-sm text-destructive">
            {{ failure }}
          </p>
          <Button type="submit" size="lg" :disabled="pending" :aria-busy="pending || undefined">
            Claim
          </Button>
        </form>
      </CardContent>
    </Card>
    <Button variant="link" @click="signOut({ redirectTo: '/login' })">
      Sign out
    </Button>
  </main>
</template>

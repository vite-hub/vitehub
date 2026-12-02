<script setup lang="ts">
import { t } from "vite-hub/i18n"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

definePageMeta({ layout: false })
useSeoMeta({ title: "Team access" })

const { user, refresh, signOut } = useUserSession()
const code = ref("")
const pending = ref(false)
const failure = ref("")

async function claim() {
  pending.value = true
  failure.value = ""
  try {
    await $fetch("/api/auth/vitehub/admin-claim", { method: "POST", body: { code: code.value } })
    await refresh()
    await navigateTo("/dashboard")
  }
  catch {
    failure.value = t`The code could not be claimed. Ask your team administrator for access.`
  }
  finally {
    pending.value = false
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
        <CardTitle class="text-base">{{ t`Team access required` }}</CardTitle>
        <CardDescription>
          {{ t`Ask a team administrator to give your account the team role. If you are setting up the team, enter your one-time setup code.` }}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form class="grid gap-4" @submit.prevent="claim">
          <div class="grid gap-1.5">
            <Label for="claim-code">{{ t`Setup code` }}</Label>
            <Input id="claim-code" v-model="code" type="password" autocomplete="one-time-code" required :aria-invalid="failure ? true : undefined" aria-describedby="claim-error" />
          </div>
          <p v-if="failure" id="claim-error" role="alert" class="text-sm text-vh-text-error">{{ failure }}</p>
          <Button type="submit" size="lg" :disabled="pending" :aria-busy="pending || undefined">{{ pending ? t`Claiming` : t`Claim access` }}</Button>
        </form>
      </CardContent>
      <CardFooter class="flex-wrap justify-between gap-2 text-sm text-muted-foreground">
        <span class="min-w-0 truncate">{{ user?.email }}</span>
        <Button variant="ghost" size="sm" @click="signOut({ redirectTo: '/' })">{{ t`Sign out` }}</Button>
      </CardFooter>
    </Card>
  </main>
</template>

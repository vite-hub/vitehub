<script setup lang="ts">
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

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
    await navigateTo("/dashboard")
  }
  catch {
    failure.value = "The code could not be claimed. Ask your team administrator for access."
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <main class="mx-auto grid max-w-md gap-4 p-8">
    <h1 class="text-xl font-semibold">Team access required</h1>
    <p>Ask your administrator to grant access. If you are setting up the team, enter your one-time setup code.</p>
    <form class="grid gap-3" @submit.prevent="claim">
      <label for="claim-code">Setup code</label>
      <Input id="claim-code" v-model="code" type="password" required />
      <p v-if="failure" role="alert">{{ failure }}</p>
      <Button :disabled="pending">Claim access</Button>
    </form>
    <Button variant="ghost" @click="signOut({ redirectTo: '/' })">Sign out</Button>
  </main>
</template>

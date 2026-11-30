<script setup lang="ts">
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

const emit = defineEmits<{ claimed: [] }>()
const { refresh } = useUserSession()
const code = ref("")
const pending = ref(false)
const failure = ref("")

async function claim() {
  pending.value = true
  failure.value = ""
  try {
    await $fetch("/api/auth/vitehub/admin-claim", { method: "POST", body: { code: code.value } })
    await refresh()
    emit("claimed")
  }
  catch (error) {
    failure.value = (error as { data?: { message?: string } }).data?.message ?? "Jobs could not check the code. Try again."
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <section class="flex flex-col gap-4 rounded-lg border p-5" aria-labelledby="claim">
    <div class="flex flex-col gap-1.5">
      <h2 id="claim" class="text-base font-semibold">
        Only the owner can see Jobs
      </h2>
      <p class="m-0 text-sm text-muted-foreground text-pretty">
        To become the owner, run <code class="font-mono text-xs">vitehub auth claim</code>, set <code class="font-mono text-xs">VITEHUB_ADMIN_CLAIM</code> to the hash it prints, restart or redeploy, and enter the code here.
      </p>
    </div>
    <form class="flex gap-2" @submit.prevent="claim">
      <label for="claim-code" class="sr-only">Claim code</label>
      <Input id="claim-code" v-model="code" placeholder="Claim code" autocomplete="off" spellcheck="false" required />
      <Button type="submit" :disabled="pending || !code.trim()" :aria-busy="pending || undefined">
        Claim
      </Button>
    </form>
    <p v-if="failure" role="alert" class="m-0 text-sm text-vh-text-error">
      {{ failure }}
    </p>
  </section>
</template>

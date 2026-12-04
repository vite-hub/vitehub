<script setup lang="ts">
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"

definePageMeta({ layout: false })
useSeoMeta({ title: "Jobs", description: "Sign in to Jobs." })

const route = useRoute()
const { signIn, signUp } = useUserSession()
const mode = ref<"sign-in" | "sign-up">("sign-in")
const form = reactive({ name: "", email: "", password: "" })
const pending = ref(false)
const failure = ref("")

async function submit() {
  pending.value = true
  failure.value = ""
  try {
    const { error } = mode.value === "sign-in"
      ? await signIn.email({ email: form.email, password: form.password })
      : await signUp.email({ name: form.name, email: form.email, password: form.password })
    if (error) failure.value = error.message ?? error.statusText
    else await navigateTo(typeof route.query.redirect === "string" ? route.query.redirect : "/")
  }
  catch {
    failure.value = "Sign-in failed. Check your details and try again."
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <main class="flex min-h-dvh flex-col items-center justify-center gap-6 px-4 py-12">
    <span class="font-semibold">Jobs</span>
    <Card class="w-full max-w-sm">
      <CardHeader>
        <CardTitle class="text-base">
          {{ mode === "sign-in" ? "Sign in" : "Create the owner account" }}
        </CardTitle>
        <CardDescription>Jobs reviews your repositories every night. Only its owner can see them.</CardDescription>
      </CardHeader>
      <CardContent>
        <form class="grid gap-4" @submit.prevent="submit">
          <div v-if="mode === 'sign-up'" class="grid gap-1.5">
            <label for="login-name" class="text-sm font-medium">Name</label>
            <Input id="login-name" v-model="form.name" autocomplete="name" required />
          </div>
          <div class="grid gap-1.5">
            <label for="login-email" class="text-sm font-medium">Email</label>
            <Input id="login-email" v-model="form.email" type="email" autocomplete="email" required />
          </div>
          <div class="grid gap-1.5">
            <label for="login-password" class="text-sm font-medium">Password</label>
            <Input id="login-password" v-model="form.password" type="password" :autocomplete="mode === 'sign-in' ? 'current-password' : 'new-password'" minlength="8" required />
          </div>
          <p v-if="failure" role="alert" class="m-0 text-sm text-vh-text-error">
            {{ failure }}
          </p>
          <Button type="submit" size="lg" :disabled="pending" :aria-busy="pending || undefined">
            {{ mode === "sign-in" ? "Sign in" : "Create account" }}
          </Button>
        </form>
      </CardContent>
    </Card>
    <p class="m-0 text-sm text-muted-foreground">
      {{ mode === "sign-in" ? "First time here?" : "Have an account?" }}
      <button type="button" class="cursor-pointer rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:outline-2" @click="mode = mode === 'sign-in' ? 'sign-up' : 'sign-in'">
        {{ mode === "sign-in" ? "Create an account" : "Sign in" }}
      </button>
    </p>
  </main>
</template>

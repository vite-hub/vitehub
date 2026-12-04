<script setup lang="ts">
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

definePageMeta({ layout: false })

const route = useRoute()
const { signIn, signUp } = useUserSession()
const mode = ref<"sign-in" | "sign-up">("sign-in")
const form = reactive({ name: "", email: "", password: "" })
const pending = ref(false)
const failure = ref("")

async function submit() {
  pending.value = true
  failure.value = ""
  const { error } = mode.value === "sign-in"
    ? await signIn.email({ email: form.email, password: form.password })
    : await signUp.email({ name: form.name, email: form.email, password: form.password })
  pending.value = false
  if (error) failure.value = error.message ?? "Sign-in failed. Check your details and try again."
  else await navigateTo(typeof route.query.redirect === "string" ? route.query.redirect : "/")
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
          {{ mode === "sign-in" ? "Sign in" : "Create the owner account" }}
        </CardTitle>
        <CardDescription>
          {{ mode === "sign-in" ? "Only the owner of this assistant can use it." : "After you sign up, enter the setup code from vitehub auth claim." }}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form class="grid gap-4" @submit.prevent="submit">
          <div v-if="mode === 'sign-up'" class="grid gap-1.5">
            <Label for="login-name">Name</Label>
            <Input id="login-name" v-model="form.name" autocomplete="name" required />
          </div>
          <div class="grid gap-1.5">
            <Label for="login-email">Email</Label>
            <Input id="login-email" v-model="form.email" type="email" autocomplete="email" required />
          </div>
          <div class="grid gap-1.5">
            <Label for="login-password">Password</Label>
            <Input id="login-password" v-model="form.password" type="password" :autocomplete="mode === 'sign-in' ? 'current-password' : 'new-password'" minlength="8" required />
          </div>
          <p v-if="failure" role="alert" class="m-0 text-sm text-destructive">
            {{ failure }}
          </p>
          <Button type="submit" size="lg" :disabled="pending" :aria-busy="pending || undefined">
            {{ mode === "sign-in" ? "Sign in" : "Create account" }}
          </Button>
        </form>
      </CardContent>
    </Card>
    <p class="m-0 text-sm text-muted-foreground">
      {{ mode === "sign-in" ? "Setting up this app?" : "Already have an account?" }}
      <Button variant="link" @click="mode = mode === 'sign-in' ? 'sign-up' : 'sign-in'">
        {{ mode === "sign-in" ? "Create the owner account" : "Sign in" }}
      </Button>
    </p>
  </main>
</template>

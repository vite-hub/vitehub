<script setup lang="ts">
import { t } from "vite-hub/i18n"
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
const oauthQuery = computed(() => {
  const query = route.fullPath.split("#", 1)[0]?.split(/\?(.*)/s)[1]
  return query && new URLSearchParams(query).has("sig") ? query : undefined
})

async function submit() {
  pending.value = true
  failure.value = ""
  try {
    if (oauthQuery.value) {
      const result = await $fetch<{ url: string }>("/api/auth/sign-in/email", {
        method: "POST",
        body: { email: form.email, password: form.password, oauth_query: oauthQuery.value },
      })
      window.location.assign(result.url)
      return
    }
    const { error } = mode.value === "sign-in"
      ? await signIn.email({ email: form.email, password: form.password })
      : await signUp.email({ name: form.name, email: form.email, password: form.password })
    if (error) failure.value = error.message ?? error.statusText
    else await navigateTo(typeof route.query.redirect === "string" ? route.query.redirect : "/dashboard")
  }
  catch {
    failure.value = t`Sign-in failed. Check your details and try again.`
  }
  finally {
    pending.value = false
  }
}

useSeoMeta({ title: "Sign in" })
</script>

<template>
  <main class="flex min-h-dvh flex-col items-center justify-center gap-6 bg-ui-bg-muted px-4 py-12">
    <NuxtLink to="/" class="flex items-center gap-2 text-sm font-semibold">
      <AppLogo />
      Feedback
    </NuxtLink>
    <Card class="w-full max-w-sm">
      <CardHeader>
        <CardTitle class="text-base">{{ mode === "sign-in" ? t`Sign in to the dashboard` : t`Create a team account` }}</CardTitle>
        <CardDescription>{{ t`Team members triage feedback and write posts.` }}</CardDescription>
      </CardHeader>
      <CardContent>
        <form class="grid gap-4" @submit.prevent="submit">
          <div v-if="mode === 'sign-up'" class="grid gap-1.5">
            <Label for="login-name">{{ t`Name` }}</Label>
            <Input id="login-name" v-model="form.name" autocomplete="name" required />
          </div>
          <div class="grid gap-1.5">
            <Label for="login-email">{{ t`Email` }}</Label>
            <Input id="login-email" v-model="form.email" type="email" autocomplete="email" required />
          </div>
          <div class="grid gap-1.5">
            <Label for="login-password">{{ t`Password` }}</Label>
            <Input id="login-password" v-model="form.password" type="password" :autocomplete="mode === 'sign-in' ? 'current-password' : 'new-password'" minlength="8" required />
          </div>
          <p v-if="failure" role="alert" class="text-sm text-vh-text-error">{{ failure }}</p>
          <Button type="submit" size="lg" :disabled="pending" :aria-busy="pending || undefined">
            {{ mode === "sign-in" ? t`Sign in` : t`Create account` }}
          </Button>
        </form>
      </CardContent>
    </Card>
    <p v-if="!oauthQuery" class="text-sm text-muted-foreground">
      <template v-if="mode === 'sign-in'">
        {{ t`New to the team?` }}
        <button type="button" class="cursor-pointer font-medium text-foreground underline underline-offset-4" @click="mode = 'sign-up'">{{ t`Create an account` }}</button>
      </template>
      <template v-else>
        {{ t`Have an account?` }}
        <button type="button" class="cursor-pointer font-medium text-foreground underline underline-offset-4" @click="mode = 'sign-in'">{{ t`Sign in` }}</button>
      </template>
    </p>
  </main>
</template>

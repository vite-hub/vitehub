<script setup lang="ts">
import { t } from "vite-hub/i18n"
import type { Preferences } from "~~/server/api/dashboard/preferences"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { NativeSelect } from "@/components/ui/native-select"
import { toast } from "@/components/ui/toast"

definePageMeta({ layout: "dashboard" })
useSeoMeta({ title: "Settings" })

const { user, refresh } = useUserSession()
const { locale, setLocale } = useLocale()
const theme = useTheme()
const { data: preferences } = await useFetch<Preferences>("/api/dashboard/preferences")
const statusLabels = computed<Record<string, string>>(() => ({ all: t`All`, open: t`Open`, planned: t`Planned`, done: t`Done` }))
const uploading = ref(false)
const file = useTemplateRef<HTMLInputElement>("file")

async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const image = input.files?.[0]
  if (!image) return
  uploading.value = true
  const body = new FormData()
  body.append("avatar", image)
  try {
    await $fetch("/api/dashboard/avatar", { method: "POST", body })
    await refresh()
    toast.success(t`Avatar updated.`)
  }
  catch (error) {
    toast.error(error instanceof Error ? error.message : String(error))
  }
  finally {
    uploading.value = false
    input.value = ""
  }
}

async function savePreferences() {
  preferences.value = await $fetch<Preferences>("/api/dashboard/preferences", { method: "PUT", body: preferences.value })
  toast.success(t`Preferences saved.`)
}

function changeTheme(value: string | undefined) {
  theme.value = value === "light" || value === "dark" ? value : "system"
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-2xl flex-col gap-6">
    <Card>
      <CardHeader>
        <CardTitle>{{ t`Profile` }}</CardTitle>
        <CardDescription>{{ t`Your avatar shows in the sidebar and on your comments.` }}</CardDescription>
      </CardHeader>
      <CardContent class="flex items-center gap-4">
        <Avatar class="size-14">
          <AvatarImage v-if="user?.image" :src="user.image" alt="" />
          <AvatarFallback class="text-lg">{{ user?.name?.slice(0, 1).toUpperCase() }}</AvatarFallback>
        </Avatar>
        <div class="flex min-w-0 flex-col gap-1">
          <p class="truncate text-sm font-medium">{{ user?.name }}</p>
          <p class="truncate text-sm text-muted-foreground">{{ user?.email }}</p>
        </div>
        <input ref="file" type="file" accept="image/png,image/jpeg,image/webp" class="sr-only" :aria-label="t`Avatar image`" @change="upload">
        <Button variant="outline" size="sm" class="ms-auto" :disabled="uploading" :aria-busy="uploading || undefined" @click="file?.click()">
          {{ uploading ? t`Uploading` : t`Change avatar` }}
        </Button>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>{{ t`Appearance` }}</CardTitle>
        <CardDescription>{{ t`The language and theme of this browser.` }}</CardDescription>
      </CardHeader>
      <CardContent class="grid gap-4 sm:grid-cols-2">
        <div class="grid gap-1.5">
          <Label for="settings-locale">{{ t`Language` }}</Label>
          <NativeSelect id="settings-locale" :model-value="locale" @update:model-value="setLocale($event === 'es' ? 'es' : 'en')">
            <option value="en">English</option>
            <option value="es">Español</option>
          </NativeSelect>
        </div>
        <div class="grid gap-1.5">
          <Label for="settings-theme">{{ t`Theme` }}</Label>
          <NativeSelect id="settings-theme" :model-value="theme" @update:model-value="changeTheme">
            <option value="system">{{ t`System` }}</option>
            <option value="light">{{ t`Light` }}</option>
            <option value="dark">{{ t`Dark` }}</option>
          </NativeSelect>
        </div>
      </CardContent>
    </Card>

    <Card v-if="preferences">
      <CardHeader>
        <CardTitle>{{ t`Inbox` }}</CardTitle>
        <CardDescription>{{ t`Saved to your account, so they follow you to every device.` }}</CardDescription>
      </CardHeader>
      <CardContent>
        <form class="grid gap-4 sm:grid-cols-2" @submit.prevent="savePreferences">
          <div class="grid gap-1.5">
            <Label for="settings-status">{{ t`Open the inbox on` }}</Label>
            <NativeSelect id="settings-status" v-model="preferences.inboxStatus">
              <option v-for="(label, value) in statusLabels" :key="value" :value="value">{{ label }}</option>
            </NativeSelect>
          </div>
          <div class="grid gap-1.5">
            <Label for="settings-density">{{ t`Density` }}</Label>
            <NativeSelect id="settings-density" v-model="preferences.density">
              <option value="comfortable">{{ t`Comfortable` }}</option>
              <option value="compact">{{ t`Compact` }}</option>
            </NativeSelect>
          </div>
          <Button type="submit" size="sm" class="justify-self-start">{{ t`Save preferences` }}</Button>
        </form>
      </CardContent>
    </Card>
  </div>
</template>

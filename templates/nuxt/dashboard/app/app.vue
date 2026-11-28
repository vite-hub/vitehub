<script setup lang="ts">
import { Toaster } from "@/components/ui/toast"
import { useTheme } from "@/composables/theme"

const theme = useTheme()
const { locale } = useLocale()

useHead({
  htmlAttrs: { lang: locale, class: () => theme.value === "system" ? undefined : theme.value },
  link: [
    { rel: "preconnect", href: "https://fonts.googleapis.com" },
    { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: "" },
    { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Geist:wght@400..600&family=Geist+Mono&display=swap" },
  ],
})
</script>

<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <Toaster />
</template>

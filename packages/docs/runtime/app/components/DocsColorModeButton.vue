<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui"

const mode = useColorMode()
const label = computed(() => mode.value === "dark" ? "Switch to light mode" : "Switch to dark mode")
</script>

<template>
  <Button variant="ghost" :aria-label="label" @click="mode.preference = mode.value === 'dark' ? 'light' : 'dark'">
    <Icon name="i-lucide-sun" class="hidden! dark:block!" />
    <Icon name="i-lucide-moon" class="dark:hidden!" />
  </Button>
</template>

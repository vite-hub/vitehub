<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui"

const mode = useColorMode()
</script>

<template>
  <Button variant="ghost" aria-label="Toggle color mode" @click="mode.preference = mode.value === 'dark' ? 'light' : 'dark'">
    <Icon name="i-lucide-sun" class="hidden dark:block" />
    <Icon name="i-lucide-moon" class="dark:hidden" />
  </Button>
</template>

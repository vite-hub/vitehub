<script setup lang="ts">
import { MonitorIcon, MoonIcon, SunIcon } from "@lucide/vue"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { buttonVariants } from "@/components/ui/button"

const theme = useTheme()
const themes = ["light", "dark", "system"] as const

function setTheme(value: string) {
  theme.value = themes.find(name => name === value) ?? "system"
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger :class="buttonVariants({ variant: 'ghost', size: 'icon-sm' })" :aria-label="t`Theme`">
      <SunIcon v-if="theme === 'light'" aria-hidden="true" />
      <MoonIcon v-else-if="theme === 'dark'" aria-hidden="true" />
      <MonitorIcon v-else aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" class="w-36">
      <DropdownMenuRadioGroup :model-value="theme" @update:model-value="setTheme">
        <DropdownMenuRadioItem value="light">{{ t`Light` }}</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="dark">{{ t`Dark` }}</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="system">{{ t`System` }}</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

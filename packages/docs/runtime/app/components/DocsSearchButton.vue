<script setup lang="ts">
import { useShortcutHint } from "@ui-sdk/vue/shortcuts"
import { Button, Icon } from "@vite-hub/ui"
import { prefetchDocsSearch } from "../utils/docs-search"

defineProps<{ collapsed?: boolean }>()
const { appBase } = useDocsConfig()
const open = useDocsSearchOpen()
const { text, ariaKeyshortcuts } = useShortcutHint("mod+k")
</script>

<template>
  <Button variant="ghost" aria-label="Search docs" :aria-keyshortcuts="ariaKeyshortcuts" aria-haspopup="dialog"
    @click="open = true" @pointerenter="prefetchDocsSearch(appBase)" @focus="prefetchDocsSearch(appBase)">
    <Icon name="i-lucide-search" />
    <template v-if="!collapsed">
      <span>Search docs</span>
      <kbd class="ms-auto text-xs pointer-coarse:hidden">{{ text }}</kbd>
    </template>
  </Button>
</template>

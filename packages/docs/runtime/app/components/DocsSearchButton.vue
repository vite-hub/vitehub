<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui"
import { prefetchDocsSearch } from "../utils/docs-search"

defineProps<{ collapsed?: boolean }>()
const { appBase } = useDocsConfig()
const open = useDocsSearchOpen()
const shortcut = ref("Ctrl K")
onMounted(() => {
  if (/Mac|iPhone|iPad/.test(navigator.platform)) shortcut.value = "⌘ K"
})
</script>

<template>
  <Button variant="ghost" aria-label="Search docs" aria-keyshortcuts="Meta+K Control+K" aria-haspopup="dialog"
    @click="open = true" @pointerenter="prefetchDocsSearch(appBase)" @focus="prefetchDocsSearch(appBase)">
    <Icon name="i-lucide-search" />
    <template v-if="!collapsed">
      <span>Search docs</span>
      <kbd class="ms-auto text-xs pointer-coarse:hidden">{{ shortcut }}</kbd>
    </template>
  </Button>
</template>

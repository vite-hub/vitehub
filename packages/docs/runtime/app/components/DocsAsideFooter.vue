<script setup lang="ts">
import { SidebarFooter } from "@vite-hub/ui"
import { useDocsHeaderActionsTarget } from "../composables/headerActions"

defineProps<{ stacked?: boolean }>()
const actionsTargetId = useDocsHeaderActionsTarget()
const id = `docs-header-actions-${useId()}`
onMounted(() => { actionsTargetId.value = id })
onBeforeUnmount(() => {
  if (actionsTargetId.value === id) actionsTargetId.value = null
})
</script>

<template>
  <SidebarFooter class="vh-docs-aside-footer" :class="stacked ? 'px-0' : 'px-3'" :stacked="stacked">
    <template #actions>
      <div :id="id" class="contents" />
      <DocsFooterLinks :stacked="stacked" />
    </template>
    <template #trailing>
      <DocsColorModeButton size="sm" />
    </template>
  </SidebarFooter>
</template>

<style scoped>
.vh-docs-aside-footer {
  border-top: 1px solid var(--ui-border);
}
</style>

<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui"
import { useDocsHeaderActionsTarget } from "../composables/headerActions"

defineProps<{ stacked?: boolean }>()
const { github, site, socials } = useDocsConfig()
const actionsTargetId = useDocsHeaderActionsTarget()
const id = `docs-header-actions-${useId()}`
onMounted(() => { actionsTargetId.value = id })
onBeforeUnmount(() => {
  if (actionsTargetId.value === id) actionsTargetId.value = null
})
const stars = github && typeof github.stars === "number" ? new Intl.NumberFormat("en", { notation: "compact" }).format(github.stars) : null
</script>

<template>
  <div class="vh-docs-aside-footer" :class="{ 'is-stacked': stacked }">
    <div :id="id" class="contents" />
    <a
      v-if="github"
      :href="github.url"
      target="_blank"
      rel="noopener"
      class="vh-docs-aside-github"
      :aria-label="stars ? `${site.name} on GitHub, ${stars} stars` : `${site.name} on GitHub`"
    >
      <Icon name="i-simple-icons-github" class="size-4 shrink-0" />
      <span v-if="stars && !stacked" class="vh-docs-aside-stars">
        <Icon name="i-lucide-star" class="size-3.5 shrink-0" />
        {{ stars }}
      </span>
    </a>
    <Button
      v-for="link in socials"
      :key="link.to"
      :to="link.to"
      target="_blank"
      :label="link.icon ? undefined : link.label"
      variant="ghost"
      size="sm"
      :aria-label="link.label"
    >
      <template #icon v-if="link.icon"><Icon :name="link.icon" /></template>
    </Button>
    <!-- The button renders both icons and the color mode class picks one, so the server draws it too. -->
    <DocsColorModeButton size="sm" :class="{ 'ms-auto': !stacked }" />
  </div>
</template>

<style scoped>
.vh-docs-aside-footer {
  display: flex;
  flex-wrap: wrap;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  border-top: 1px solid var(--ui-border);
  padding: 0.5rem 0.75rem;
}

.vh-docs-aside-footer.is-stacked {
  flex-direction: column;
  padding: 0.5rem 0;
}

.vh-docs-aside-github {
  display: inline-flex;
  height: 1.75rem;
  align-items: center;
  gap: 0.5rem;
  border-radius: var(--ui-radius);
  padding-inline: 0.375rem;
  color: var(--ui-text-highlighted);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  transition: background-color 150ms ease;
}

.vh-docs-aside-github:hover {
  background: var(--ui-bg-elevated);
}


.vh-docs-aside-stars {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  color: var(--ui-text-muted);
}
</style>

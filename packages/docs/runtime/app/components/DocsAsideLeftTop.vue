<script setup lang="ts">
import { Icon, Tooltip } from "@vite-hub/ui"
import { docsSidebarGroup } from "#docs/navigation"


const props = defineProps<{
  brand?: boolean
  search?: boolean
  title?: boolean
  collapsible?: boolean
}>()

const { groups, site } = useDocsConfig()
const brandLink = useDocsBrandLink()
const manifest = useDocsManifest()
const section = useDocsSection()
const heading = computed(() => {
  if (!props.title || !section.value) return null
  return docsSidebarGroup(manifest, section.value, groups)?.title ?? section.value.title
})
const { toggle, focusMounted } = useDocsSidebarToggle()
onMounted(focusMounted)
</script>

<template>
  <div v-if="brand && site.badge?.to" class="vh-docs-panel-brand">
    <NuxtLink v-bind="brandLink" class="vh-docs-panel-brand-link" data-focus-inset :aria-label="site.name">
      <DocsBrandMark />
      <span>{{ site.name }}</span>
    </NuxtLink>
    <Tooltip
      :text="site.badge.tooltip ?? undefined"
      :disabled="!site.badge.tooltip"
      :content="{ side: 'right', sideOffset: 8 }"
    >
      <NuxtLink :to="site.badge.to" class="vh-docs-panel-brand-badge vh-docs-panel-brand-badge-link" data-focus-inset>
        {{ site.badge.label }}
      </NuxtLink>
    </Tooltip>
  </div>
  <Tooltip
    v-else-if="brand"
    :text="site.badge?.tooltip ?? undefined"
    :disabled="!site.badge?.tooltip"
    :content="{ side: 'right', sideOffset: 8 }"
  >
    <NuxtLink v-bind="brandLink" class="vh-docs-panel-brand" data-focus-inset :aria-label="site.badge ? `${site.name} ${site.badge.label}` : site.name">
      <DocsBrandMark />
      <span>{{ site.name }}</span>
      <span v-if="site.badge" class="vh-docs-panel-brand-badge">{{ site.badge.label }}</span>
    </NuxtLink>
  </Tooltip>
  <!-- The collapse button sits where the collapsed strip has its open button, so the pointer can toggle in place. -->
  <div v-if="search" class="vh-docs-panel-search-row">
    <Tooltip v-if="collapsible" text="Hide navigation" :content="{ side: 'right', sideOffset: 6 }" :delay="150">
      <button :id="docsSidebarToggleIds.hide" type="button" class="vh-docs-panel-collapse" data-focus-inset aria-label="Hide navigation" @click="toggle(false)">
        <Icon name="i-lucide-panel-left-close" class="size-4" />
      </button>
    </Tooltip>
    <DocsSearchButton class="vh-docs-panel-search h-10 w-full justify-start rounded-none px-4 text-muted hover:text-highlighted" />
  </div>
  <p v-if="heading" class="vh-docs-panel-title">{{ heading }}</p>
</template>

<style scoped>
.vh-docs-panel-brand {
  --vh-docs-mark-size: 1.25rem;
  display: flex;
  flex: none;
  height: 3.5rem;
  align-items: center;
  gap: 0.5rem;
  padding-inline: 1rem;
  color: var(--ui-text-highlighted);
  font-size: 0.9375rem;
  font-weight: 600;
}


.vh-docs-panel-brand-link {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  color: inherit;
}

.vh-docs-panel-brand-badge {
  border-bottom: 1px dotted currentcolor;
  color: var(--ui-text-muted);
  font-family: var(--font-mono);
  font-size: 0.625rem;
  font-weight: 500;
}

.vh-docs-panel-brand-badge-link {
  border-radius: var(--ui-radius);
  transition: color 150ms ease;
}

@media (hover: hover) {
  .vh-docs-panel-brand-badge-link:hover {
    color: var(--ui-text-highlighted);
  }
}

.vh-docs-panel-search-row {
  display: flex;
  flex: none;
  border-bottom: 1px solid var(--ui-border);
}

.vh-docs-panel-search {
  min-width: 0;
  flex: 1 1 auto;
  font-size: 0.875rem;
}

.vh-docs-panel-brand + .vh-docs-panel-search-row {
  border-top: 1px solid var(--ui-border);
}

.vh-docs-panel-collapse {
  display: flex;
  width: var(--vh-rail-width);
  flex: none;
  align-items: center;
  justify-content: center;
  border-right: 1px solid var(--ui-border);
  color: var(--ui-text-dimmed);
  transition: color 150ms ease, background-color 150ms ease;
}

@media (hover: hover) {
  .vh-docs-panel-collapse:hover {
    background: color-mix(in oklab, var(--ui-bg-elevated) 50%, transparent);
    color: var(--ui-text-highlighted);
  }
}

.vh-docs-panel-title {
  flex: none;
  margin: 0;
  padding: 1rem 1rem 0.5rem;
  color: var(--ui-text-highlighted);
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.4;
}
</style>

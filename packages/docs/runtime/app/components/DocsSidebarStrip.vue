<script setup lang="ts">
import { Icon, Tooltip } from "@vite-hub/ui"

const { site } = useDocsConfig()
const brandLink = useDocsBrandLink()
const brandLabel = site.badge ? `${site.name} ${site.badge.label}` : site.name
const { toggle, focusMounted } = useDocsSidebarToggle()
onMounted(focusMounted)
</script>

<template>
  <nav class="vh-docs-strip" :aria-label="`${site.name} navigation`">
    <Tooltip :text="brandLabel" :content="{ side: 'right', sideOffset: 6 }" :delay="150">
      <NuxtLink v-bind="brandLink" class="vh-docs-strip-brand" data-focus-inset :aria-label="brandLabel">
        <DocsBrandMark v-if="site.logo" />
        <span v-else class="vh-docs-strip-initial">{{ site.name.charAt(0) }}</span>
      </NuxtLink>
    </Tooltip>
    <Tooltip text="Show navigation" :content="{ side: 'right', sideOffset: 6 }" :delay="150">
      <button :id="docsSidebarToggleIds.show" type="button" class="vh-docs-strip-button" data-focus-inset aria-label="Show navigation" @click="toggle(true)">
        <Icon name="i-lucide-panel-left-open" class="size-4" />
      </button>
    </Tooltip>
    <Tooltip text="Search docs" :content="{ side: 'right', sideOffset: 6 }" :delay="150">
      <DocsSearchButton collapsed class="vh-docs-strip-button h-10 w-full justify-center rounded-none border-b border-default text-dimmed hover:text-highlighted" data-focus-inset />
    </Tooltip>
    <DocsAsideFooter stacked class="mt-auto" />
  </nav>
</template>

<style scoped>
.vh-docs-strip {
  display: flex;
  width: var(--vh-rail-width);
  min-height: 0;
  flex: 1 1 0;
  flex-direction: column;
}

/* 56px, the height of the brand row of the open sidebar, so the brand stays put when the sidebar opens. */
.vh-docs-strip-brand {
  --vh-docs-mark-size: 1.25rem;
  display: flex;
  flex: none;
  height: 3.5rem;
  align-items: center;
  justify-content: center;
  border-bottom: 1px solid var(--ui-border);
  color: var(--ui-text-highlighted);
}

.vh-docs-strip-initial {
  font-weight: 650;
}

.vh-docs-strip-button {
  display: flex;
  height: 2.5rem;
  flex: none;
  align-items: center;
  justify-content: center;
  border-bottom: 1px solid var(--ui-border);
  color: var(--ui-text-dimmed);
  transition: color 150ms ease, background-color 150ms ease;
}

@media (hover: hover) {
  .vh-docs-strip-button:hover {
    background: color-mix(in oklab, var(--ui-bg-elevated) 50%, transparent);
    color: var(--ui-text-highlighted);
  }
}

</style>

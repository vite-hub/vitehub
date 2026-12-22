<script setup lang="ts">
import { Icon, Tooltip } from "@vite-hub/ui"
import { PrimitiveRail, PrimitiveRailGroup, PrimitiveRailItem, resolvePrimitiveIconName } from "#docs/primitive-rail"
import { NuxtLink } from "#components"
import { docsPanelOf, docsRailEntries, docsRailTarget, docsStartPage, normalizeDocsPath } from "#docs/navigation"

import { docsFilesFooterKey } from "../composables/headerActions"
import { prefetchDocsSearch } from "../utils/docs-search"

import type { ComponentPublicInstance } from "vue"
import type { DocsAppPage, DocsRailEntry, DocsSection } from "@vite-hub/docs"

defineProps<{
  labeled?: boolean
  brand?: boolean
  toggle?: "show" | "hide"
}>()

const { appBase, categories, railExclude, groups: docsGroups, site, start } = useDocsConfig()
const prefetchSearch = () => prefetchDocsSearch(appBase)
const { toggle: toggleSidebar, focusMounted } = useDocsSidebarToggle()
const searchOpen = useDocsSearchOpen()
onMounted(focusMounted)
const currentSection = useDocsSection()
const icons = useDocsIcons()
const groups = docsRailEntries(useDocsManifest(), { categories, railExclude, groups: docsGroups }).map(entries => entries.map((entry) => {
  const icon = entry.icon ?? icons.rail(entry.sections[0]!)
  return { entry, icon, railIcon: resolvePrimitiveIconName(icon) ?? null }
}))
const route = useRoute()
const currentPanel = computed(() => {
  const section = currentSection.value
  const page = section?.pages.find(candidate => candidate.path === normalizeDocsPath(route.path))
  return section && page ? docsPanelOf(section, page) : null
})
const startPage = docsStartPage(useDocsManifest(), start)
function target(entry: DocsRailEntry<DocsAppPage>) {
  const opensStart = startPage && !currentPanel.value && entry.sections.some(section => section.id === start?.section)
  return opensStart ? startPage : docsRailTarget(entry.sections[0]!, currentPanel.value)
}
const staticBadge = site.badge?.to ? null : site.badge
const brandLabel = staticBadge ? `${site.name} ${staticBadge.label}` : site.name
const brandLink = useDocsBrandLink()
const currentEntry = computed(() => groups.flat().find(({ entry }) => entry.sections.some(section => section.id === currentSection.value?.id)))

function isCurrent(section: DocsSection<DocsAppPage>) {
  const current = currentSection.value
  if (!current) return false
  return section.id === current.id || (!currentEntry.value && section.id === start?.section && !!current.category && railExclude.includes(current.category))
}

function isCurrentEntry(entry: DocsRailEntry<DocsAppPage>) {
  return entry.sections.some(isCurrent)
}

function ariaCurrent(entry: DocsRailEntry<DocsAppPage>) {
  return isCurrentEntry(entry) ? "true" : undefined
}

const filesFooter = inject(docsFilesFooterKey, null)
const rail = useTemplateRef<ComponentPublicInstance>("rail")
let railBody: HTMLElement | null = null
let resize: ResizeObserver | undefined
function updateFade() {
  if (!railBody) return
  const { scrollTop, scrollHeight, clientHeight } = railBody
  railBody.toggleAttribute("data-fade-top", scrollTop > 1)
  railBody.toggleAttribute("data-fade-bottom", scrollTop + clientHeight < scrollHeight - 1)
}
onMounted(() => {
  const element: unknown = rail.value?.$el
  railBody = element instanceof HTMLElement ? element.querySelector<HTMLElement>(".vh-primitive-rail__body") : null
  if (!railBody) return
  railBody.addEventListener("scroll", updateFade, { passive: true })
  resize = new ResizeObserver(updateFade)
  resize.observe(railBody)
  updateFade()
})
onBeforeUnmount(() => {
  railBody?.removeEventListener("scroll", updateFade)
  resize?.disconnect()
})
</script>

<template>
  <PrimitiveRail ref="rail" :label="`${site.name} navigation`" class="vh-docs-rail" :class="{ 'vh-docs-rail-labeled': labeled }">
    <!-- Like the header brand, it opens the home page. -->
    <template v-if="brand || toggle" #header="{ expanded }">
      <div v-if="brand" class="vh-docs-rail-brand-row">
        <Tooltip
          :text="staticBadge?.tooltip || brandLabel"
          :content="{ side: 'right', sideOffset: 6 }"
          :delay="150"
          :disabled="(expanded || (labeled && !!site.badge?.to)) && !staticBadge?.tooltip"
        >
          <PrimitiveRailItem :as="NuxtLink" v-bind="brandLink" :label="brandLabel" class="vh-docs-rail-brand">
            <DocsBrandMark v-if="site.logo" />
            <span v-else class="vh-docs-rail-brand-initial">{{ site.name.charAt(0) }}</span>
            <template #label>
              <span class="vh-docs-rail-brand-name">{{ site.name }}</span>
              <span v-if="staticBadge" class="vh-docs-rail-brand-badge">{{ staticBadge.label }}</span>
            </template>
          </PrimitiveRailItem>
        </Tooltip>
        <Tooltip
          v-if="site.badge?.to && (expanded || labeled)"
          :text="site.badge.tooltip ?? undefined"
          :disabled="!site.badge.tooltip"
          :content="{ side: 'right', sideOffset: 6 }"
          :delay="150"
        >
          <NuxtLink :to="site.badge.to" class="vh-docs-rail-brand-badge vh-docs-rail-brand-badge-link" data-focus-inset>
            {{ site.badge.label }}
          </NuxtLink>
        </Tooltip>
      </div>
      <!-- The open and collapsed sidebars put this button in the same place, so the pointer can toggle in place. -->
      <Tooltip v-if="toggle" :text="toggle === 'show' ? 'Show navigation' : 'Hide navigation'" :content="{ side: 'right', sideOffset: 6 }" :delay="150" :disabled="expanded">
        <PrimitiveRailItem
          :id="docsSidebarToggleIds[toggle]"
          as="button"
          type="button"
          :label="toggle === 'show' ? 'Show navigation' : 'Hide navigation'"
          @click="toggleSidebar(toggle === 'show')"
        >
          <Icon :name="toggle === 'show' ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'" class="size-4" />
        </PrimitiveRailItem>
      </Tooltip>
      <Tooltip v-if="toggle === 'show'" text="Search docs" :content="{ side: 'right', sideOffset: 6 }" :delay="150" :disabled="expanded">
        <PrimitiveRailItem as="button" type="button" label="Search docs" @click="searchOpen = true" @pointerenter="prefetchSearch" @focus="prefetchSearch">
          <Icon name="i-lucide-search" class="size-4" />
        </PrimitiveRailItem>
      </Tooltip>
    </template>
    <template #default="{ expanded }">
      <PrimitiveRailGroup v-for="(items, index) in groups" :key="index">
        <Tooltip
          v-for="{ entry, icon, railIcon } in items"
          :key="entry.sections[0]!.id"
          :text="entry.title"
          :content="{ side: 'right', sideOffset: 6 }"
          :delay="150"
          :disabled="expanded || !!labeled"
        >
          <PrimitiveRailItem
            v-if="railIcon"
            :as="NuxtLink"
            :to="target(entry)"
            :current="isCurrentEntry(entry)"
            :aria-current="ariaCurrent(entry)"
            :icon="railIcon"
            :label="entry.title"
          />
          <PrimitiveRailItem v-else :as="NuxtLink" :to="target(entry)" :current="isCurrentEntry(entry)" :aria-current="ariaCurrent(entry)" :label="entry.title">
            <Icon :name="icon" class="size-4" />
          </PrimitiveRailItem>
        </Tooltip>
      </PrimitiveRailGroup>
    </template>
    <template v-if="toggle === 'show'" #footer>
      <Teleport :to="filesFooter || '#teleports'" :disabled="!filesFooter">
        <DocsAsideFooter :stacked="!filesFooter" />
      </Teleport>
    </template>
  </PrimitiveRail>
</template>

<style scoped>
/* The shared rail styles the current item by aria-current="page". The docs rail uses "true", so it repeats that style:
   the soft surface of the old comark-ui rail with a hairline ring. */
.vh-docs-rail :deep(.vh-primitive-rail__item[aria-current="true"]) {
  background: var(--ui-bg-elevated);
  box-shadow: inset 0 0 0 1px var(--ui-border);
  color: var(--ui-text-highlighted);
}

@media (hover: hover) {
  .vh-docs-rail :deep(.vh-primitive-rail__item[aria-current="true"]:hover) {
    background: var(--ui-bg-elevated);
  }
}

.vh-docs-rail :deep(.vh-primitive-rail__body[data-fade-top]),
.vh-docs-rail :deep(.vh-primitive-rail__body[data-fade-bottom]) {
  --vh-docs-rail-fade-top: 0px;
  --vh-docs-rail-fade-bottom: 0px;
  /* A mask reads only alpha, so any opaque color works. */
  mask-image: linear-gradient(to bottom, transparent, black var(--vh-docs-rail-fade-top), black calc(100% - var(--vh-docs-rail-fade-bottom)), transparent);
}

.vh-docs-rail :deep(.vh-primitive-rail__body[data-fade-top]) {
  --vh-docs-rail-fade-top: 1.5rem;
}

.vh-docs-rail :deep(.vh-primitive-rail__body[data-fade-bottom]) {
  --vh-docs-rail-fade-bottom: 1.5rem;
}

/* The labeled rail of the mobile menu: a column with every label. On a phone it gets 40% of the menu, so the page list keeps the larger part. Long labels wrap. */
.vh-docs-rail-labeled.vh-primitive-rail {
  width: min(40%, 10.5rem);
}

.vh-docs-rail-labeled.vh-primitive-rail :deep(.vh-primitive-rail__surface) {
  width: 100%;
}

.vh-docs-rail-labeled :deep(.vh-primitive-rail__item) {
  height: auto;
  min-height: var(--vh-primitive-rail-item);
}

.vh-docs-rail-labeled :deep(.vh-primitive-rail__icon) {
  height: var(--vh-primitive-rail-item);
  align-self: flex-start;
}

.vh-docs-rail-labeled :deep(.vh-primitive-rail__label) {
  opacity: 1;
  padding-block: 0.25rem;
  white-space: normal;
  overflow-wrap: anywhere;
}

.vh-docs-rail-brand-row {
  display: flex;
  align-items: center;
}

.vh-docs-rail-brand {
  --vh-docs-mark-size: 1.125rem;
  flex: 1 1 auto;
  min-width: 0;
}

.vh-docs-rail-brand-initial,
.vh-docs-rail-brand-name {
  color: var(--ui-text-highlighted);
  font-weight: 650;
}

.vh-docs-rail-brand-badge {
  margin-inline-start: 0.375rem;
  border-bottom: 1px dotted currentcolor;
  color: var(--ui-text-muted);
  font-family: var(--font-mono);
  font-size: 0.625rem;
}

.vh-docs-rail-brand-badge-link {
  max-width: 50%;
  margin-inline: 0 0.25rem;
  padding: 0.125rem 0.25rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vh-docs-rail-brand-badge-link:hover {
  color: var(--ui-text-highlighted);
}
</style>

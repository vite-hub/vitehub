<script setup lang="ts">
import { Button, CopyButton, Icon } from "@vite-hub/ui"
import { docsMarkdownLinks, findDocsPage } from "#docs/navigation"

const route = useRoute()
const toast = useDocsToaster()
const manifest = useDocsManifest()
const { site, appBase } = useDocsConfig()
const links = computed(() => findDocsPage(manifest, route.path) ? docsMarkdownLinks(site, route.path, appBase) : null)
const menuOpen = ref(false)
const menuHydrated = ref(false)

function openPendingMenu(event: MouseEvent | KeyboardEvent) {
  if (menuHydrated.value || !(event.target instanceof Element) || !event.target.closest(".vh-page-action-more")) return
  if (event instanceof KeyboardEvent) {
    if (!["Enter", " ", "ArrowDown"].includes(event.key)) return
  }
  else if (event.button !== 0 || event.ctrlKey) return

  event.preventDefault()
  event.stopPropagation()
  menuOpen.value = true
}

const pageMarkdown = () => $fetch<string>(links.value?.markdownPath ?? "", { responseType: "text" })

function copyPageFailed() {
  const path = links.value?.markdownPath
  if (!path) return
  toast.error("Could not copy the page", {
    description: "Open the Markdown to copy the text.",
    action: { label: "View as Markdown", onAction: () => { window.open(path, "_blank", "noopener") } },
    duration: Infinity,
  })
}
</script>

<template>
  <!-- `contents` keeps the group a direct flex item of the page header. -->
  <div v-if="links" class="contents">
    <div data-field-group class="inline-flex" @click.capture="openPendingMenu" @keydown.capture="openPendingMenu">
      <CopyButton
        :value="pageMarkdown"
        label="Copy page"
        variant="outline"
        aria-label="Copy page as Markdown"
        class="vh-page-action min-w-28 justify-center"
        @error="copyPageFailed"
      />

      <LazyDocsPageMenu
        v-slot="trigger"
        v-model:open="menuOpen"
        hydrate-on-idle
        :links="links"
        @hydrated="menuHydrated = true"
      >
        <Button
          v-bind="trigger"
          variant="outline"
          aria-label="More page actions"
          class="vh-page-action vh-page-action-more size-8 justify-center data-[state=open]:bg-elevated"
        >
          <template #icon><Icon name="i-lucide-chevron-down" /></template>
        </Button>
      </LazyDocsPageMenu>
    </div>
  </div>
</template>

<style scoped>
/* Keep the split button compact. Only the outer edges can grow without sharing a hit area. */
.vh-page-action {
  position: relative;
  height: 2rem;
}

.vh-page-action::before {
  position: absolute;
  inset: -4px 0;
  content: "";
}

.vh-page-action-more::before {
  inset-inline-end: -8px;
}

@media (pointer: coarse) {
  .vh-page-action::before {
    inset-block: -6px;
  }

  .vh-page-action-more::before {
    inset-inline-end: -12px;
  }
}
</style>

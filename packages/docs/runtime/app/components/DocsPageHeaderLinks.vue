<script setup lang="ts">
import { CopyButton, useCopy } from "@vite-hub/ui"
import { docsMarkdownLinks, docsMcpInstallLinks, findDocsPage } from "#docs/navigation"

const route = useRoute()
const toast = useToast()
const { copy } = useCopy()
const manifest = useDocsManifest()
const { mcp, site, appBase } = useDocsConfig()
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

async function copyUrl(url: string, title: string) {
  if (await copy(url)) {
    toast.add({ title, icon: "i-lucide-check" })
    return
  }
  toast.add({
    title: "Copy failed. Select the URL below.",
    icon: "i-lucide-circle-alert",
    description: url,
    ui: { description: "mt-2 cursor-text select-all rounded-md bg-elevated px-2 py-1.5 font-mono text-xs text-default wrap-anywhere" },
    duration: 0,
    color: "error",
  })
}

const pageMarkdown = () => $fetch<string>(links.value?.markdownPath ?? "", { responseType: "text" })
const viewMarkdown = computed(() => ({
  label: "View as Markdown",
  icon: "i-simple-icons-markdown",
  to: links.value?.markdownPath,
  target: "_blank",
  external: true,
}))

function copyPageFailed() {
  toast.add({
    title: "Could not copy the page",
    icon: "i-lucide-circle-alert",
    description: "Open the Markdown to copy the text.",
    actions: [{ ...viewMarkdown.value, color: "neutral", variant: "outline", size: "sm", class: "min-h-10 pointer-coarse:min-h-11" }],
    duration: 0,
    color: "error",
  })
}

function mcpMenu(server: { name: string, url: string, guide: string | null }) {
  const install = docsMcpInstallLinks(server)
  return {
    label: "Set up MCP",
    icon: "i-lucide-plug",
    content: { collisionPadding: 8, sideOffset: 6 },
    children: [
      { label: "Copy MCP server URL", icon: "i-lucide-link", onSelect: () => copyUrl(server.url, "MCP server URL copied") },
      { label: "Add to Cursor", icon: "i-simple-icons-cursor", to: install.cursor, external: true },
      { label: "Add to VS Code", icon: "i-simple-icons-visualstudiocode", to: install.vscode, external: true },
      ...server.guide ? [{ label: "Set up other AI tools", icon: "i-lucide-book-open", to: server.guide }] : [],
    ],
  }
}

const items = computed(() => {
  const page = links.value
  if (!page) return []

  return [
    [
      viewMarkdown.value,
      { label: "Copy Markdown URL", icon: "i-lucide-link", onSelect: () => copyUrl(page.markdownUrl, "Markdown URL copied") },
    ],
    [
      { label: "Open in ChatGPT", icon: "i-simple-icons-openai", to: page.chatGptUrl, target: "_blank" },
      { label: "Open in Claude", icon: "i-simple-icons-anthropic", to: page.claudeUrl, target: "_blank" },
    ],
    ...mcp ? [[mcpMenu(mcp)]] : [],
  ]
})
</script>

<template>
  <!-- `contents` keeps the group a direct flex item of the page header. -->
  <div v-if="links" class="contents">
    <UFieldGroup data-field-group size="sm" @click.capture="openPendingMenu" @keydown.capture="openPendingMenu">
      <CopyButton
        :value="pageMarkdown"
        label="Copy page"
        variant="outline"
        aria-label="Copy page as Markdown"
        class="vh-page-action min-w-28 justify-center"
        @error="copyPageFailed"
      />

      <!-- The menu and its Reka parts load once the page is idle, so they stay out of the JS that every page waits for. -->
      <LazyUDropdownMenu
        v-model:open="menuOpen"
        hydrate-on-idle
        size="md"
        :items="items"
        :content="{ align: 'end', side: 'bottom', sideOffset: 8 }"
        :ui="withDocsTheme('dropdownMenu', {
          content: 'w-46 sm:w-56',
          item: 'min-h-10 items-center gap-2 px-2 text-[0.8125rem] sm:gap-2.5 sm:px-2.5 pointer-coarse:min-h-11',
          itemLeadingIcon: 'size-4 text-muted',
          itemLabel: 'flex items-center gap-1.5 whitespace-normal',
          itemTrailing: 'empty:hidden',
          itemLabelExternalIcon: 'ms-auto size-3.5 shrink-0 text-muted',
          itemTrailingIcon: 'size-3.5 text-muted',
        })"
        @hydrated="menuHydrated = true"
      >
        <UButton
          icon="i-lucide-chevron-down"
          variant="outline"
          aria-label="More page actions"
          class="vh-page-action vh-page-action-more size-8 justify-center data-[state=open]:bg-elevated"
        />
      </LazyUDropdownMenu>
    </UFieldGroup>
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

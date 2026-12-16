<script setup lang="ts">
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@ui-sdk/vue/menu"
import { Icon, useCopy } from "@vite-hub/ui"
import { useMediaQuery } from "@vueuse/core"
import { docsMcpInstallLinks, type docsMarkdownLinks } from "#docs/navigation"

defineProps<{ links: ReturnType<typeof docsMarkdownLinks> }>()
const open = defineModel<boolean>("open")
const { mcp } = useDocsConfig()
const install = mcp && docsMcpInstallLinks(mcp)
const toast = useDocsToaster()
const { copy } = useCopy()
// A 14rem submenu has no room beside a 14rem menu on a phone, so it opens below its trigger.
const narrow = useMediaQuery("(max-width: 36rem)")
const first = useTemplateRef<HTMLAnchorElement>("first")

onMounted(async () => {
  if (!open.value) return
  await nextTick()
  first.value?.focus()
})

async function copyUrl(url: string, title: string) {
  if (await copy(url)) toast.success(title)
  else toast.error("Copy failed. Select the URL below.", { description: url, duration: Infinity })
}
</script>

<template>
  <Menu v-model:open="open">
    <MenuTrigger>
      <template #render="{ props }"><slot v-bind="props" /></template>
    </MenuTrigger>
    <MenuContent align="end" side="bottom" :side-offset="8" class="vh-page-menu">
      <MenuItem>
        <template #render="{ props }">
          <a ref="first" v-bind="props" :href="links.markdownPath" target="_blank" rel="noopener"><Icon name="i-simple-icons-markdown" />View as Markdown</a>
        </template>
      </MenuItem>
      <MenuItem @select="copyUrl(links.markdownUrl, 'Markdown URL copied')"><Icon name="i-lucide-link" />Copy Markdown URL</MenuItem>
      <MenuSeparator />
      <MenuItem v-for="item in [{ label: 'ChatGPT', icon: 'i-simple-icons-openai', url: links.chatGptUrl }, { label: 'Claude', icon: 'i-simple-icons-anthropic', url: links.claudeUrl }]" :key="item.label">
        <template #render="{ props }">
          <a v-bind="props" :href="item.url" target="_blank" rel="noopener"><Icon :name="item.icon" />Open in {{ item.label }}</a>
        </template>
      </MenuItem>
      <template v-if="mcp && install">
        <MenuSeparator />
        <MenuSub>
          <MenuSubTrigger><Icon name="i-lucide-plug" />Set up MCP</MenuSubTrigger>
          <MenuSubContent :side="narrow ? 'bottom' : 'right'" class="vh-page-menu">
            <MenuItem @select="copyUrl(mcp.url, 'MCP server URL copied')"><Icon name="i-lucide-link" />Copy MCP server URL</MenuItem>
            <MenuItem v-for="item in [{ label: 'Cursor', icon: 'i-simple-icons-cursor', url: install.cursor }, { label: 'VS Code', icon: 'i-simple-icons-visualstudiocode', url: install.vscode }]" :key="item.label">
              <template #render="{ props }">
                <a v-bind="props" :href="item.url"><Icon :name="item.icon" />Add to {{ item.label }}</a>
              </template>
            </MenuItem>
            <MenuItem v-if="mcp.guide">
              <template #render="{ props }">
                <NuxtLink v-bind="props" :to="mcp.guide"><Icon name="i-lucide-book-open" />Set up other AI tools</NuxtLink>
              </template>
            </MenuItem>
          </MenuSubContent>
        </MenuSub>
      </template>
    </MenuContent>
  </Menu>
</template>

<style>
.vh-page-menu {
  width: min(14rem, calc(100vw - 1rem));
}

.vh-page-menu [role="menuitem"] {
  display: flex;
  align-items: center;
  min-height: 2.5rem;
  gap: 0.5rem;
  font-size: 0.8125rem;
  white-space: normal;
  text-decoration: none;
}

@media (pointer: coarse) {
  .vh-page-menu [role="menuitem"] {
    min-height: 2.75rem;
  }
}
</style>

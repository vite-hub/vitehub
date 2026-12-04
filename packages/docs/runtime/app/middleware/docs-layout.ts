import { defineNuxtRouteMiddleware, isDocsStartLink, navigateTo, useDocsConfig, useRuntimeConfig } from "#imports"
import manifest from "#docs/manifest"
import panels from "#docs/panels"
import { docsAppPath, docsSectionForPath, findDocsPage, isDocsWorkspaceLayout, loadDocsPanels } from "#docs/navigation"
import { articleLayout } from "#docs/shell"

export default defineNuxtRouteMiddleware(async (to, from) => {
  await loadDocsPanels(manifest, to.path, panels)
  const found = findDocsPage(manifest, to.path)
  if (found) to.meta.layout = isDocsWorkspaceLayout(found.page.layout) || (found.page.layout !== "home" && (found.section || found.page.path === manifest.root?.path || isDocsStartLink(useDocsConfig(), to.path))) ? "docs" : articleLayout
  else if (docsSectionForPath(manifest, to.path)) to.meta.layout = "docs"
  else if (import.meta.client && from.matched.length > 0 && to.name === "docs-page" && to.path !== from.path)
    return navigateTo(docsAppPath(to.fullPath, useRuntimeConfig().app.baseURL), { external: true })
})

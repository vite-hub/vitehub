import { defineNuxtRouteMiddleware, isDocsStartLink, navigateTo, useDocsConfig, useRuntimeConfig } from "#imports"
import manifest from "#docs/manifest"
import panels from "#docs/panels"
import { docsAppPath, docsLayoutFor, docsSectionForPath, findDocsPage, loadDocsPanels } from "#docs/navigation"
import { articleLayout } from "#docs/shell"

export default defineNuxtRouteMiddleware(async (to, from) => {
  await loadDocsPanels(manifest, to.path, panels)
  const found = findDocsPage(manifest, to.path)
  if (found) to.meta.layout = docsLayoutFor(found.page, { article: articleLayout, root: manifest.root?.path, section: !!found.section, startLink: isDocsStartLink(useDocsConfig(), to.path) })
  else if (docsSectionForPath(manifest, to.path)) to.meta.layout = "docs"
  else if (import.meta.client && from.matched.length > 0 && to.name === "docs-page" && to.path !== from.path)
    return navigateTo(docsAppPath(to.fullPath, useRuntimeConfig().app.baseURL), { external: true })
})

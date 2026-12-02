import { computed, type ComputedRef } from "vue"
import { getRouteRules, useError, useRoute, useRouter, useRuntimeConfig } from "#imports"
import { useDocsSidebarExpanded } from "./tutorial"
import manifest from "#docs/manifest"
import { docsAppPath, docsHomePath, docsSectionForPath, docsSidebarCollapses, findDocsPage, normalizeDocsPath } from "#docs/navigation"

import type { DocsAppPage, DocsManifest, DocsPublicConfig, DocsSection } from "@vite-hub/docs"

export function useDocsManifest(): DocsManifest<DocsAppPage> {
  return manifest
}

export function useDocsConfig(): DocsPublicConfig {
  return useRuntimeConfig().public.docs
}

export function useDocsBrandLink() {
  if (getRouteRules({ path: "/" }).redirect) return { to: docsAppPath("/", useRuntimeConfig().app.baseURL), external: true }
  if (findDocsPage(manifest, "/")) return { to: "/" }
  const router = useRouter()
  const hasAppRoot = router.getRoutes().some(route => route.name !== "docs-page" && (route.path === "/" || route.path.startsWith("/:")))
    && router.resolve("/").matched.some(route => route.name !== "docs-page")
  return { to: hasAppRoot ? "/" : docsHomePath(manifest, useDocsConfig().start) ?? "/" }
}

export function isDocsStartLink(config: DocsPublicConfig, path: string): boolean {
  const normalized = normalizeDocsPath(path)
  return (config.start?.links ?? []).some(link => link.to !== config.base && normalizeDocsPath(link.to) === normalized)
}

export function useDocsPage(): ComputedRef<{ page: DocsAppPage, section: DocsSection<DocsAppPage> | null } | null> {
  const route = useRoute()
  return computed(() => findDocsPage(manifest, route.path))
}

export function useDocsSection(): ComputedRef<DocsSection<DocsAppPage> | null> {
  const route = useRoute()
  const config = useDocsConfig()
  return computed(() => {
    const section = docsSectionForPath(manifest, route.path)
    if (section || !config.start || !isDocsStartLink(config, route.path)) return section
    return manifest.sections.find(candidate => candidate.id === config.start?.section) ?? null
  })
}

export function useDocsShell(): ComputedRef<boolean> {
  const route = useRoute()
  return computed(() => route.meta.layout === "docs")
}

export function useDocsSidebar(): ComputedRef<{ state: "open" | "collapsed" | "hidden", collapsible: boolean }> {
  const shell = useDocsShell()
  const found = useDocsPage()
  const route = useRoute()
  const expanded = useDocsSidebarExpanded()
  return computed(() => {
    if (!shell.value || useError().value) return { state: "hidden", collapsible: false }
    const meta = route.meta.sidebar
    const page = found.value?.page
    const setting = meta === false || meta === "collapsed" ? meta : page ? (docsSidebarCollapses(page) ? "collapsed" : page.sidebar) : true
    if (setting === false) return { state: "hidden", collapsible: false }
    if (setting !== "collapsed") return { state: "open", collapsible: false }
    return { state: expanded.value ? "open" : "collapsed", collapsible: true }
  })
}

export function useDocsSidebarShown(): ComputedRef<boolean> {
  const sidebar = useDocsSidebar()
  return computed(() => sidebar.value.state !== "hidden")
}

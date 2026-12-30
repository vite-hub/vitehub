/** A page route with the absolute files of the components that render it, outermost first. */
export interface PageRoute {
  path: string
  files: string[]
  /** Include this layout only when the route also loads its renderer. */
  layout?: { file: string, component: string }
  /** Suppress route estimates for this build when a route cannot be measured safely. */
  unavailable?: string
}

/** The parts of a Nuxt page that the report reads. */
export interface NuxtPageLike {
  path: string
  alias?: string | string[]
  file?: string
  /** Named views, including `default`. */
  components?: Record<string, string>
  redirect?: unknown
  meta?: { layout?: unknown, redirect?: unknown }
  children?: NuxtPageLike[]
}

function joinPath(parent: string, path: string): string {
  if (path.startsWith("/")) return path
  if (!path) return parent
  return `${parent.replace(/\/$/, "")}/${path}`
}

/**
 * The routes of a Nuxt app, from the pages that Nuxt resolves and the layouts that it finds. A nested route renders
 * every parent page. The layout is the last static `layout` in the page meta of the route, or `default`. A layout
 * that the app sets at runtime is not known at build time.
 */
export function nuxtPageRoutes(pages: readonly NuxtPageLike[], layouts: Readonly<Record<string, { file: string }>> = {}, layoutComponent?: string): PageRoute[] {
  const routes = new Map<string, PageRoute>()
  const walk = (list: readonly NuxtPageLike[], parentPaths: string[], parentFiles: string[], parentLayout: unknown) => {
    for (const page of list) {
      const aliases = typeof page.alias === "string" ? [page.alias] : page.alias ?? []
      const paths = [...new Set(parentPaths.flatMap(parent => [page.path, ...aliases].map(path => joinPath(parent, path))))]
      const own = page.components ? Object.values(page.components) : page.file ? [page.file] : []
      const files = [...parentFiles, ...own]
      const layout = typeof page.meta?.layout === "string" || page.meta?.layout === false ? page.meta.layout : parentLayout
      const redirect = page.redirect ?? page.meta?.redirect
      if (own.length || redirect !== undefined) {
        const layoutFile = typeof layout === "string" ? layouts[layout]?.file : undefined
        for (const path of paths) routes.set(path, {
          path,
          files: layoutFile ? [layoutFile, ...files] : files,
          ...(layoutFile && layoutComponent ? { layout: { file: layoutFile, component: layoutComponent } } : {}),
          ...(redirect !== undefined ? { unavailable: "Page redirects can change the route before its components render." } : {}),
        })
      }
      if (page.children?.length) walk(page.children, paths, files, layout)
    }
  }
  walk(pages, [""], [], "default")
  return [...routes.values()].sort((left, right) => left.path < right.path ? -1 : 1)
}

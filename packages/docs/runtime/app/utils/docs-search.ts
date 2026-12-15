import { createDocsSearch, docsAppPath } from "#docs/navigation"

import type { DocsSearchSection } from "@vite-hub/docs"

export type DocsSearch = ReturnType<typeof createDocsSearch>

type SearchRequest = Promise<DocsSearch | undefined>
let cached: { url: string, request: SearchRequest } | undefined

export function savesDocsData(): boolean {
  if (typeof navigator === "undefined") return false
  const connection: { saveData?: boolean } | undefined = Reflect.get(navigator, "connection")
  return connection?.saveData === true
}

export function loadDocsSearch(appBase: string): SearchRequest {
  const url = docsAppPath("/api/_docs/search.json", appBase)
  if (cached?.url === url) return cached.request
  const request = $fetch<DocsSearchSection[]>(url).then(createDocsSearch).catch(() => {
    if (cached?.request === request) cached = undefined
    return undefined
  })
  if (!import.meta.dev) cached = { url, request }
  return request
}

export function prefetchDocsSearch(appBase: string): void {
  if (import.meta.dev || savesDocsData()) return
  void loadDocsSearch(appBase)
}

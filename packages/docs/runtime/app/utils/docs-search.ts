import { createDocsSearch, docsAppPath } from "#docs/navigation"

import type { DocsSearchSection } from "@vite-hub/docs"

export type DocsSearch = ReturnType<typeof createDocsSearch>

let loading: Promise<DocsSearch> | undefined
let loadingUrl: string | undefined

export function savesDocsData(): boolean {
  if (typeof navigator === "undefined") return false
  const connection: { saveData?: boolean } | undefined = Reflect.get(navigator, "connection")
  return connection?.saveData === true
}

export function loadDocsSearch(appBase: string): Promise<DocsSearch> {
  const url = docsAppPath("/api/_docs/search.json", appBase)
  if (!import.meta.dev && loading && loadingUrl === url) return loading
  const request = $fetch<DocsSearchSection[]>(url).then(createDocsSearch)
  if (import.meta.dev) return request
  loadingUrl = url
  const pending = request.catch((error: unknown) => {
    if (loading === pending) {
      loading = undefined
      loadingUrl = undefined
    }
    throw error
  })
  loading = pending
  return pending
}

export function prefetchDocsSearch(appBase: string): void {
  if (import.meta.dev || savesDocsData()) return
  void loadDocsSearch(appBase).catch(() => undefined)
}

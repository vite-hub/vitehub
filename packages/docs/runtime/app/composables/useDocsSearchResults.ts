import { docsSectionForPath } from "#docs/navigation"
import { loadDocsSearch } from "../utils/docs-search"
import { useDocsConfig, useDocsManifest } from "./docs"

export interface DocsSearchResult {
  title: string
  path: string
  section: string
  snippet: string
}

const snippetLength = 160

function snippetOf(content: string): string {
  const text = content.replace(/\s+/g, " ").trim()
  return text.length > snippetLength ? `${text.slice(0, snippetLength - 1).trimEnd()}…` : text
}

export function useDocsSearchResults() {
  const { appBase } = useDocsConfig()
  const manifest = useDocsManifest()
  return async function search(query: string, limit = 10): Promise<DocsSearchResult[]> {
    if (!query.trim()) return []
    const rank = await loadDocsSearch(appBase)
    if (!rank) return []
    return rank(query, limit).map(({ id, title, titles, content }) => ({
      title,
      path: id,
      section: docsSectionForPath(manifest, id.split("#")[0]!)?.title ?? titles.findLast(heading => heading !== title) ?? "",
      snippet: snippetOf(content),
    }))
  }
}

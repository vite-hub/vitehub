import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { defineHandler } from "nitro/h3"

import type { EventHandler, EventHandlerRequest } from "nitro/h3"
import manifest from "#docs/manifest"
import { docsIndexedPages, docsManifestPages, docsPanelSearchSections, docsUnindexedSearchSections } from "../../navigation.ts"
import { docsSearchSections } from "../../markdown.ts"
import { getCachedDocsPage, readDocsPage, readDocsPageSource } from "../content.ts"
import { parseDocsSearchDocument, searchUsesPageParser } from "../documents.ts"
import { readDocsFile } from "../files.ts"

import type { DocsPage, DocsSearchSection } from "../../types.ts"

type SearchHandler = EventHandler<EventHandlerRequest, Promise<DocsSearchSection[]>>

const SEARCH_BUILD_CONCURRENCY = 16

export function createSearchHandler(dev: boolean): SearchHandler {
  const cache = new WeakMap<DocsPage, { markdown: string, records: DocsSearchSection[] }>()

  async function pageRecords(page: DocsPage) {
    if (dev) {
      const markdown = await readDocsFile(page.source ?? "docs", page.file)
      if (markdown === null) {
        cache.delete(page)
        return []
      }
      const cached = cache.get(page)
      if (cached && cached.markdown === markdown) return cached.records
      const document = await parseDocsSearchDocument(markdown)
      const records = docsSearchSections(page.path, page.sourceTitle, document.nodes)
      if (page.keywords.length) records[0]!.keywords = page.keywords
      cache.set(page, { markdown, records })
      return records
    }
    const cached = searchUsesPageParser ? readDocsPage(page) : getCachedDocsPage(page)
    const document = cached !== undefined
      ? await cached
      : await (async () => {
        const markdown = await readDocsPageSource(page)
        return markdown === null ? null : await (getCachedDocsPage(page) ?? parseDocsSearchDocument(markdown))
      })()
    if (!document) return []
    const records = docsSearchSections(page.path, page.sourceTitle, document.nodes)
    if (page.keywords.length) records[0]!.keywords = page.keywords
    return records
  }

  async function buildIndex() {
    const pages = docsIndexedPages(manifest).filter(page => page.navigation)
    const grouped = await mapWithLimit(pages, SEARCH_BUILD_CONCURRENCY, pageRecords)
    const sections: DocsSearchSection[] = []
    for (const records of grouped) sections.push(...records)
    sections.push(...docsUnindexedSearchSections(manifest))
    const listed = new Set(docsManifestPages(manifest).filter(page => page.navigation).map(page => page.path))
    return docsPanelSearchSections(manifest, sections.filter((record) => {
      const hash = record.id.indexOf("#")
      return listed.has(hash === -1 ? record.id : record.id.slice(0, hash))
    }))
  }

  let indexed: Promise<DocsSearchSection[]> | undefined
  return defineHandler(() => {
    if (indexed) return indexed
    indexed = buildIndex()
    if (dev) indexed = indexed.finally(() => { indexed = undefined })
    else indexed = indexed.catch((error) => {
      indexed = undefined
      throw error
    })
    return indexed
  })
}

const handler: SearchHandler = createSearchHandler(import.meta.dev)
export default handler

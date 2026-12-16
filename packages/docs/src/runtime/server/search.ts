import { defineHandler } from "nitro/h3"

import type { EventHandler, EventHandlerRequest } from "nitro/h3"
import manifest from "#docs/manifest"
import { docsIndexedPages, docsManifestPages, docsPanelSearchSections, docsUnindexedSearchSections } from "../../navigation.ts"
import { docsSearchSections } from "../../markdown.ts"
import { readDocsPage } from "../content.ts"
import { parseDocsDocument } from "../documents.ts"
import { readDocsFile } from "../files.ts"

import type { DocsPage, DocsSearchSection } from "../../types.ts"

type SearchHandler = EventHandler<EventHandlerRequest, Promise<DocsSearchSection[]>>

export function createSearchHandler(dev: boolean): SearchHandler {
  const cache = new WeakMap<DocsPage, { markdown: string, records: DocsSearchSection[] }>()

  async function pageRecords(page: DocsPage) {
    const markdown = dev ? await readDocsFile(page.source ?? "docs", page.file) : undefined
    if (markdown === null) {
      cache.delete(page)
      return []
    }
    const cached = cache.get(page)
    if (cached && cached.markdown === markdown) return cached.records
    const document = markdown === undefined ? await readDocsPage(page) : await parseDocsDocument(markdown)
    if (!document) return []
    const records = docsSearchSections(page.path, page.sourceTitle, document.nodes)
    if (page.keywords.length) records[0]!.keywords = page.keywords
    if (markdown !== undefined) cache.set(page, { markdown, records })
    return records
  }

  async function buildIndex() {
    const sections: DocsSearchSection[] = []
    for (const page of docsIndexedPages(manifest)) {
      if (page.navigation) sections.push(...await pageRecords(page))
    }
    sections.push(...docsUnindexedSearchSections(manifest))
    const listed = new Set(docsManifestPages(manifest).filter(page => page.navigation).map(page => page.path))
    return docsPanelSearchSections(manifest, sections.filter(record => listed.has(record.id.split("#")[0] ?? record.id)))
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

import { defineHandler } from "nitro/h3"

import type { EventHandler, EventHandlerRequest } from "nitro/h3"
import manifest from "#docs/manifest"
import { docsIndexedPages, docsManifestPages, docsPanelSearchSections, docsUnindexedSearchSections } from "../../navigation.ts"
import { docsSearchSections } from "../../markdown.ts"

import { readDocsPage } from "../content.ts"

import type { DocsSearchSection } from "../../types.ts"

async function buildIndex(): Promise<DocsSearchSection[]> {
  const sections: DocsSearchSection[] = []
  for (const page of docsIndexedPages(manifest)) {
    if (!page.navigation) continue
    const document = await readDocsPage(page)
    if (!document) continue
    const [entry, ...headings] = docsSearchSections(page.path, page.sourceTitle, document.nodes)
    sections.push(page.keywords.length ? { ...entry!, keywords: page.keywords } : entry!, ...headings)
  }
  sections.push(...docsUnindexedSearchSections(manifest))
  const listed = new Set(docsManifestPages(manifest).filter(page => page.navigation).map(page => page.path))
  return docsPanelSearchSections(manifest, sections.filter(record => listed.has(record.id.split("#")[0] ?? record.id)))
}

const publishedCacheControl = "public, max-age=300, stale-while-revalidate=86400"

let indexed: Promise<DocsSearchSection[]> | undefined
const handler: EventHandler<EventHandlerRequest, Promise<DocsSearchSection[]>> = defineHandler(async (event) => {
  if (import.meta.dev) return buildIndex()
  const sections = await (indexed ??= buildIndex().catch((error) => {
    indexed = undefined
    throw error
  }))
  event.res.headers.set("cache-control", publishedCacheControl)
  return sections
})

export default handler

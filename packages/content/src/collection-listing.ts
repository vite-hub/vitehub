/**
 * Collection pages and incoming reference indexes share the same field paths and sort order.
 * Each sorted index belongs to one revision and locale. Only a date sort needs path dates.
 */
import { array, defineCollection } from "@vite-hub/source"
import { BoundedCache, memoize } from "./bounded-cache.ts"

import type { ContentDocument, ContentDocumentSummary, ContentListOptions } from "./collections-types.ts"
import type { ContentCollectionDefinition } from "./documents.ts"
import type { OpenedRevision } from "./overlay.ts"

type IndexedDocument = ContentDocument<Record<string, unknown>>

interface ListingOptions {
  definition: ContentCollectionDefinition
  fieldPath(field: string): string
  index(opened: OpenedRevision, locale?: string): Promise<IndexedDocument[]>
  searchFields: string[]
  withUpdatedAt(opened: OpenedRevision, items: IndexedDocument[], framedItem?: { id: string }): Promise<IndexedDocument[]>
}

const listDefaultLimit = 50
const listMaxLimit = 1_000

export function referenceSummary(item: ContentDocumentSummary): ContentDocumentSummary {
  if (!("body" in item)) return item
  const { body: _body, ...summary } = item
  return summary
}

export function createCollectionListing({ definition, fieldPath, index, searchFields, withUpdatedAt }: ListingOptions) {
  const locales = definition.kind === "documents" ? definition.locales : undefined

  function listing(items: IndexedDocument[], digest: string, sort: ContentListOptions["sort"], maxLimit = listMaxLimit, facets?: ContentListOptions["facets"]) {
    return defineCollection({
      source: array(() => ({ digest, items }), {
        defaultLimit: listDefaultLimit,
        facets: facets?.map(fieldPath),
        maxLimit,
        search: searchFields,
        sort: sort ? { direction: sort.direction, field: fieldPath(sort.field) } : undefined,
      }),
      route: false,
      transform: ({ body: _body, ...summary }: IndexedDocument): ContentDocumentSummary => summary,
    })
  }

  const sortedIndexes = new BoundedCache<Promise<ContentDocumentSummary[]>>(4 * (locales?.length ?? 1))

  async function referenceIndex(opened: OpenedRevision, locale?: string): Promise<ContentDocumentSummary[]> {
    const sort = definition.kind === "documents" ? definition.sort : undefined
    if (!sort) return await index(opened, locale)
    const key = `${opened.key}\0${locale ?? ""}`
    return await memoize(sortedIndexes, key, async () => {
      const stored = await index(opened, locale)
      if (stored.length < 2) return stored
      const items = sort.field === "updatedAt" ? await withUpdatedAt(opened, stored) : stored
      const listed = listing(items, key, sort, Math.max(listMaxLimit, items.length))
      return (await listed.page({ limit: items.length, query: {} })).items
    })
  }

  async function frameIndex(opened: OpenedRevision | undefined, locale: string | undefined, id: string, draft: IndexedDocument | null) {
    const stored = opened ? await index(opened, locale) : []
    let items = stored.filter(item => item.id !== id)
    if (draft) items.push(draft)
    items.sort((left, right) => left.id.localeCompare(right.id))
    const sort = definition.kind === "documents" ? definition.sort : undefined
    if (!sort || items.length < 2) return items
    if (sort.field === "updatedAt" && opened) items = await withUpdatedAt(opened, items, draft ?? undefined)
    const listed = listing(items, draft?.digest ?? "frame", sort, Math.max(listMaxLimit, items.length))
    return (await listed.page({ limit: items.length, query: {} })).items
  }

  return { listing, referenceIndex, frameIndex }
}

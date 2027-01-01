import type { StandardSchemaV1 } from "@standard-schema/spec"

import { sourceErrorDiagnostics } from "../error-diagnostics.ts"
import { CollectionCursorError, createCollectionCursorCodec } from "./collection-cursor.ts"
import { parseCollectionSchema } from "./schema.ts"
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import { collectionLoadAll } from "./collection.ts"
import type { CollectionFacets, CollectionFacetValue, ProviderCollectionPage, ProviderCollectionSource } from "./collection.ts"

const defaultMaxLimit = 100
const reservedQueryKeys = new Set(["cursor", "empty", "limit", "search"])

export interface ArrayCollectionSort {
  direction?: "asc" | "desc"
  /** Field path to sort by. Numbers sort numerically; other values sort as strings. */
  field: string
}

export interface ArrayCollectionOptions<TFilter extends string = string> {
  /**
   * Field paths clients may filter by. `?category=guide` matches case-insensitively, a repeated key matches any of
   * its values, and `?empty=category` matches items with no value at that path. Dot paths read nested objects and
   * every element of nested arrays.
   */
  filters?: readonly TFilter[]
  /** Field paths that the `search` query matches as a case-insensitive substring. Omit to reject `search`. */
  search?: readonly string[]
  /** Order of every page. Omit to keep the array order. */
  sort?: ArrayCollectionSort
  /** Field paths counted into `page.facets` over every matching item. */
  facets?: readonly string[]
  /** Field path that `collection.get(key)` matches. Omit to leave the Collection without `get()`. */
  key?: string
  /** Page size when the caller omits `limit` (default `50`). */
  defaultLimit?: number
  /** Largest accepted `limit` and the most values kept per facet (default `100`). */
  maxLimit?: number
}

/** Items plus an optional content digest. Without `digest`, the Collection hashes the items to bind its cursors. */
export interface ArrayCollectionSnapshot<TItem> {
  digest?: string
  items: readonly TItem[]
}

export type ArrayCollectionLoader<TItem> = (options: { signal?: AbortSignal }) =>
  | Promise<readonly TItem[] | ArrayCollectionSnapshot<TItem>>
  | readonly TItem[]
  | ArrayCollectionSnapshot<TItem>

/** Request query accepted by an array Collection route and by `useCollection({ filter })`. */
export type ArrayCollectionQueryInput<TFilter extends string = string> = {
  [TKey in TFilter]?: string | readonly string[]
} & {
  empty?: TFilter | readonly TFilter[]
  search?: string
}

/** Parsed query that an array Collection evaluates. Values match case-insensitively. */
export type ArrayCollectionQuery<TFilter extends string = string> = {
  [TKey in TFilter]?: readonly string[]
} & {
  empty?: readonly TFilter[]
  search?: string
}

interface NormalizedQuery {
  empty: string[]
  filters: Record<string, string[]>
  search: string
}

type ArrayCursor = {
  digest: string
  offset: number
  query: string
}

function compareProtocolStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

const latinFoldRegex = /(?:[A-Za-z\u00C0-\u017F\u1E00-\u1EFF\u212A\u212B]|[\u0300-\u036F])+/g
const combiningMarksRegex = /[\u0300-\u036F]/g

function isAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 0x7F) return false
  }
  return true
}

function foldLatinText(value: string): string {
  if (isAscii(value)) return value.toLowerCase()
  return value.replace(latinFoldRegex, latin =>
    latin.normalize("NFD").replace(combiningMarksRegex, "").toLowerCase())
}

const arrayCursorSchema: StandardSchemaV1<ArrayCursor, ArrayCursor> = {
  "~standard": {
    version: 1,
    vendor: "vite-hub",
    validate(value) {
      const cursor = Object(value)
      const digest: unknown = Reflect.get(cursor, "digest")
      const offset: unknown = Reflect.get(cursor, "offset")
      const query: unknown = Reflect.get(cursor, "query")
      if (Object(value) !== value || String(digest) !== digest || String(query) !== query
        || !Number.isSafeInteger(offset) || Number(offset) < 0 || Reflect.ownKeys(cursor).length !== 3) {
        return { issues: [{ message: "Array Collection cursor is malformed." }] }
      }
      return { value: { digest: String(digest), offset: Number(offset), query: String(query) } }
    },
  },
}

const cursorCodec = createCollectionCursorCodec(arrayCursorSchema)

function compileFieldPath(path: string): readonly string[] {
  return path.split(".").filter(Boolean)
}

function visitPath(current: unknown, segments: readonly string[], startIndex: number): unknown {
  let cursor = current
  for (let index = startIndex; index < segments.length; index++) {
    if (Array.isArray(cursor)) {
      const out: unknown[] = []
      for (let i = 0; i < cursor.length; i++) {
        const next = visitPath(cursor[i], segments, index)
        if (next !== undefined) out.push(next)
      }
      return out
    }
    if (!isRecord(cursor)) return
    const segment = segments[index]!
    if (!Object.hasOwn(cursor, segment)) return
    cursor = cursor[segment]
  }
  return cursor
}

function collectionValueAt(value: unknown, segments: readonly string[]): unknown {
  return visitPath(value, segments, 0)
}

function dateTime(value: unknown): number | undefined {
  if (Object.prototype.toString.call(value) !== "[object Date]") return
  const time = Date.prototype.getTime.call(value)
  return Number.isNaN(time) ? undefined : time
}

function scalarValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(scalarValues)
  const time = dateTime(value)
  if (time !== undefined) return [new Date(time).toISOString()]
  if (value === null || value === undefined || Object(value) === value) return []
  return [String(value)]
}

function firstScalar(value: unknown): unknown {
  const entry = Array.isArray(value)
    ? value.flat(Infinity).find(item => item !== null && item !== undefined && (Object(item) !== item || dateTime(item) !== undefined))
    : value
  return dateTime(entry) ?? entry
}

function isString(value: unknown): value is string {
  return String(value) === value
}

function stringList(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter((entry): entry is string => String(entry) === entry)
}

async function sha256(value: string): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("")
}

function assertFieldList(label: string, fields: readonly string[] | undefined): void {
  if (fields === undefined) return
  if (!Array.isArray(fields) || fields.some(field => String(field) !== field || !field)) {
    throw sourceErrorDiagnostics.SOURCE_R0028({ message: `[vitehub] array() ${label} must be a list of field paths.` })
  }
}

function normalizeQuery(query: Readonly<Record<string, unknown>>): NormalizedQuery {
  const normalized: NormalizedQuery = { empty: [], filters: Object.create(null), search: "" }
  for (const [key, value] of Object.entries(query).sort(([a], [b]) => compareProtocolStrings(a, b))) {
    if (value === undefined || value === null) continue
    if (key === "search") {
      normalized.search = String(value).trim().toLowerCase()
      continue
    }
    if (key === "empty") {
      normalized.empty = [...new Set(stringList(value))].sort()
      continue
    }
    const values = stringList(value).map(entry => entry.toLowerCase())
    if (values.length) normalized.filters[key] = [...new Set(values)].sort()
  }
  return normalized
}

interface CompiledFilterEntry {
  expected: ReadonlySet<string>
  segments: readonly string[]
}

interface CompiledQuery {
  empty: readonly (readonly string[])[]
  filters: readonly CompiledFilterEntry[]
  search: string
}

interface CompiledSort {
  direction: -1 | 1
  segments: readonly string[]
}

interface CompiledFacetField {
  field: string
  segments: readonly string[]
}

type SortEntry<TItem> = {
  index: number
  item: TItem
} & ({ num: number } | { folded: string, raw: string })

interface FacetCandidate {
  count: number
  folded: string
  value: string
}

function compareFacetCandidate(left: FacetCandidate, right: FacetCandidate): number {
  return right.count - left.count
    || compareProtocolStrings(left.folded, right.folded)
    || compareProtocolStrings(left.value, right.value)
}

function siftFacetUp(heap: FacetCandidate[], index: number): void {
  let current = index
  while (current > 0) {
    const parent = (current - 1) >> 1
    if (compareFacetCandidate(heap[current]!, heap[parent]!) <= 0) break
    const swap = heap[current]!
    heap[current] = heap[parent]!
    heap[parent] = swap
    current = parent
  }
}

function siftFacetDown(heap: FacetCandidate[], index: number): void {
  const length = heap.length
  let current = index
  while (true) {
    let worst = current
    const left = current * 2 + 1
    const right = left + 1
    if (left < length && compareFacetCandidate(heap[left]!, heap[worst]!) > 0) worst = left
    if (right < length && compareFacetCandidate(heap[right]!, heap[worst]!) > 0) worst = right
    if (worst === current) break
    const swap = heap[current]!
    heap[current] = heap[worst]!
    heap[worst] = swap
    current = worst
  }
}

function compileQuery(query: NormalizedQuery, compiledFilterPaths: ReadonlyMap<string, readonly string[]>): CompiledQuery {
  const resolvePath = (field: string) => compiledFilterPaths.get(field) ?? compileFieldPath(field)
  return {
    empty: query.empty.map(resolvePath),
    filters: Object.entries(query.filters).map(([field, expected]) => ({ expected: new Set(expected), segments: resolvePath(field) })),
    search: query.search,
  }
}

function matches(item: unknown, query: CompiledQuery, searchFields: readonly (readonly string[])[]): boolean {
  for (let i = 0; i < query.filters.length; i++) {
    const { expected, segments } = query.filters[i]!
    const values = scalarValues(collectionValueAt(item, segments))
    let matched = false
    for (let j = 0; j < values.length; j++) {
      const lowered = values[j]!.toLowerCase()
      if (expected.has(lowered)) {
        matched = true
        break
      }
    }
    if (!matched) return false
  }
  for (let i = 0; i < query.empty.length; i++) {
    if (scalarValues(collectionValueAt(item, query.empty[i]!)).length) return false
  }
  if (query.search) {
    for (let i = 0; i < searchFields.length; i++) {
      const values = scalarValues(collectionValueAt(item, searchFields[i]!))
      for (let j = 0; j < values.length; j++) {
        if (values[j]!.toLowerCase().includes(query.search)) return true
      }
    }
    return false
  }
  return true
}

function compareSortEntries<TItem>(left: SortEntry<TItem>, right: SortEntry<TItem>): number {
  if ("num" in left) {
    if (!("num" in right)) return -1
    return left.num < right.num ? -1 : left.num > right.num ? 1 : 0
  }
  if ("num" in right) return 1
  return compareProtocolStrings(left.folded, right.folded) || compareProtocolStrings(left.raw, right.raw)
}

function compareDecorated<TItem>(left: SortEntry<TItem>, right: SortEntry<TItem>, direction: -1 | 1): number {
  return (compareSortEntries(left, right) * direction) || (left.index - right.index)
}

function siftSortUp<TItem>(heap: SortEntry<TItem>[], index: number, direction: -1 | 1): void {
  let current = index
  while (current > 0) {
    const parent = (current - 1) >> 1
    if (compareDecorated(heap[current]!, heap[parent]!, direction) <= 0) break
    const swap = heap[current]!
    heap[current] = heap[parent]!
    heap[parent] = swap
    current = parent
  }
}

function siftSortDown<TItem>(heap: SortEntry<TItem>[], index: number, direction: -1 | 1): void {
  const length = heap.length
  let current = index
  while (true) {
    let worst = current
    const left = current * 2 + 1
    const right = left + 1
    if (left < length && compareDecorated(heap[left]!, heap[worst]!, direction) > 0) worst = left
    if (right < length && compareDecorated(heap[right]!, heap[worst]!, direction) > 0) worst = right
    if (worst === current) break
    const swap = heap[current]!
    heap[current] = heap[worst]!
    heap[worst] = swap
    current = worst
  }
}

function decorateSortEntry<TItem>(item: TItem, index: number, segments: readonly string[]): SortEntry<TItem> {
  const value = firstScalar(collectionValueAt(item, segments))
  if (typeof value === "number" && !Number.isNaN(value)) {
    return { index, item, num: value }
  }
  const raw = String(value ?? "")
  return { folded: foldLatinText(raw), index, item, raw }
}

function sortItems<TItem>(
  items: TItem[],
  sort: CompiledSort | undefined,
  offset = 0,
  limit = items.length,
): TItem[] {
  const end = Math.min(items.length, offset + limit)
  if (offset >= end) return []
  if (!sort) return offset === 0 && end === items.length ? items : items.slice(offset, end)
  const { direction, segments } = sort
  const k = offset + limit
  if (k > 0 && k < items.length / 8) {
    const heap: SortEntry<TItem>[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!
      if (heap.length < k) {
        heap.push(decorateSortEntry(item, i, segments))
        siftSortUp(heap, heap.length - 1, direction)
        continue
      }
      const worst = heap[0]!
      const value = firstScalar(collectionValueAt(item, segments))
      if (typeof value === "number" && !Number.isNaN(value)) {
        const cmp = "num" in worst
          ? (value < worst.num ? -1 : value > worst.num ? 1 : 0)
          : -1
        if (cmp * direction >= 0) continue
        heap[0] = { index: i, item, num: value }
        siftSortDown(heap, 0, direction)
      }
      else if ("num" in worst) {
        if (direction > 0) continue
        const raw = String(value ?? "")
        heap[0] = { folded: foldLatinText(raw), index: i, item, raw }
        siftSortDown(heap, 0, direction)
      }
      else {
        const raw = String(value ?? "")
        const folded = foldLatinText(raw)
        const cmp = compareProtocolStrings(folded, worst.folded) || compareProtocolStrings(raw, worst.raw)
        if (cmp * direction >= 0) continue
        heap[0] = { folded, index: i, item, raw }
        siftSortDown(heap, 0, direction)
      }
    }
    heap.sort((left, right) => compareDecorated(left, right, direction))
    return heap.slice(offset).map(entry => entry.item)
  }
  const decorated: SortEntry<TItem>[] = items.map((item, index) => decorateSortEntry(item, index, segments))
  decorated.sort((left, right) => compareDecorated(left, right, direction))
  return (offset === 0 && end === decorated.length ? decorated : decorated.slice(offset, end)).map(entry => entry.item)
}

function buildFacets(items: readonly unknown[], fields: readonly CompiledFacetField[], maxValues: number): CollectionFacets {
  return Object.fromEntries(fields.map(({ field, segments }) => {
    if (maxValues <= 0) return [field, []]
    const counts = new Map<string, number>()
    for (let i = 0; i < items.length; i++) {
      const rawValues = scalarValues(collectionValueAt(items[i], segments))
      if (rawValues.length === 1) {
        const value = rawValues[0]!
        counts.set(value, (counts.get(value) ?? 0) + 1)
      }
      else if (rawValues.length > 1) {
        for (const value of new Set(rawValues)) counts.set(value, (counts.get(value) ?? 0) + 1)
      }
    }
    const heap: FacetCandidate[] = []
    for (const [value, count] of counts) {
      if (heap.length < maxValues) {
        heap.push({ count, folded: foldLatinText(value), value })
        siftFacetUp(heap, heap.length - 1)
      }
      else {
        const worst = heap[0]!
        if (count < worst.count) continue
        const candidate: FacetCandidate = { count, folded: foldLatinText(value), value }
        if (count === worst.count && compareFacetCandidate(candidate, worst) >= 0) continue
        heap[0] = candidate
        siftFacetDown(heap, 0)
      }
    }
    heap.sort(compareFacetCandidate)
    const values: CollectionFacetValue[] = heap.map(({ count, value }) => ({ count, value }))
    return [field, values]
  }))
}

/**
 * A Collection source that filters, searches, sorts, counts, and pages an array in memory.
 *
 * `load` runs on every request, so keep the array bounded. Cursors are bound to the data digest, query, and sort order.
 * A cursor from changed data, another query, or an older sort order is stale (`409` on the generated route).
 *
 * Pass `schema` to validate every item on load and type the items from its output.
 *
 * @example
 * export const articles = defineCollection({
 *   source: array(() => loadArticles(), { filters: ['category'], search: ['title'], facets: ['category'] }),
 * })
 */
export function array<TSchema extends StandardSchemaV1, const TFilter extends string = never>(
  load: readonly unknown[] | ArrayCollectionLoader<unknown>,
  options: ArrayCollectionOptions<TFilter> & { schema: TSchema },
): ProviderCollectionSource<StandardSchemaV1.InferOutput<TSchema>, ArrayCollectionQuery<TFilter>, ArrayCollectionQueryInput<TFilter>>
export function array<TItem, const TFilter extends string = never>(
  load: readonly TItem[] | ArrayCollectionLoader<TItem>,
  options?: ArrayCollectionOptions<TFilter> & { schema?: undefined },
): ProviderCollectionSource<TItem, ArrayCollectionQuery<TFilter>, ArrayCollectionQueryInput<TFilter>>
export function array<TItem, const TFilter extends string = never>(
  load: readonly TItem[] | ArrayCollectionLoader<TItem>,
  options: ArrayCollectionOptions<TFilter> & { schema?: StandardSchemaV1<unknown, TItem> } = {},
): ProviderCollectionSource<TItem, ArrayCollectionQuery<TFilter>, ArrayCollectionQueryInput<TFilter>> {
  assertFieldList("filters", options.filters)
  assertFieldList("search", options.search)
  assertFieldList("facets", options.facets)
  const reserved = options.filters?.find(field => reservedQueryKeys.has(field))
  if (reserved) {
    throw sourceErrorDiagnostics.SOURCE_R0028({ message: `[vitehub] array() filter ${JSON.stringify(reserved)} collides with a reserved query key.` })
  }
  if (options.sort !== undefined && (!isRecord(options.sort) || String(options.sort.field) !== options.sort.field || !options.sort.field)) {
    throw sourceErrorDiagnostics.SOURCE_R0028({ message: "[vitehub] array() sort must name a field." })
  }
  const filters = new Set<string>(options.filters ?? [])
  const compiledFilterPaths = new Map<string, readonly string[]>((options.filters ?? []).map(field => [field, compileFieldPath(field)]))
  const isFilter = (key: string): key is TFilter => filters.has(key)
  const searchFields = options.search ?? []
  const compiledSearchFields = searchFields.map(compileFieldPath)
  const facetFields = options.facets ?? []
  const compiledFacetFields: CompiledFacetField[] = facetFields.map(field => ({ field, segments: compileFieldPath(field) }))
  const compiledSort: CompiledSort | undefined = options.sort
    ? { direction: options.sort.direction === "desc" ? -1 : 1, segments: compileFieldPath(options.sort.field) }
    : undefined
  const maxValues = options.maxLimit ?? defaultMaxLimit
  const signatureFields = JSON.stringify({ search: [...searchFields].sort(), sort: options.sort ? { direction: options.sort.direction ?? "asc", field: options.sort.field, order: "numeric-first-latin-fold-v1" } : null })

  function captureCursorInput(items: readonly unknown[]) {
    try {
      const serialized = JSON.stringify(items)
      return () => serialized
    }
    catch (error) {
      return () => { throw error }
    }
  }

  async function snapshot(signal: AbortSignal | undefined, pageLimit = Infinity): Promise<{ digest: string | undefined, items: readonly TItem[], cursorInput: () => string }> {
    const result = typeof load === "function" ? await load({ signal }) : load
    signal?.throwIfAborted()
    const items: unknown = Array.isArray(result) ? result : Reflect.get(Object(result), "items")
    if (!Array.isArray(items)) {
      throw sourceErrorDiagnostics.SOURCE_R0009({ message: "[vitehub] array() load must return an array or { items, digest }." })
    }
    const digest: unknown = Array.isArray(result) ? undefined : Reflect.get(Object(result), "digest")
    if (digest !== undefined && (String(digest) !== digest || !digest)) {
      throw sourceErrorDiagnostics.SOURCE_R0009({ message: "[vitehub] array() digest must be a non-empty string." })
    }
    const explicitDigest = digest === undefined ? undefined : String(digest)
    const schema = options.schema
    const cursorInput = schema && !explicitDigest && items.length > pageLimit
      ? captureCursorInput(items)
      : () => JSON.stringify(items)
    if (schema) {
      const parsed = await Promise.all(items.map(async (item, index) => {
        try {
          return await parseCollectionSchema(schema, item)
        }
        catch (cause) {
          throw sourceErrorDiagnostics.SOURCE_R0006({ cause, message: `[vitehub] array() item ${index} does not match its schema: ${cause instanceof Error ? cause.message : String(cause)}` })
        }
      }))
      return { digest: explicitDigest, items: parsed, cursorInput }
    }
    // SAFETY: Without a schema, the loader's declared element type is the item contract.
    return { digest: explicitDigest, items: items as readonly TItem[], cursorInput }
  }

  const querySchema: StandardSchemaV1<ArrayCollectionQueryInput<TFilter>, ArrayCollectionQuery<TFilter>> = {
    "~standard": {
      version: 1,
      vendor: "vite-hub",
      validate(value) {
        if (!isRecord(value)) return { issues: [{ message: "Collection query must be an object." }] }
        const filterValues = Object.create(null) as { [TKey in TFilter]?: string[] }
        let empty: TFilter[] | undefined
        let search: string | undefined
        for (const [key, raw] of Object.entries(value)) {
          if (raw === undefined || raw === null) continue
          const values: unknown[] = Array.isArray(raw) ? raw : [raw]
          if (!values.every(isString)) return { issues: [{ message: `Collection query ${JSON.stringify(key)} must be a string.` }] }
          if (key === "search") {
            if (values.length !== 1) return { issues: [{ message: "Collection search must have one value." }] }
            if (values[0] && !searchFields.length) return { issues: [{ message: "Collection search is not enabled." }] }
            search = values[0]
            continue
          }
          if (key === "empty") {
            const unknown = values.find(field => !isFilter(field))
            if (unknown !== undefined) return { issues: [{ message: `Collection filter ${JSON.stringify(unknown)} is not allowed.` }] }
            empty = values.filter(isFilter)
            continue
          }
          if (!isFilter(key)) return { issues: [{ message: `Collection query parameter ${JSON.stringify(key)} is not allowed.` }] }
          filterValues[key] = values.map(entry => entry.trim())
        }
        const parsed: ArrayCollectionQuery<TFilter> = { ...filterValues }
        if (empty) parsed.empty = empty
        if (search !== undefined) parsed.search = search
        return { value: parsed }
      },
    },
  }

  const source: ProviderCollectionSource<TItem, ArrayCollectionQuery<TFilter>, ArrayCollectionQueryInput<TFilter>> = {
    defaultLimit: options.defaultLimit,
    maxLimit: options.maxLimit,
    pagination: "provider",
    querySchema,
    async load({ cursor, limit, query, signal }) {
      const { digest: explicitDigest, items, cursorInput } = await snapshot(signal, cursor ? -1 : limit)
      const normalized = normalizeQuery(query)
      const compiledQuery = compileQuery(normalized, compiledFilterPaths)
      const decoded = await cursorCodec.decode(cursor)
      let digest = ""
      let signature = ""
      const ensureCursorState = async () => {
        if (digest) return
        const [resolvedDigest, resolvedSignature] = await Promise.all([
          explicitDigest !== undefined ? explicitDigest : sha256(cursorInput()),
          sha256(`${signatureFields}\n${JSON.stringify(normalized)}`),
        ])
        digest = resolvedDigest
        signature = resolvedSignature
      }
      if (decoded) {
        await ensureCursorState()
        if (decoded.digest !== digest || decoded.query !== signature) throw new CollectionCursorError(undefined, { reason: "stale" })
      }
      const offset = decoded?.offset ?? 0
      const matching = items.filter(item => matches(item, compiledQuery, compiledSearchFields))
      if (offset > matching.length) throw new CollectionCursorError()
      const pageItems = sortItems(matching, compiledSort, offset, limit)
      const nextOffset = offset + pageItems.length
      let nextCursor: string | null = null
      if (nextOffset < matching.length) {
        await ensureCursorState()
        nextCursor = cursorCodec.encode({ digest, offset: nextOffset, query: signature })
      }
      const page: ProviderCollectionPage<TItem> = {
        items: pageItems,
        nextCursor,
        total: matching.length,
      }
      if (compiledFacetFields.length) page.facets = buildFacets(matching, compiledFacetFields, maxValues)
      return page
    },
  }
  const originalLoad = source.load
  const loadAll = async ({ query, signal }: { query: ArrayCollectionQuery<TFilter>; signal?: AbortSignal }) => {
    const { items } = await snapshot(signal)
    const normalized = normalizeQuery(query)
    const compiledQuery = compileQuery(normalized, compiledFilterPaths)
    return sortItems(items.filter(item => matches(item, compiledQuery, compiledSearchFields)), compiledSort)
  }
  Object.defineProperty(source, collectionLoadAll, {
    get(this: typeof source) { return this.load === originalLoad ? loadAll : undefined },
  })
  const key = options.key
  if (key !== undefined) {
    if (String(key) !== key || !key) throw sourceErrorDiagnostics.SOURCE_R0028({ message: "[vitehub] array() key must be a field path." })
    const compiledKey = compileFieldPath(key)
    source.get = async (value, { signal }) => {
      const { items } = await snapshot(signal)
      return items.find(item => scalarValues(collectionValueAt(item, compiledKey)).includes(value)) ?? null
    }
  }
  return source
}

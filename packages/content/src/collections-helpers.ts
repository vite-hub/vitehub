/*
 * Pure helper utilities for Content collections runtime: draft metadata reading,
 * route normalization, Markdown formatting for publish pull requests, and in-flight
 * promise coalescing. Holds no mutable runtime state.
 */
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { WorkspaceRevision, WorkspaceWriteInput } from "@vite-hub/workspace"
import type { JsonSchema } from "comark-content"
import type { AnyContentCollection, ContentDerivedFrom, ContentDocumentSummary, ContentHistorySource, ContentPublishMismatch, ContentReadOptions, ContentRef } from "./collections-runtime.ts"
import type { OpenedRevision } from "./overlay.ts"
import { contentConflict } from "./collections-errors.ts"
import type { ViteHubError } from "@vite-hub/runtime"

const referenceDocumentReaders = new WeakMap<
  AnyContentCollection,
  (options: ContentReadOptions) => Promise<ContentDocumentSummary[]>
>()

export function registerReferenceDocumentReader(
  collection: AnyContentCollection,
  reader: (options: ContentReadOptions) => Promise<ContentDocumentSummary[]>,
): void {
  referenceDocumentReaders.set(collection, reader)
}

export async function readUndatedCollectionDocuments(
  collection: AnyContentCollection,
  options: ContentReadOptions,
): Promise<ContentDocumentSummary[] | undefined> {
  const reader = referenceDocumentReaders.get(collection)
  return reader ? await reader(options) : undefined
}

export function createComarkHistorySource(input: {
  assertRef: (ref: unknown, fallback: ContentRef) => ContentRef
  comarkSchema: JsonSchema
  idFor: (path: string) => string
  match: (path: string) => boolean
  name: string
  preload: (opened: OpenedRevision, paths: readonly string[]) => Promise<void>
  readText: (opened: OpenedRevision, path: string) => Promise<string>
  ref: ContentRef
  refState: (ref: ContentRef) => Promise<{ opened?: OpenedRevision }>
}): ContentHistorySource {
  let current: { revision: string | null, opened?: OpenedRevision, files: Map<string, string>, preloaded?: Promise<void> } | undefined
  async function load() {
    const state = await input.refState(input.ref)
    const files = new Map<string, string>()
    for (const [path, digest] of state.opened?.files ?? []) {
      if (input.match(path)) files.set(path, digest)
    }
    current = { revision: state.opened?.key ?? null, opened: state.opened, files }
    return current
  }
  async function read(key: string): Promise<string> {
    const state = current ?? await load()
    if (!state.opened || !state.files.has(key)) {
      throw contentErrorDiagnostics.CONTENT_R0004({ message: `[vitehub] Content collection ${JSON.stringify(input.name)} has no ${JSON.stringify(key)} on ${input.ref}.` })
    }
    const opened = state.opened
    if (!state.preloaded) {
      const promise = input.preload(opened, [...state.files.keys()]).catch((error: unknown) => {
        if (state.preloaded === promise) state.preloaded = undefined
        throw error
      })
      state.preloaded = promise
    }
    await state.preloaded
    return await input.readText(opened, key)
  }
  return {
    schema: input.comarkSchema,
    keys: async () => [...(await load()).files.keys()],
    getItem: read,
    getItemRaw: read,
    withRef: next => createComarkHistorySource({ ...input, ref: input.assertRef(next, "published") }),
    get loadedRevision() {
      return current?.revision
    },
    get loadedFiles() {
      return current?.files
    },
    idFor: input.idFor,
  }
}

const validatedDraftBases = new WeakSet<object>()

export function draftBases(revision: WorkspaceRevision | null | undefined, target?: string): Record<string, string | null> | undefined {
  const content: unknown = revision?.metadata?.content
  const bases: unknown = content !== null && Object(content) === content ? Reflect.get(Object(content), "bases") : undefined
  if (bases === null || Object(bases) !== bases || Array.isArray(bases)) return
  const result: Record<string, string | null> = Object.create(null)
  if (target !== undefined && validatedDraftBases.has(Object(bases))) {
    if (Object.hasOwn(Object(bases), target)) result[target] = Reflect.get(Object(bases), target)
    return result
  }
  for (const [path, digest] of Object.entries(Object(bases))) {
    if (digest !== null && String(digest) !== digest) return
    if (target === undefined || path === target) result[path] = digest
  }
  validatedDraftBases.add(Object(bases))
  return result
}

export function draftSynced(revision: WorkspaceRevision | null | undefined): string | undefined {
  const content: unknown = revision?.metadata?.content
  const synced: unknown = content !== null && Object(content) === content ? Reflect.get(Object(content), "synced") : undefined
  return String(synced) === synced && synced ? synced : undefined
}

export function markdownCode(text: string): string {
  return `\`${text.replaceAll("`", "'")}\``
}

export function markdownFence(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(match => match[0].length))
  const fence = "`".repeat(longest + 1)
  return `${fence}\n${text}\n${fence}`
}

export function pullRequestTitle(message: string): string {
  // eslint-disable-next-line no-control-regex
  const line = message.replace(/[\u0000-\u001F\u007F\s]+/g, " ").trim().replace(/[@#]/g, character => `${character}\u200B`)
  return line.length > 200 ? `${line.slice(0, 199)}…` : line || "Publish Content documents"
}

export function writeMetadata(metadata: Record<string, unknown> | undefined, content: Record<string, unknown>): Record<string, unknown> {
  if (metadata !== undefined && (metadata === null || Object(metadata) !== metadata || Array.isArray(metadata))) {
    throw contentErrorDiagnostics.CONTENT_REVISION_METADATA_INVALID()
  }
  return { ...metadata, content }
}

export function textOf(content: WorkspaceWriteInput["content"]): string | undefined {
  if (content === undefined) return
  if (typeof content === "string") return content
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(content)
  }
  catch {
    return undefined
  }
}

export function normalizeRoute(path: string): string {
  const raw = path.split(/[?#]/, 1)[0]!
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  }
  catch {
    // A path with a stray % stays as written.
  }
  return `/${decoded.replace(/^\/+|\/+$/g, "")}`
}

export function defaultRoute(id: string): string {
  const path = id === "index" ? "" : id.replace(/\/index$/, "")
  return `/${path.split("/").map(segment => encodeURIComponent(segment)).join("/")}`
}

export function singleFlight<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined
  return () => {
    pending ??= load().finally(() => { pending = undefined })
    return pending
  }
}

export function coalesce<T>(inflight: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key)
  if (existing) return existing
  const promise = load().finally(() => {
    if (inflight.get(key) === promise) inflight.delete(key)
  })
  inflight.set(key, promise)
  return promise
}

const titleFieldNames = ["title", "name", "label", "heading"]

export function defaultTitleField(schema: Record<string, unknown>): string | undefined {
  const properties: unknown = schema.properties
  const isString = (field: string) => {
    const property: unknown = properties !== null && Object(properties) === properties ? Reflect.get(Object(properties), field) : undefined
    return property !== null && Object(property) === property && Reflect.get(Object(property), "type") === "string"
  }
  const required = Array.isArray(schema.required) ? schema.required.filter((field: unknown): field is string => String(field) === field) : []
  return titleFieldNames.find(isString) ?? required.find(isString)
}

export function derivedFromOf(fields: Record<string, unknown>): ContentDerivedFrom | undefined {
  const value: unknown = fields.derivedFrom
  if (value === null || Object(value) !== value) return
  const path: unknown = Reflect.get(Object(value), "path")
  const digest: unknown = Reflect.get(Object(value), "digest")
  return String(path) === path && path && String(digest) === digest && digest ? { path, digest } : undefined
}

export function translationLineagePaths(
  files: ReadonlyMap<string, string>,
  ids: readonly string[],
  sourceLocale: string | undefined,
  otherLocales: readonly string[],
  pathFor: (id: string, locale?: string) => string,
): string[] {
  const paths: string[] = []
  for (const documentId of ids) {
    let hasTranslation = false
    for (const other of otherLocales) {
      const translationPath = pathFor(documentId, other)
      if (files.has(translationPath)) {
        paths.push(translationPath)
        hasTranslation = true
      }
    }
    if (hasTranslation) {
      const sourcePath = pathFor(documentId, sourceLocale)
      if (files.has(sourcePath)) paths.push(sourcePath)
    }
  }
  return paths
}

export async function preloadUncachedPaths(
  opened: OpenedRevision,
  paths: readonly string[],
  hasCached: (path: string, digest: string) => boolean,
): Promise<void> {
  if (!opened.view.preload) return
  const missing = [...new Set(paths)].filter((path) => {
    const digest = opened.files.get(path)
    return digest !== undefined && !hasCached(path, digest)
  })
  if (missing.length) await opened.view.preload(missing)
}

export async function validateScheduledDocuments<TIssue>(input: {
  opened: OpenedRevision | undefined
  expect: readonly { collection: string, id: string }[]
  resolve: (name: string, id: string) => { path: string, parse: (opened: OpenedRevision, entry: StatusEntry) => Promise<{ issues?: TIssue }> }
  preload: (opened: OpenedRevision, paths: readonly string[]) => Promise<void>
}): Promise<Array<{ collection: string, id: string, path: string, issues: TIssue }>> {
  const targets = input.expect.flatMap(({ collection, id }) => {
    const { path, parse } = input.resolve(collection, id)
    const digest = input.opened?.files.get(path)
    return input.opened && digest !== undefined ? [{ collection, id, path, digest, parse }] : []
  })
  if (!targets.length || !input.opened) return []
  const opened = input.opened
  await input.preload(opened, targets.map(target => target.path))
  return (await mapWithLimit(targets, 8, async ({ collection, id, path, digest, parse }) => {
    const { issues } = await parse(opened, { path, digest })
    return issues ? [{ collection, id, path, issues }] : []
  })).flat()
}

export async function readPublishEntries<TTarget extends { path: string }, TParsed>(
  draft: OpenedRevision,
  draftFiles: ReadonlyMap<string, string>,
  targets: readonly TTarget[],
  parse: (target: TTarget, bytes: Uint8Array, digest: string) => Promise<TParsed>,
): Promise<Map<string, { bytes: Uint8Array, parsed: TParsed | undefined }>> {
  const readable = targets.filter(({ path }) => draftFiles.get(path) !== undefined)
  if (readable.length && draft.view.preload) {
    await draft.view.preload([...new Set(readable.map(({ path }) => path))])
  }
  const results = await mapWithLimit(readable, 8, async (target) => {
    const digest = draftFiles.get(target.path)!
    const bytes = await draft.view.readFile(target.path, { encoding: "binary" })
    const parsed = draft.hidden?.has(target.path) ? undefined : await parse(target, bytes, digest)
    return [target.path, { bytes, parsed }] as const
  })
  return new Map(results)
}

export function publishMismatchError(method: string, mismatches: ContentPublishMismatch[]): ViteHubError {
  const lines = mismatches.map(({ collection, id, locale, actual }) =>
    `- ${collection}/${id}${locale === undefined ? "" : ` (${locale})`}: ${actual === null ? "deleted on the draft" : `draft is now ${actual.slice(0, 12)}`}`)
  const outcome = method === "schedule" ? "schedule() scheduled nothing" : "publish() published nothing"
  return contentConflict(`[vitehub] Content changed on the draft after it was reviewed, so ${outcome}:\n${lines.join("\n")}`, {
    ref: "draft",
    documents: mismatches.map(mismatch => ({ ...mismatch })),
  })
}

export interface StatusEntry {
  path: string
  digest: string
}

function diffCollectionIds(
  source: ReadonlyMap<string, string> | undefined,
  other: ReadonlyMap<string, string> | undefined,
  compiled: { base: string, extension: string, match: (path: string) => boolean },
): string[] {
  if (!source) return []
  const ids: string[] = []
  for (const path of source.keys()) {
    if (compiled.match(path) && !other?.has(path)) {
      ids.push(path.slice(compiled.base.length, path.length - compiled.extension.length))
    }
  }
  return ids
}

export async function resolveStatusEntries(input: {
  id: string | undefined
  path: string | undefined
  draft: OpenedRevision | undefined
  published: OpenedRevision | undefined
  ownDraft: OpenedRevision | undefined
  compiled: { base: string, extension: string, match: (path: string) => boolean }
  entries: (files: ReadonlyMap<string, string>) => Map<string, StatusEntry>
  findRenames: (added: readonly string[], deleted: ReadonlySet<string>) => Promise<Map<string, string>>
}): Promise<{
  draftEntries: Map<string, StatusEntry>
  hiddenEntries: Map<string, StatusEntry>
  publishedEntries: Map<string, StatusEntry>
  renamedFrom: Map<string, string>
} | null> {
  const { id, path, draft, published, ownDraft, compiled, entries, findRenames } = input
  if (id !== undefined) {
    const target = path!
    const draftDigest = draft?.files.get(target)
    const publishedDigest = published?.files.get(target)
    const hiddenDigest = ownDraft?.hidden?.get(target)
    const hidden = hiddenDigest !== undefined && draft?.overlay?.base.files.has(target) === true
    if (draftDigest === undefined && publishedDigest === undefined && !hidden) return null
    const draftEntries = draftDigest === undefined ? new Map<string, StatusEntry>() : new Map([[id, { path: target, digest: draftDigest }]])
    const publishedEntries = publishedDigest === undefined ? new Map<string, StatusEntry>() : new Map([[id, { path: target, digest: publishedDigest }]])
    const hiddenEntries = hidden ? new Map([[id, { path: target, digest: hiddenDigest }]]) : new Map<string, StatusEntry>()
    let renamedFrom: Map<string, string>
    if (draftDigest !== undefined && publishedDigest === undefined) {
      const deleted = new Set(diffCollectionIds(published?.files, draft?.files, compiled))
      renamedFrom = deleted.size ? await findRenames([id], deleted) : new Map()
    }
    else if (draftDigest === undefined && publishedDigest !== undefined) {
      const added = diffCollectionIds(draft?.files, published?.files, compiled)
      renamedFrom = added.length ? await findRenames(added, new Set(diffCollectionIds(published?.files, draft?.files, compiled))) : new Map()
    }
    else renamedFrom = new Map()
    return { draftEntries, hiddenEntries, publishedEntries, renamedFrom }
  }
  const draftEntries = draft ? entries(draft.files) : new Map<string, StatusEntry>()
  const hiddenEntries = entries(new Map([...ownDraft?.hidden ?? []].filter(([candidate]) => draft?.overlay?.base.files.has(candidate))))
  const publishedEntries = published ? entries(published.files) : new Map<string, StatusEntry>()
  const renamedFrom = await findRenames(
    [...draftEntries.keys()].filter(key => !publishedEntries.has(key)),
    new Set([...publishedEntries.keys()].filter(key => !draftEntries.has(key))),
  )
  return { draftEntries, hiddenEntries, publishedEntries, renamedFrom }
}

import type { WorkspaceRevision } from "@vite-hub/workspace/internal/files"
import type { AnyContentCollection, ContentDocument, ContentDocumentSummary, ContentReadOptions } from "./collections-types.ts"
import type { ContentFieldIssue } from "./documents.ts"
import type { OpenedRevision } from "./overlay.ts"

export interface ContentCollectionProbe {
  referenceIndexes(read: ContentReadOptions): Promise<ContentDocumentSummary[][] | undefined>
  exists(id: string, read: ContentReadOptions): Promise<boolean>
  documentsForId(id: string, read: ContentReadOptions): Promise<ContentDocumentSummary[]>
}

interface ParsedCandidate {
  data?: Record<string, unknown>
  body?: string
  issues?: ContentFieldIssue[] | undefined
  malformed?: true
  derivedFrom?: { path: string, digest: string } | undefined
}

export interface CollectionProbeDeps<TParsed extends ParsedCandidate> {
  index(opened: OpenedRevision, locale?: string): Promise<ContentDocumentSummary[]>
  kind: "documents" | "singleton"
  locales: readonly string[] | undefined
  localeOf(locale: unknown): string | undefined
  pathFor(id: unknown, locale?: string): string
  framed(options: ContentReadOptions): { id: string, path: string, document?: { data: Record<string, unknown>, body?: string } } | undefined
  frameDraft(target: { id: string, path: string, document?: { data: Record<string, unknown>, body?: string } }, withNodes?: boolean): Promise<ContentDocument | null>
  openFor(method: string, options: ContentReadOptions): Promise<OpenedRevision | undefined>
  parseEntry(opened: OpenedRevision, entry: { path: string, digest: string }): Promise<TParsed>
  listable(opened: OpenedRevision, parsed: TParsed): parsed is TParsed & { data: Record<string, unknown>, body: string }
  documentOf(id: string, entry: { path: string, digest: string }, parsed: TParsed & { data: Record<string, unknown>, body: string }, revision: WorkspaceRevision, updatedAt: string | null, locale?: string): ContentDocument
}

const collectionProbes = new WeakMap<AnyContentCollection, ContentCollectionProbe>()

/** Register a single-document probe for reference checks without `list()`, `updatedAt`, or Markdown AST parsing. */
export function registerCollectionProbe(collection: AnyContentCollection, probe: ContentCollectionProbe): void {
  collectionProbes.set(collection, probe)
}

export function collectionProbeOf(collection: AnyContentCollection): ContentCollectionProbe | undefined {
  return collectionProbes.get(collection)
}

const invalidIdCodes = new Set([
  "CONTENT_DOCUMENT_ID_INVALID",
  "CONTENT_SINGLETON_ID_MISMATCH",
  "CONTENT_DOCUMENT_OUTSIDE_COLLECTION",
])

function isInvalidIdError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false
  const code: unknown = Reflect.get(error, "code")
  return typeof code === "string" && invalidIdCodes.has(code)
}

export function createCollectionProbe<TParsed extends ParsedCandidate>(deps: CollectionProbeDeps<TParsed>): ContentCollectionProbe {
  return {
    async referenceIndexes(read) {
      if (deps.framed(read)) return
      const opened = await deps.openFor("list", read)
      if (!opened) return []
      return await Promise.all((deps.locales ?? [undefined]).map(locale => deps.index(opened, locale)))
    },
    async exists(id, readOptions) {
      const locale = deps.localeOf(readOptions.locale)
      let path: string
      try {
        path = deps.pathFor(id, locale)
      }
      catch (error) {
        if (isInvalidIdError(error)) return false
        throw error
      }
      const target = deps.framed(readOptions)
      if (target?.path === path) return (await deps.frameDraft(target, false)) !== null
      const opened = await deps.openFor("get", readOptions)
      if (!opened) return false
      const digest = opened.files.get(path)
      if (digest === undefined) return false
      const parsed = await deps.parseEntry(opened, { path, digest })
      return deps.listable(opened, parsed)
    },
    async documentsForId(id, readOptions) {
      const checkLocales = deps.kind === "documents" ? deps.locales ?? [undefined] : [undefined]
      const opened = await deps.openFor("list", readOptions)
      const found: ContentDocumentSummary[] = []
      for (const locale of checkLocales) {
        let path: string
        try {
          path = deps.pathFor(id, locale)
        }
        catch (error) {
          if (isInvalidIdError(error)) continue
          throw error
        }
        const localeOptions = locale === undefined ? readOptions : { ...readOptions, locale }
        const target = deps.framed(localeOptions)
        if (target?.path === path) {
          const draftDoc = await deps.frameDraft(target, false)
          if (draftDoc) {
            const { body: _body, ...summary } = draftDoc
            found.push(summary)
          }
          continue
        }
        if (!opened) continue
        const digest = opened.files.get(path)
        if (digest === undefined) continue
        const entry = { path, digest }
        const parsed = await deps.parseEntry(opened, entry)
        if (!deps.listable(opened, parsed)) continue
        const { body: _body, ...summary } = deps.documentOf(id, entry, parsed, opened.revision, null, locale)
        found.push(summary)
      }
      return found
    },
  }
}

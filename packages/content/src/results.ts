import type {
  ContentDocumentState,
  ContentDocumentStatus,
  ContentPublishedDocument,
  ContentRef,
} from "./collections-types.ts"
import type { ContentFieldIssue, ContentFormat, DocumentComponent } from "./documents.ts"
import type { ContentMergeConflict } from "./merge.ts"
import type { ContentMissingReference, ContentReference, ContentReferrer } from "./reference.ts"
import type { ContentSchedule } from "./schedules.ts"
import type { ContentSitemapEntry } from "./sitemap.ts"
import type { ContentTrashEntry } from "./trash.ts"
import type { ContentSourceHead } from "./source-heads.ts"
import type { ContentPreviewLinks } from "./ref-routes.ts"

/** Request limit for one document save or a batch of reviewed publish digests, including the RPC envelope. */
export const contentWriteRequestBytes: number = 1024 * 1024 + 64 * 1024

/** The results of the Content operations. */
export interface ContentDevCollection {
  name: string
  /** `documents` for `documents()`, `singleton` for `singleton()`. */
  kind: "documents" | "singleton"
  /** Display name, such as `Posts`. */
  label: string
  /** Collection glob, such as `posts/**\/*.md`, or the file of a singleton. */
  path: string
  format: ContentFormat
  /** Field names. */
  fields: string[]
  /** The string field that names a document, when there is one. */
  titleField?: string
  /** The document id of a singleton. */
  id?: string
  /** Documents on `draft` or `published`. */
  documents: number
  /** Document count per state. */
  states: Record<ContentDocumentState, number>
}

export interface ContentDevCollectionsResult {
  collections: ContentDevCollection[]
}

export interface ContentDevSchemaField {
  name: string
  /** The JSON Schema type, such as `string`, `string[]`, or `string | null`. `any` when the field has no type. */
  type: string
  required: boolean
  default?: unknown
  description?: string
  /** The collection that a `reference()` field names. */
  references?: string
}

export interface ContentDevSchemaResult {
  name: string
  label: string
  kind: "documents" | "singleton"
  path: string
  paths: string[]
  format: ContentFormat
  titleField?: string
  /** The order of lists when a call gives no `sort`. */
  sort?: { field: string, direction: "asc" | "desc" }
  /** The page URL pattern, such as `/blog/:id`. */
  url?: string
  locales?: string[]
  fields: ContentDevSchemaField[]
  /** Comark components for the Markdown body, keyed by tag. */
  components?: Readonly<Record<string, DocumentComponent>>
  /** The JSON Schema of the frontmatter. */
  schema: Record<string, unknown>
}

export interface ContentDevListItem {
  id: string
  /** The value of the title field, or the label of a singleton, or the id. */
  title: string
  state: ContentDocumentState
  /** When the document last changed on the ref read. */
  updatedAt: string | null
  /** How many field issues the draft has. Absent when it validates. */
  issues?: number
  url?: string | null
  /** Inside a tenant, in a collection with `tenants: "override"`: `base`, `override`, or `own`, as in `content.status`. */
  origin?: "base" | "override" | "own"
  /** The base document changed since the tenant's override started. `content.rebase` takes the change. */
  baseChanged?: true
}

export interface ContentDevListResult {
  collection: string
  ref: ContentRef
  items: ContentDevListItem[]
  total: number
  cursor?: string
}

export interface ContentDevShowResult {
  collection: string
  id: string
  path: string
  ref: ContentRef
  /** The stored file, frontmatter included. A template when `create` found no document. */
  text: string
  /** Digest of the stored file, or null for a template. */
  digest: string | null
  /** Field issues of the stored document. Absent when it validates. */
  issues?: ContentFieldIssue[]
  /** Comparison of draft and published, or null for a new document. */
  status: ContentDocumentStatus | null
  /** The targets of its `reference()` fields on `ref`. Present when the collection has `reference()` fields. */
  references?: ContentReference[]
  /** The documents whose `reference()` fields name it on `ref`. Present when a collection references this collection. */
  usedIn?: ContentReferrer[]
}

export interface ContentDevSaveResult {
  collection: string
  id: string
  path: string
  digest: string
  revision: string
  /** Field issues the draft was saved with. `publish` refuses the document until they are fixed. */
  issues?: ContentFieldIssue[]
}

/** A document that `content.remove` deleted from the draft. The next publish deletes it from the site. */
export interface ContentDevRemoveResult {
  collection: string
  id: string
  /** Inside a tenant, for a base document: the tenant hides it, and `content.revert` shows it again. */
  hidden?: true
}

/**
 * What `content.rebase` did: the merged document it saved to the draft, or the clashes it left, with nothing saved.
 * `base` is the digest of the base document that clashes: `content.save` takes it as `ifBaseDigest` to settle them.
 */
export type ContentDevRebaseResult = ContentDevSaveResult | { collection: string, id: string, base: string, conflicts: ContentMergeConflict[] }

/** The document at its new `id` on the draft, and the old id it moved `from`. */
export interface ContentDevRenameResult {
  collection: string
  id: string
  from: string
  path: string
  digest: string
  revision: string
}

export interface ContentDevStatusResult {
  documents: ContentDocumentStatus[]
  /** `reference()` values on `draft` whose target does not exist. Present when there is one. They do not block a publish. */
  warnings?: ContentMissingReference[]
}

/** One side of a diff: the raw stored file, frontmatter included. */
export interface ContentDevDiffSide {
  digest: string
  text: string
}

export interface ContentDevDiffResult {
  collection: string
  id: string
  path: string
  state: ContentDocumentState
  published: ContentDevDiffSide | null
  draft: ContentDevDiffSide | null
}

export interface ContentDevRevision {
  id: string
  ref: string
  parentId: string | null
  createdAt: Date
  message?: string
  metadata?: Record<string, unknown>
}

export interface ContentDevRevisionsResult {
  collection: string
  id: string
  ref: ContentRef
  revisions: ContentDevRevision[]
  cursor?: string
}

/** A document that a publish changes. A dry run adds the draft `digest` that the publish pins. */
export interface ContentDevPublishDocument extends ContentPublishedDocument {
  /** Draft digest, or null for a deletion. Present in dry runs. */
  digest?: string | null
  /** How many field issues the draft has. A publish refuses the document until it is 0. Present in dry runs. */
  issues?: number
  /** For a deletion: the documents on `draft` whose `reference()` fields still name it. Present in dry runs when there is one. */
  usedIn?: ContentReferrer[]
}

export interface ContentDevPublishResult {
  /** `true` when the request only listed the changes. */
  dryRun: boolean
  /** The new `published` revision, or null for a dry run or when nothing differed. */
  revision: ContentDevRevision | null
  documents: ContentDevPublishDocument[]
  /** With `publish: 'pr'`: the pull request that publishes the documents when it merges. */
  pullRequest?: { number: number, url: string }
  /** With `pullRequest` and `previews: true`: the signed `/pr/<number>/<path>` link of each document with a `url`. */
  previews?: Array<{ collection: string, id: string, locale?: string, url: string, expiresAt: string }>
  /** With `defineContent({ invalidate })`: the cache tags the publish dropped, and the ones it could not. */
  cache?: { dropped: string[], failed: string[], warning?: { code: "CONTENT_INVALIDATE_FAILED", message: string } }
}

/** `content.share`: the app link `<app URL>/_vitehub/site?kind=preview&…` of one document, which opens its draft for a person who may read it. */
export interface ContentDevShareResult {
  url: string
}

/** `content.render`: one page rendered in the app. `html` is the body, cut at 256 KiB, and `truncated` says so. */
export interface ContentDevRenderResult {
  ref: "draft" | "published"
  path: string
  status: number
  contentType: string | null
  location?: string
  html: string
  truncated: boolean
}

/** `content.trash`: the documents removed from the draft and not restored, sorted by path. */
export interface ContentDevTrashResult {
  entries: ContentTrashEntry[]
}

/** `content.purge`: the trash records that it dropped. Revisions keep the text. */
export interface ContentDevPurgeResult {
  purged: ContentTrashEntry[]
}

export interface ContentDevSchedulesResult {
  schedules: ContentSchedule[]
}

export interface ContentDevTenantsResult {
  tenants: string[]
}

export interface ContentDevUnscheduleResult {
  schedule: string
}

export interface ContentDevSitemapResult {
  entries: ContentSitemapEntry[]
}

/** `content.previews`: the preview links of the pages that a pull request adds or changes. Dates are ISO strings. */
export type ContentDevPreviewsResult = Omit<ContentPreviewLinks, "expiresAt"> & { expiresAt: string | null }

/** `content.head`: the head of one `github()` Source, or of each one when the input names none. */
export interface ContentDevHeadResult {
  heads: ContentSourceHead[]
}

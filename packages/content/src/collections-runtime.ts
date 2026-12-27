import { AsyncLocalStorage } from "node:async_hooks"
import { createMarkdownCache, createPreviewKey, createScopedMarkdownCache } from "./markdown-cache.ts"
import { randomUUID } from "node:crypto"
import { titleCase } from "./title-case.ts"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isPlainRecord } from "@vite-hub/internal/object"
import { createContentEvents, withBasePublishes, type ContentEvents } from "./publish-event.ts"
import { array, defineCollection } from "@vite-hub/source"
import { ViteHubError } from "@vite-hub/runtime"
import { isWorkspaceConflict, registerWorkspacePlugin, resolveWorkspaceStoreTarget, openWorkspaceFiles } from "@vite-hub/workspace/internal/files"
import { lineageDigest, readDerivedFrom } from "@vite-hub/workspace/lineage"

import {
  comarkJsonSchema,
  compileSingletonPath,
  contentDocumentUrl,
  contentUrlNeedsOnlyId,
  compileDocumentsPath,
  contentInvalid,
  contentInvalidDocuments,
  localeGlobs,
  normalizeFrontmatter,
  orderFrontmatter,
  parseDocumentFile,
  renderDocumentFile,
  validateFields,
  warnUntypedFields,
} from "./documents.ts"
import { coalesce, createComarkHistorySource, defaultRoute, defaultTitleField, derivedFromOf, draftBases, draftSynced, markdownCode, markdownFence, normalizeRoute, preloadUncachedPaths, publishMismatchError as mismatchError, pullRequestTitle, readPublishEntries, registerReferenceDocumentReader, resolveStatusEntries, singleFlight, textOf, translationLineagePaths, writeMetadata } from "./collections-helpers.ts"
import { assertRef, conflictRef, contentConflict, contentNotFound } from "./collections-errors.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { fieldsJsonSchema } from "./fields-schema.ts"
import { dropTags, publishedTags } from "./tags.ts"
import { prepareDocumentSave } from "./frontmatter.ts"
import { createCollectionHistory, publishedHistory } from "./collection-history.ts"
import { contentScheduleCancelled, contentScheduleKey, createContentSchedules } from "./schedules.ts"
import { createContentTrash } from "./trash.ts"
import { BoundedCache, memoize } from "./bounded-cache.ts"
import { baseOf, hideFile, openRead, overlayKey, overlayRevision, storedDocumentChanged, storedFiles, type ContentBaseReader, type ContentBaseRevision, type OpenedRevision } from "./overlay.ts"
import { isContentSeoField } from "./seo.ts"
import { contentLive, contentLiveRoom, contentLiveSession, contentTenantRoom } from "./live.ts"
import { mergeContentDocument, type ContentMergeConflict } from "./merge.ts"
import { contentLeaseHeld, contentLeasesHeld, createContentSessions } from "./sessions.ts"
import { publishBranchPrefix } from "./source-access.ts"
import { markPublishedRenames } from "./renames.ts"
import { createCollectionRevisions } from "./collection-revisions.ts"
import { createCollectionListing, referenceSummary } from "./collection-listing.ts"
import { createCollectionProbe, registerCollectionProbe } from "./collection-probe.ts"

import type { ArrayCollectionQuery, Collection, CollectionFacets } from "@vite-hub/source"
import type { WorkspaceRetainedHistory, WorkspaceRevision, WorkspaceRevisionView, WorkspaceWriteCommit, WorkspaceWriteInput } from "@vite-hub/workspace/internal/files"
import type { MarkdownDocument } from "comark"
import type { JsonSchema, Source as ComarkContentSource } from "comark-content"
import type {
  CompiledDocumentsPath,
  ContentInvalidDocument,
  ContentCollectionDefinition,
  ContentFieldIssue,
  ContentFields,
  ContentFieldsInput,
  ContentFieldsOutput,
  ContentFormat,
  DocumentComponent,
} from "./documents.ts"
import type { ContentDocumentSchedule, ContentSchedulesRuntime, ContentScheduledDocument } from "./schedules.ts"
import type { ContentSessions, SessionCollection } from "./sessions.ts"
import type { ContentPurgeTrashOptions, ContentTrashEntry } from "./trash.ts"
import type { ContentInvalidate, ContentPublishedDocument, ContentPublishMismatch, ContentPublishOptions, ContentPublishResult, ContentPullRequest, ContentRevision } from "./publish-types.ts"

export type * from "./publish-types.ts"

/** The history refs Content owns: every save commits to `draft`; `publish()` copies documents to `published`. */
export type ContentRef = "draft" | "published"

const maxCommitAttempts = 8
const maxUpdatedAtScan = 5_000
const lineageDigestPattern = /^sha256-[0-9a-f]{64}$/


/** One document read from a Content collection. */
export interface ContentDocument<TData = Record<string, unknown>> {
  collection: string
  /** Path below the collection folder without the extension, such as `hello` or `2026/hello`. */
  id: string
  /** Workspace path of the file, such as `posts/hello.md` or `settings.json`. */
  path: string
  /**
   * Validated fields: the frontmatter of a Markdown file, or the whole object of a JSON or YAML file. A draft with
   * `issues` holds the stored values as written, without validation.
   */
  data: TData
  /** Markdown body after the frontmatter. Always empty for JSON and YAML documents. */
  body: string
  /** SHA-256 of the file bytes. Pass it as `ifDigest` to save only over this version. */
  digest: string
  /** History revision the document was read from. */
  revision: string
  /**
   * The public URL path from the collection's `url`, such as `/blog/hello`. Absent when the collection has no `url`, and
   * null when it has no page for this document.
   */
  url?: string | null
  /**
   * When the document last changed on the ref it was read from: the `createdAt` of the newest revision on that ref
   * that added or changed its file. Null when the change is older than the 5,000 revisions Content scans.
   */
  updatedAt: string | null
  /**
   * Field issues of a draft saved while it was still in progress. Drafts accept invalid fields; `publish()` and
   * `schedule()` refuse the document with `CONTENT_INVALID` until they are fixed. Absent when the document validates.
   */
  issues?: ContentFieldIssue[]
  /** The locale of this version, in a collection with `locales`. With `fallback`, it is the source locale. */
  locale?: string
  /** Set when the requested locale has no translation of the document, so the read returned the source locale version. */
  fallback?: true
  /** The source version that this document was made from, such as the source locale version of a translation. */
  derivedFrom?: ContentDerivedFrom
  /**
   * The source locale version of this document on the revision that `get()` read, in a collection with `locales`: its
   * path and digest in the `sha256-` form that `derivedFrom` records. Pass `source.digest` as `sourceDigest` when you
   * save a translation made from this read. Absent when the source locale has no version, and on `list()` items.
   */
  source?: ContentDerivedFrom
  /**
   * The page of this document in each locale that has its own version, in the order of `locales`, so the source locale
   * comes first. `get()` sets it in a collection with `locales` and `url`. `contentHead()` turns it into `hreflang` links.
   */
  alternates?: ContentAlternate[]
  /**
   * The parsed Markdown of the file, as `content.get(path)` returns it, for `renderContentHtml()` or the Vue renderer.
   * `get()` sets it in a Markdown collection. Absent on `list()` items and in JSON and YAML collections.
   */
  nodes?: MarkdownDocument["nodes"]
}

/** The page of a document in one locale. */
export interface ContentAlternate {
  locale: string
  url: string
}

/**
 * Where a derived document, such as a translation, came from: the Workspace path of its source and the digest of the
 * source bytes then, `sha256-` and the hex SHA-256. It is the `derivedFrom` of `@vite-hub/workspace/lineage`.
 */
export interface ContentDerivedFrom {
  path: string
  digest: string
}

/**
 * How a translation compares with its source locale document on the draft:
 * - `current`: its `derivedFrom` names the source version on the draft.
 * - `stale`: the source changed since, or the translation has no `derivedFrom`, or its `derivedFrom` names a file other
 *   than the source locale file of the same id.
 * - `missing`: the locale has no translation of the document.
 */
export type ContentTranslationState = "current" | "stale" | "missing"

/** A listed document. `list()` leaves out the body; read it with `get()`. */
export type ContentDocumentSummary<TData = Record<string, unknown>> = Omit<ContentDocument<TData>, "body">

/** One stored file as written, without parsing or validation. `raw()` returns it even when the frontmatter no longer validates. */
export interface ContentRawDocument {
  collection: string
  id: string
  /** Workspace path of the file, such as `posts/hello.md` or `settings.json`. */
  path: string
  /** The file text, frontmatter included. */
  text: string
  /** SHA-256 of the file bytes, the same digest `get()`, `status()`, and `ifDigest` use. */
  digest: string
  /** History revision the file was read from. */
  revision: string
  /** The locale of the file, in a collection with `locales`. */
  locale?: string
}

export interface ContentReadOptions {
  /** `published` or `draft`. Defaults to `draft` inside a preview request and `published` otherwise. */
  ref?: ContentRef
  /** Read from one history revision instead of a ref head, for example one returned by `revisions()`. */
  revision?: string
  /** Restrict which document ids a historical read may follow across renames. */
  canReadDocument?: ContentRevisionsOptions["canReadDocument"]
  /**
   * The locale to read in a collection with `locales`. Defaults to the source locale. `get()` returns the source locale
   * version with `fallback: true` when the locale has no translation; `raw()` returns null.
   */
  locale?: string
  signal?: AbortSignal
}

type FilterValue = string | number | boolean | Date
type FieldName<TData> = Extract<keyof TData, string> | "id"

export interface ContentListOptions<TData = Record<string, unknown>> {
  /** `published` or `draft`. Defaults to `draft` inside a preview request and `published` otherwise. */
  ref?: ContentRef
  /**
   * List one history revision instead of a ref head, such as `revision` of an earlier page. A cursor stays valid on the
   * revision it came from after a publish.
   */
  revision?: string
  /**
   * Match field values case-insensitively. An array matches any of its values; array fields match when any element
   * matches. Dates match their ISO string. `empty` lists fields that must have no value.
   */
  filter?: { [K in FieldName<TData>]?: FilterValue | readonly FilterValue[] } & { empty?: ReadonlyArray<FieldName<TData>> }
  /** Case-insensitive substring over the collection's `search` fields. */
  search?: string
  sort?: { field: FieldName<TData>, direction?: "asc" | "desc" }
  /** Fields to count into `page.facets`. */
  facets?: ReadonlyArray<FieldName<TData>>
  /** Page size, default 50, at most 1000. */
  limit?: number
  /**
   * `nextCursor` from the previous page. A cursor from another revision or query is rejected as stale. Pass the page's
   * `revision` with it to keep reading that revision after a publish.
   */
  cursor?: string
  /**
   * The locale to list in a collection with `locales`. Defaults to the source locale. A document without a translation
   * in this locale is listed in the source locale with `fallback: true`.
   */
  locale?: string
  signal?: AbortSignal
}

export interface ContentPage<TData = Record<string, unknown>> {
  items: ContentDocumentSummary<TData>[]
  nextCursor: string | null
  /** Matching documents across every page. */
  total: number
  facets?: CollectionFacets
  /**
   * The history revision the page was read from, or null before the first save. Pass it to the next `list()` and to
   * `get()` to read one revision. In a preview frame, the framed draft document is not on this revision.
   */
  revision: string | null
}

export interface ContentSaveInput<TInput = Record<string, unknown>> {
  /**
   * Field values. They are validated, must survive a JSON round trip, and are stored in the file's format: YAML
   * frontmatter for Markdown, an indented JSON object, or a YAML mapping.
   */
  data: TInput
  /** Markdown body. Defaults to an empty body. JSON and YAML documents have no body and reject a non-empty one. */
  body?: string
}

export interface ContentWriteOptions {
  /** For restore, checks read access to the id that held the selected version. */
  canReadDocument?: ContentRevisionsOptions["canReadDocument"]
  /**
   * Expected digest of the document on the `draft` ref. `null` requires that it does not exist yet. A different
   * digest throws `WORKSPACE_CONFLICT`. Omit it to overwrite whatever the draft holds.
   */
  ifDigest?: string | null
  /**
   * Expected digest of the reviewed `published` document, or null for an absent document. On a forked store, this
   * explicitly replaces the document's publish base. Use it after merging a published change into your edit;
   * `ifDigest` still independently protects the draft. A moved published ref throws `WORKSPACE_CONFLICT`.
   */
  ifPublishedDigest?: string | null
  /**
   * Inside a tenant, in a collection with `tenants: "override"`: expected digest of the `published` base document. A
   * save records it as the base that the override contains, so the next `rebase()` starts from it. Use it after
   * resolving the conflicts of `rebase()`. A changed base document throws `WORKSPACE_CONFLICT`.
   */
  ifBaseDigest?: string
  /** Revision message. Defaults to a generated one such as `Save posts/hello`. */
  message?: string
  /** JSON-safe revision metadata, such as the author. The `content` key is reserved. */
  metadata?: Record<string, unknown>
  /**
   * The `content.sessions` token of the caller, such as the Console tab that saves. Its own edit lease does not block
   * the write, and the write renews it.
   */
  session?: string
  /**
   * `override` writes even while another session holds the edit lease. By default the write fails with
   * `CONTENT_LEASE_HELD`, naming the holder, while another session holds a live lease.
   */
  lease?: "override"
  /** The locale to write in a collection with `locales`. Defaults to the source locale. */
  locale?: string
  /**
   * The source locale version that a translation was made from: the `source.digest` of the `get()` you translated.
   * The save records it as `derivedFrom`, so the translation stays `stale` when the source changed after that read.
   * Without it, an existing translation keeps the `derivedFrom` it has, so a fix does not mark it current, and a new
   * translation records the source locale version on the draft at save time. Only a translation locale takes it.
   */
  sourceDigest?: string
}

/** Options of `rename()`. `message` defaults to `Rename posts/old to posts/new`. */
export type ContentRenameOptions = Pick<ContentWriteOptions, "ifDigest" | "lease" | "message" | "metadata" | "session">

/**
 * - `draft`: saved but never published.
 * - `published`: the draft and the published version match.
 * - `changed`: published, with unpublished draft changes.
 * - `deleted`: removed from the draft, still published until the next publish.
 */
export type ContentDocumentState = "draft" | "published" | "changed" | "deleted"

export interface ContentDocumentStatus {
  collection: string
  id: string
  /** The locale of the document, in a collection with `locales`. */
  locale?: string
  state: ContentDocumentState
  /** Digest on the `draft` ref, or null when the draft has no such document. Pass it to `publish({ expect })`. */
  draft: string | null
  /** Digest on the `published` ref, or null when it is not published. */
  published: string | null
  /** How many field issues the draft has. Absent when the draft validates. Publish refuses the document until it is 0. */
  issues?: number
  /**
   * The schedule from `content.schedule()` that publishes this document: its pending or overdue one, or else a failed
   * one. Absent when none names it.
   */
  schedule?: ContentDocumentSchedule
  /** The open pull request that publishes this document. The document reaches `published` when it merges. */
  pullRequest?: ContentPullRequest
  /**
   * Set when the draft and the published version both changed this document since the draft took it from published,
   * as when a Git commit edits a page that a CMS draft also edits. `publish()` refuses the document until a save with
   * `ifPublishedDigest` set to `published` records which version the draft builds on. Only Stores whose draft is a
   * branch of its own, such as the GitHub store, report it.
   */
  conflict?: {
    /** Digest of the version that the draft started from, or null when the draft added the document. */
    base: string | null
  }
  /**
   * How each other locale's translation compares with this source locale document on the draft, such as
   * `{ es: 'stale', fr: 'missing' }`. Only source locale documents that exist on the draft have it.
   */
  translations?: Record<string, ContentTranslationState>
  /** The id this draft document had before an unpublished `rename()`. The old id has `renamedTo`. */
  renamedFrom?: string
  /** The id that an unpublished `rename()` moved this deleted document to. */
  renamedTo?: string
  /**
   * Inside a tenant, in a collection with `tenants: "override"`: `base` for a base document the tenant reads as is,
   * `override` for one the tenant saved over, and `own` for one only the tenant has.
   */
  origin?: "base" | "override" | "own"
  /** Inside a tenant, in a collection with `tenants: "override"`: whether the tenant hides this base document. */
  hidden?: boolean
  /**
   * Inside a tenant, for a document the base content has: the base digest that the tenant's override or hide started
   * from, or the current one, and whether the base changed since. `rebase()` takes the change into an override.
   */
  base?: { digest: string, changed: boolean }
}

/** What `rebase()` did: the merged document it saved to the draft, or the clashes it left for the editor. */
export type ContentRebaseResult<TData = Record<string, unknown>> = { document: ContentDocument<TData> } | {
  conflicts: ContentMergeConflict[]
  /** Digest of the base document that clashes. Save the resolved override with it as `ifBaseDigest`. */
  base: string
}

export interface ContentStatusOptions {
  /** The locale to compare in a collection with `locales`. Defaults to the source locale. */
  locale?: string
  /** The version that `origin` and `base` describe. Defaults to the draft, or the published version of a document deleted on the draft. */
  ref?: "draft" | "published"
}

/** The document that an app path shows. */
export interface ContentResolved<TName extends string = string> {
  collection: TName
  id: string
  /** The locale of the page, in a collection with `locales`. Read the document with `get(id, { locale })`. */
  locale?: string
}

export interface ContentResolveOptions {
  /** The ref to look in. Defaults to what a read without `ref` uses: `published`, or `draft` in a preview request. */
  ref?: ContentRef
}

export interface ContentRevisionsOptions {
  /** Omit rename revisions and stop following a rename when this caller cannot read its other id. */
  canReadDocument?: (collection: string, id: string) => boolean | Promise<boolean>
  /** `draft` (default) for saves, or `published` for publishes. */
  ref?: ContentRef
  /** Revisions to return, default 20, at most 100. */
  limit?: number
  /** `cursor` from the previous call. */
  cursor?: string
  /** Internal upper bound for raw history entries inspected by this call. */
  scanLimit?: number
  /** The locale of the document, in a collection with `locales`. Defaults to the source locale. */
  locale?: string
}

export interface ContentRevisionsResult {
  revisions: ContentRevision[]
  /** Pass to the next call to continue. Absent when the history is exhausted. */
  cursor?: string
  /** Number of raw history entries inspected to produce this page. */
  scanned: number
}

interface ContentCollectionInfo {
  readonly name: string
  readonly label: string
  readonly titleField?: string
  readonly format: ContentFormat
  readonly fields: readonly string[]
  readonly schema: Record<string, unknown>
  readonly routable: boolean
  readonly urlPattern?: string
  readonly seo?: string
  readonly editing: { readonly lease: boolean }
  readonly locales?: readonly string[]
}

/** An editable collection of documents. It is also a read-only Collection over the `published` ref, or `draft` in a preview request. */
export interface ContentCollection<TFields extends ContentFields = ContentFields>
  extends ContentCollectionInfo, Collection<ContentDocumentSummary<ContentFieldsOutput<TFields>>, ArrayCollectionQuery<string>> {
  /** `documents` for a collection defined with `documents()`. */
  readonly kind: "documents"
  /** Name of one document, such as `Person`, when the definition sets `label: { singular, plural }`. */
  readonly singularLabel?: string
  /** The order of `list()` when a call gives no `sort`, from `sort` of the definition. */
  readonly sort?: { readonly field: string, readonly direction: "asc" | "desc" }
  /** The collection glob, such as `posts/**\/*.md`. A collection with several globs lists them, separated by a comma. */
  readonly path: string
  /** Every glob of the collection, in definition order. A collection with `locales` lists the globs of each locale, source locale first. */
  readonly paths: readonly string[]
  /** Comark components that bodies may use, keyed by tag. Editors offer them in their insert menu. */
  readonly components: Readonly<Record<string, DocumentComponent>>
  /** List documents with filters, search, sort, facets, and a total. Reads `published`, or `draft` in a preview request, unless `ref` says otherwise. */
  list(options?: ContentListOptions<ContentFieldsOutput<TFields>>): Promise<ContentPage<ContentFieldsOutput<TFields>>>
  /**
   * Read one document, or null when it does not exist. A draft or revision with invalid fields carries `issues`. On
   * `published`, or for a file that cannot be parsed, it throws `CONTENT_INVALID`.
   */
  get(id: string, options?: ContentReadOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>> | null>
  /** Read one stored file without parsing or validating it, or null when it does not exist. Use it to show and diff any version. */
  raw(id: string, options?: ContentReadOptions): Promise<ContentRawDocument | null>
  /**
   * Commit a document to the `draft` ref. Fields that fail validation are stored and returned as `issues`; data that
   * cannot be stored, such as a non-object or a body on a JSON document, throws `CONTENT_INVALID`.
   */
  save(id: string, input: ContentSaveInput<ContentFieldsInput<TFields>>, options?: ContentWriteOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  /**
   * Delete a document from the `draft` ref and list it in `trash()`. It stays published until the next publish. On
   * the GitHub store, which keeps no trash, it only deletes.
   */
  remove(id: string, options?: ContentWriteOptions): Promise<void>
  /**
   * Inside a tenant, in a collection with `tenants: "override"`: drop the tenant's override or hide of a base document
   * from the draft and return the base document. Throws `CONTENT_OVERRIDE_BASE_MISSING` when the base has no such document.
   */
  revert(id: string, options?: ContentWriteOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  /**
   * Inside a tenant, merge the base changes since an override started into it, fields one by one and a Markdown body
   * word by word, and save the result to the draft. Clashes are returned, and nothing is saved: resolve them with a
   * `save()` that has `ifBaseDigest`. Throws `CONTENT_OVERRIDE_BASE_MISSING` when the base has no such document.
   */
  rebase(id: string, options?: ContentWriteOptions): Promise<ContentRebaseResult<ContentFieldsOutput<TFields>>>
  /**
   * Move a document and its translations to another id in one `draft` revision. The published page keeps the old id
   * until the next publish. Throws `CONTENT_RENAME_TARGET_EXISTS` when the draft has `to`, and `CONTENT_RENAME_SCHEDULED`
   * while a schedule publishes `id`. `ifDigest` is the source locale draft digest.
   */
  rename(id: string, to: string, options?: ContentRenameOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  /** Save the version of a document from an earlier revision as the new draft. */
  restore(id: string, revision: string, options?: ContentWriteOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  /**
   * Save a document from the trash as the new draft, from the last draft revision that held it, and drop its trash
   * record. Throws `CONTENT_NOT_IN_TRASH` when `trash()` does not list it, which includes an id that was saved again,
   * and `WORKSPACE_CONFLICT` when the id is saved between the lookup and the restore.
   */
  restore(id: string, options?: ContentWriteOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  /** Documents of this collection removed from the draft and not restored, sorted by path. */
  trash(): Promise<ContentTrashEntry[]>
  /** Drop the trash records of a document, in every locale. Its revisions keep the text. Throws `CONTENT_NOT_IN_TRASH`. */
  purge(id: string): Promise<void>
  /** Compare one document on `draft` and `published`. Null when it exists on neither. */
  status(id: string, options?: ContentStatusOptions): Promise<ContentDocumentStatus | null>
  /**
   * Compare every document on `draft` and `published`, sorted by id. In a collection with `locales`, source locale
   * documents also report the state of each translation in `translations`.
   */
  status(options?: ContentStatusOptions): Promise<ContentDocumentStatus[]>
}

/**
 * One editable document at a fixed path, defined with `singleton()`, such as site settings. Every method works without
 * an id. Generic code may pass the document `id` like it does for a collection; any other id throws `CONTENT_SINGLETON_ID_MISMATCH`.
 * `list()` and the read-only Collection contract return at most this one document.
 */
export interface ContentSingleton<TFields extends ContentFields = ContentFields>
  extends ContentCollectionInfo, Collection<ContentDocumentSummary<ContentFieldsOutput<TFields>>, ArrayCollectionQuery<string>> {
  /** `singleton` for a singleton defined with `singleton()`. */
  readonly kind: "singleton"
  /** Comark components that the body may use, keyed by tag. Editors offer them in their insert menu. */
  readonly components: Readonly<Record<string, DocumentComponent>>
  /** The Workspace path of the file, such as `settings.json`. */
  readonly path: string
  /** The path of the file, as a list. */
  readonly paths: readonly string[]
  /** The document id: the file name without the extension, such as `settings`. */
  readonly id: string
  /** List the document when it exists on the ref, with the same options as a collection. */
  list(options?: ContentListOptions<ContentFieldsOutput<TFields>>): Promise<ContentPage<ContentFieldsOutput<TFields>>>
  /** Read the document, or null before its first save. Throws `CONTENT_INVALID` when it no longer validates. */
  get(options?: ContentReadOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>> | null>
  get(id: string, options?: ContentReadOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>> | null>
  /** Read the stored file without parsing or validating it, or null when it does not exist. */
  raw(options?: ContentReadOptions): Promise<ContentRawDocument | null>
  raw(id: string, options?: ContentReadOptions): Promise<ContentRawDocument | null>
  /** Validate and commit the document to the `draft` ref. The first save creates it. */
  save(input: ContentSaveInput<ContentFieldsInput<TFields>>, options?: ContentWriteOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  save(id: string, input: ContentSaveInput<ContentFieldsInput<TFields>>, options?: ContentWriteOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  /** Delete the document from the `draft` ref and list it in `trash()`. It stays published until the next publish. */
  remove(options?: ContentWriteOptions): Promise<void>
  remove(id: string, options?: ContentWriteOptions): Promise<void>
  /** Save the version from an earlier revision as the new draft. */
  restore(revision: string, options?: ContentWriteOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  restore(id: string, revision: string, options?: ContentWriteOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  /** Save the document from the trash as the new draft. Throws `CONTENT_NOT_IN_TRASH` when `trash()` does not list it. */
  restore(options?: ContentWriteOptions): Promise<ContentDocument<ContentFieldsOutput<TFields>>>
  /** The trash record of the document, when it is removed from the draft. */
  trash(): Promise<ContentTrashEntry[]>
  /** Drop the trash record of the document. Throws `CONTENT_NOT_IN_TRASH`. */
  purge(id?: string): Promise<void>
  /** Compare the document on `draft` and `published`. Null when it exists on neither. */
  status(id?: string, options?: Pick<ContentStatusOptions, "ref">): Promise<ContentDocumentStatus | null>
}

/** A collection or a singleton from `defineContent({ collections })`. Narrow it with `kind`. */
export type AnyContentCollection<TFields extends ContentFields = ContentFields> = ContentCollection<TFields> | ContentSingleton<TFields>

interface RefState {
  revision: WorkspaceRevision | null
  opened?: OpenedRevision
}

type ParsedText =
  | { data: Record<string, unknown>, body: string, issues?: undefined, malformed?: undefined, derivedFrom?: ContentDerivedFrom }
  | { data: Record<string, unknown>, body: string, issues: ContentFieldIssue[], malformed?: undefined, derivedFrom?: ContentDerivedFrom }
  | { data?: undefined, body?: undefined, issues: ContentFieldIssue[], malformed: true, derivedFrom?: undefined }

type IndexedDocument = ContentDocument<Record<string, unknown>>

interface CollectionEntry {
  path: string
  digest: string
}

/**
 * A Comark Source over one ref of a collection. `loadedRevision` is the head its last enumeration read, and
 * `loadedFiles` the digest of each document path it read then. `idFor` maps such a path to its document id.
 */
export type ContentHistorySource = ComarkContentSource & {
  readonly loadedRevision?: string | null
  readonly loadedFiles?: ReadonlyMap<string, string>
  idFor: (path: string) => string
}

export interface ContentCollectionsOptions {
  workspace: string
  /** The app set no `workspace`, so the Workspace comes from the default store that `@vite-hub/cms` adds. */
  defaultStore?: boolean
  collections: Record<string, ContentCollectionDefinition>
  seed?: Readonly<Record<string, string>>
  /** The ref that `get()` and `list()` read without `ref`: `draft` inside a preview request, otherwise `published`. */
  defaultRef?: () => ContentRef
  /**
   * The one document that the current preview frame request reads as a draft, and the version on screen that the
   * frame posted for it. `get()` and `list()` of its collection without `ref` or `revision` read it; the rest of the
   * request reads `defaultRef()`.
   */
  previewFrame?: () => { collection: string, id: string, document?: { data: Record<string, unknown>, body?: string } } | undefined
  /** `false` keeps one editor at a time even where live editing is installed. */
  live?: "auto" | false
  /** `pr` publishes through a pull request on a Store that has them. Defaults to `commit`. */
  publish?: "commit" | "pr"
  /**
   * The tenant whose Workspace partition holds the documents. A tenant runtime registers no Workspace plugin: the
   * runtime without a tenant validates the writes of every partition.
   */
  tenant?: string
  /** Drops cached entries by tag after a publish. */
  invalidate?: ContentInvalidate
  /** The base content that a tenant runtime reads in collections with `tenants: "override"`. */
  base?: ContentBaseReader
  /**
   * Parses a Markdown file with the app's Comark options, so `get()` returns `nodes`. Marked blocks include their source path.
   */
  parseMarkdown?: (collection: string, path: string, text: string, schema: JsonSchema, marked: boolean) => Promise<MarkdownDocument["nodes"]>
  markdownDependencies?: "sources" | "collections" | false
  assertMarkdownOpen?: () => void
}

export interface ContentCollectionsRuntime extends Omit<ContentSchedulesRuntime, "documentSchedules"> {
  readonly collections: ReadonlyMap<string, AnyContentCollection>
  collection(name: string): AnyContentCollection
  draftDigest(collection: string, id: string, sourceState?: string): Promise<string | null>
  documentDraftDigest(collection: string, id: string): Promise<string | null>
  indexedDocuments(collection: string, ref: ContentRef): Promise<{ revision: string | null, items: readonly IndexedDocument[] }>
  publish(options?: ContentPublishOptions): Promise<ContentPublishResult>
  /**
   * The document that an app path shows, such as `/blog/hello`, or null. Each `documents()` collection maps a document
   * to a path with its `url`; a document whose `url` is null does not resolve. A collection without `url` maps the id
   * after a slash, without a trailing `/index`. A pattern of `:id` alone reads no documents; a function or a pattern
   * with fields reads them once per revision. A query string, a hash, and a trailing slash are ignored. When two
   * collections give one path, the first collection defined wins.
   */
  resolve(path: string, options?: ContentResolveOptions): Promise<ContentResolved | null>
  supportsScheduling(): Promise<boolean>
  /** Removed documents of every collection that are not back on the draft. Throws `CONTENT_TRASH_UNSUPPORTED` on the GitHub store. */
  trash(): Promise<ContentTrashEntry[]>
  /** Drop the trash records of documents removed longer ago than `olderThan`, and return them. */
  purgeTrash(options: ContentPurgeTrashOptions): Promise<ContentTrashEntry[]>
  /** Revisions of one document. `id` may be omitted for a singleton. */
  revisions(collection: string, id: string | undefined, options?: ContentRevisionsOptions): Promise<ContentRevisionsResult>
  /** Content revisions of every collection on one ref, newest first. */
  history(options?: ContentRevisionsOptions): Promise<ContentRevisionsResult>
  /** A Comark Source over the `published` ref of one collection. `withRef("draft")` pins the draft. */
  comarkSource(name: string): ContentHistorySource
  readonly events: ContentEvents
  /**
   * The revision a Comark Source of `ref` reads: its head, or the `published` head for an empty draft. Null before any.
   * A tenant's names the merged revision of its own head and the base, which reads take as `revision`.
   */
  head(ref: ContentRef): Promise<string | null>
  /** A published document as `get()` reads it, without `nodes`: a Markdown copy needs the fields and the body only. */
  published(collection: string, id: string, locale?: string): Promise<IndexedDocument | null>
  /** The published documents of collections with `tenants: "override"`, for tenant runtimes. */
  readonly base: ContentBaseReader
  /** Whether the collection is defined with `tenants: "override"`, so a tenant reads base documents in it. */
  overrides(name: string): boolean
  /** Every document of one collection on a revision, with its text and its field issues, for `content.check()`. */
  checkDocuments(name: string, revision: string, canRead?: (id: string) => Promise<boolean>): Promise<Array<{ id: string, path: string, locale?: string, text: string, issues?: ContentFieldIssue[] }>>
  /** Presence and edit leases of documents, in the Database of the Workspace history. */
  readonly sessions: ContentSessions
  /** The tenants of the Workspace: its partitions that have a commit, and the deletion of one. */
  readonly partitions: { list(options?: { ref?: string }): Promise<string[]>, remove(partition: string): Promise<void> }
  /** Remove the Workspace validation plugin. */
  dispose(): void
}

const contentWrites = new AsyncLocalStorage<"publish" | "write">()

function isolated<T>(value: T): T {
  // SAFETY: Mapping an array through isolated() keeps the type of each item.
  if (Array.isArray(value)) return value.map(isolated) as T
  // SAFETY: Content values hold plain Dates, so the copy has the same type.
  if (value instanceof Date) return new Date(value) as T
  // SAFETY: The copy has the same keys, and isolated() keeps the type of each value.
  if (isPlainRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, isolated(item)])) as T
  return value
}

/** Create the document runtime for every collection and install validation on their Workspace paths. */
export function createContentCollections(options: ContentCollectionsOptions): ContentCollectionsRuntime {
  const workspaceName = options.workspace
  const defaultRef = options.defaultRef ?? (() => "published" as const)
  const previewKey = createPreviewKey(sha256, refState)
  const previewFrame = options.previewFrame ?? (() => undefined)
  const parseMarkdown = options.parseMarkdown
  const texts = new BoundedCache<string>(32 * 1024 * 1024, text => text.length * 2)
  const lineages = new BoundedCache<Promise<{ digest: string, derivedFrom?: ContentDerivedFrom }>>(10_000)
  const revisions = new BoundedCache<Promise<OpenedRevision>>(16)
  const revisionViews = new BoundedCache<Promise<WorkspaceRevisionView>>(16)
  const inflightHeads = new Map<string, Promise<WorkspaceRevision | null>>()
  const events = createContentEvents(options.tenant ?? null)
  const history = createCollectionHistory(options, isDocumentPath, {
    folders: documentFolders,
    publishing: commit => contentWrites.run("publish", commit),
    match: path => [...collections.values()].some(collection => collection.overridable && collection.compiled.match(path)),
    updated: async paths => await dropTags(options.invalidate, publishedTags(options.tenant ?? null, paths.flatMap((path) => {
      const collection = [...collections.values()].find(candidate => candidate.compiled.match(path))
      return collection ? [{ collection: collection.name, id: collection.idFor(path) }] : []
    }))),
  })

  /** The digest of a document's text, as the Store of the Workspace reports digests: SHA-256, or the Git blob sha on GitHub. */
  async function sha256(text: string): Promise<string> {
    const bytes = new TextEncoder().encode(text)
    const retained = await history()
    if (retained.digest) return await retained.digest(bytes)
    const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes)
    return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("")
  }

  /** Schedules and the trash are files on refs of their own, which the GitHub Store does not keep. */
  const supportsScheduling = singleFlight(async (): Promise<boolean> => {
    // SAFETY: Scheduling probes the configured Workspace name through openWorkspaceFiles; unknown names reject on resolve.
    const target = await resolveWorkspaceStoreTarget(openWorkspaceFiles(workspaceName as never, { mode: "write" }))
    return target?.provider !== "github"
  })

  async function requireScheduleStore(): Promise<void> {
    if (!await supportsScheduling()) {
      throw contentErrorDiagnostics.CONTENT_R0016({
        message: `[vitehub] schedule() needs the Blob + Database store, but Workspace ${JSON.stringify(workspaceName)} uses the GitHub store, which keeps no schedules. Publish with content.publish() instead.`,
      })
    }
  }

  function revisionView(id: string): Promise<WorkspaceRevisionView> {
    return memoize(revisionViews, id, async () => await (await history()).open(id))
  }

  /**
   * Only the document paths of collections: a repository root holds many other files that Content never reads. The
   * `schedules` ref holds files that are not documents, so schedules open every file.
   */
  async function openRevision(revision: WorkspaceRevision | string, scope: "documents" | "all" = "documents"): Promise<OpenedRevision> {
    const id = typeof revision === "string" ? revision : revision.id
    return await memoize(revisions, scope === "all" ? `all:${id}` : id, async () => {
      const view = await revisionView(id)
      const files = new Map<string, string>()
      const hidden = new Map<string, string>()
      const metadata = new Map<string, Record<string, unknown>>()
      const listed = scope === "all" ? [""] : documentFolders()
      await Promise.all((await Promise.all(listed.map(folder => view.list(folder, { recursive: true })))).flat().map(async (entry) => {
        if (entry.type !== "file" || (scope === "documents" && !isDocumentPath(entry.path))) return
        if (entry.metadata) metadata.set(entry.path, entry.metadata)
        const target = entry.metadata?.hidden === true ? hidden : files
        target.set(entry.path, entry.digest ?? await sha256(await view.readFile(entry.path)))
      }))
      return { revision: view.revision, key: view.revision.id, view, files, ...(hidden.size ? { hidden } : {}), ...(metadata.size ? { metadata } : {}) }
    })
  }

  const overlays = new BoundedCache<OpenedRevision>(16)

  async function refState(ref: ContentRef): Promise<RefState> {
    const retained = await history()
    const [head, base] = await Promise.all([
      coalesce(inflightHeads, ref, async () => await retained.head({ ref }) ?? (ref === "draft" ? await retained.head({ ref: "published" }) : null)),
      options.base?.published(),
    ])
    const own = head ? await openRevision(head) : undefined
    if (!base) return head ? { revision: head, opened: own } : { revision: null }
    const key = overlayKey(own?.key, base)
    let opened = overlays.get(key)
    if (!opened) {
      opened = overlayRevision(own, base)
      overlays.set(key, opened)
    }
    return { revision: head, opened }
  }

  const baseFiles = new BoundedCache<ContentBaseRevision>(4)
  const overriding = () => [...collections.values()].filter(collection => collection.overridable)
  function baseSnapshot(opened: OpenedRevision): ContentBaseRevision {
    const cached = baseFiles.get(opened.key)
    if (cached) return cached
    const files = new Map([...opened.files].filter(([path]) => overriding().some(collection => collection.compiled.match(path))))
    const snapshot = { revision: opened.revision, view: opened.view, files, updatedAt: (paths: readonly string[]) => updatedAtOf(opened, paths) }
    baseFiles.set(opened.key, snapshot)
    return snapshot
  }
  const base: ContentBaseReader = {
    async published() {
      const { opened } = overriding().length ? await refState("published") : {}
      return opened && baseSnapshot(opened)
    },
    async revision(id) {
      const cached = baseFiles.get(id)
      if (cached) return cached
      for await (const revision of publishedHistory(await history())) {
        if (revision.id === id) return baseSnapshot(await openRevision(revision))
      }
      throw contentErrorDiagnostics.CONTENT_BASE_REVISION_UNKNOWN()
    },
    onPublish: listener => overriding().length ? events.onChange("published", listener) : () => {},
    async text(path, digest) {
      for await (const revision of publishedHistory(await history(), path)) {
        const opened = await openRevision(revision)
        if (opened.files.get(path) === digest) return await readText(opened, path)
      }
    },
  }

  /**
   * Read the files of `paths` that no cache holds yet in one go, where the Store can. On GitHub that is one archive of the
   * commit instead of a request per document.
   */
  async function preload(opened: OpenedRevision, paths: readonly string[]): Promise<void> {
    await preloadUncachedPaths(opened, paths, (_path, digest) => texts.get(digest) !== undefined)
  }

  async function readText(opened: OpenedRevision, path: string): Promise<string> {
    const digest = opened.files.get(path)
    if (digest === undefined) throw contentErrorDiagnostics.CONTENT_R0004({ message: `[vitehub] Content could not find ${JSON.stringify(path)}.` })
    const cached = texts.get(digest)
    if (cached !== undefined) return cached
    const text = await opened.view.readFile(path)
    texts.set(digest, text)
    return text
  }

  /** The lineage digest of a file, and the `derivedFrom` it records, from its exact bytes as `workspace.stale` reads them. */
  async function lineageOf(opened: OpenedRevision, path: string): Promise<{ digest: string, derivedFrom?: ContentDerivedFrom }> {
    const digest = opened.files.get(path)
    if (digest === undefined) throw contentErrorDiagnostics.CONTENT_R0004({ message: `[vitehub] Content could not find ${JSON.stringify(path)}.` })
    return await memoize(lineages, `${path}\0${digest}`, async () => {
      const bytes = await opened.view.readFile(path, { encoding: "binary" })
      const derivedFrom = readDerivedFrom(path, bytes)
      return derivedFrom ? { digest: lineageDigest(bytes), derivedFrom } : { digest: lineageDigest(bytes) }
    })
  }

  /** The `updatedAt` of document paths, by revision id. Each walk adds the paths it resolved. */
  const updatedAtKnown = new BoundedCache<Map<string, string | null>>(16)

  /** The folders that hold documents: the folder of each glob, without a folder inside another. "" is the Workspace root. */
  function documentFolders(): string[] {
    const folders = [...new Set([...collections.values()].flatMap(collection => collection.compiled.bases.map(base => base.replace(/\/$/, ""))))]
    if (folders.includes("")) return [""]
    return folders.filter(folder => !folders.some(other => other !== folder && folder.startsWith(`${other}/`)))
  }

  function isDocumentPath(path: string): boolean {
    return documentFormat(path) !== undefined
  }

  /** The format of the collection that holds `path`, or undefined for a file of no collection. */
  function documentFormat(path: string): ContentFormat | undefined {
    for (const collection of collections.values()) {
      if (collection.compiled.match(path)) return collection.compiled.format
    }
  }

  /** Paths a Content commit changed, from its `metadata.content.documents`. Undefined for other commits and seeds. */
  function contentCommitPaths(revision: WorkspaceRevision): Set<string> | undefined {
    const content: unknown = revision.metadata?.content
    const documents: unknown = content !== null && Object(content) === content ? Reflect.get(Object(content), "documents") : undefined
    if (!Array.isArray(documents)) return
    const paths = new Set<string>()
    for (const document of documents) {
      const collection = collections.get(String(Reflect.get(Object(document), "collection")))
      const id: unknown = Reflect.get(Object(document), "id")
      if (!collection || String(id) !== id) return
      try {
        paths.add(collection.pathFor(id, Reflect.get(Object(document), "locale")))
      }
      catch {
        return
      }
    }
    return paths
  }

  /**
   * When each of `paths` last changed on the ref of a revision. Walks the ref backwards: Content commits name the
   * documents they changed, and any other commit is compared with its parent. A revision whose answer for a path is
   * already known ends the walk for that path. Only the asked paths cost a walk, so reading one document does not compare
   * the history of every document. Use proven `lastChanged()` results when available. Walk first parents directly for
   * unresolved GitHub paths, since a GitHub history page can also contain side commits.
   */
  async function updatedAtOf(opened: OpenedRevision, paths: Iterable<string>): Promise<ReadonlyMap<string, string | null>> {
    if (opened.overlay) {
      const { own, base } = opened.overlay
      const asked = [...paths]
      const [mine, theirs] = await Promise.all([
        own ? updatedAtOf(own, asked.filter(path => own.files.has(path))) : new Map<string, string | null>(),
        base.updatedAt(asked.filter(path => !own?.files.has(path))),
      ])
      return new Map([...theirs, ...mine])
    }
    const id = opened.revision.id
    const known = updatedAtKnown.get(id) ?? new Map<string, string | null>()
    updatedAtKnown.set(id, known)
    const asked = [...new Set(paths)]
    const pending = new Map<string, string>()
    for (const path of asked) {
      const digest = opened.files.get(path)
      if (known.has(path)) continue
      if (digest === undefined) known.set(path, null)
      else pending.set(path, digest)
    }
    if (pending.size && opened.view.lastChanged) {
      const changes = await opened.view.lastChanged([...pending.keys()]).catch(() => undefined)
      for (const [path, change] of changes ?? []) {
        if (pending.delete(path)) known.set(path, change?.createdAt.toISOString() ?? null)
      }
    }
    const retained = pending.size ? await history() : undefined
    const ref = opened.revision.ref
    let queue: WorkspaceRevision[] = [opened.revision]
    let cursor: string | undefined = opened.revision.id
    let parentId: string | null = null
    let scanned = 0
    while (retained && pending.size && scanned < maxUpdatedAtScan) {
      if (!queue.length) {
        if (opened.view.lastChanged) {
          if (!parentId) break
          queue = [(await openRevision(parentId)).revision]
        }
        else {
          if (!cursor) break
          const page = await retained.list({ ref, cursor, limit: 100 })
          queue = page.revisions
          cursor = page.cursor
          if (!queue.length) break
        }
      }
      const revision = queue.shift()!
      parentId = revision.parentId
      scanned++
      const earlier = revision.id === id ? undefined : updatedAtKnown.get(revision.id)
      if (earlier) {
        for (const path of pending.keys()) {
          if (!earlier.has(path)) continue
          known.set(path, earlier.get(path) ?? null)
          pending.delete(path)
        }
        if (!pending.size) break
      }
      const touched = contentCommitPaths(revision)
      if (touched) {
        for (const path of touched) {
          if (pending.delete(path)) known.set(path, revision.createdAt.toISOString())
        }
        continue
      }
      const parent = revision.parentId ? await openRevision(revision.parentId) : undefined
      for (const [path, digest] of pending) {
        if (parent?.files.get(path) === digest) continue
        known.set(path, revision.createdAt.toISOString())
        pending.delete(path)
      }
    }
    for (const path of pending.keys()) known.set(path, null)
    return new Map(asked.map(path => [path, known.get(path) ?? null]))
  }

  /** Recover tracking through ordinary Git/Workspace commits; missing metadata never permits an unguarded publish. */
  async function trackedDraftBases(head: WorkspaceRevision | null, published: OpenedRevision | undefined, target?: string): Promise<Record<string, string | null>> {
    if (!head) return {}
    const intervening: Array<{ current: OpenedRevision, parent: OpenedRevision }> = []
    let revision = head
    for (let scanned = 0; scanned < 100; scanned++) {
      const bases = draftBases(revision, target) ?? (revision.id === published?.revision.id ? {} : undefined)
      if (bases) {
        for (const { current, parent } of intervening.reverse()) {
          for (const path of target === undefined ? new Set([...current.files.keys(), ...parent.files.keys()]) : [target]) {
            const before = parent.files.get(path) ?? null
            if ((current.files.get(path) ?? null) === before) continue
            if (!Object.hasOwn(bases, path) || before === (published?.files.get(path) ?? null)) bases[path] = before
          }
        }
        return await withoutPublishedBases(bases, head, published)
      }
      if (!revision.parentId) break
      const current = await openRevision(revision)
      const parent = await openRevision(revision.parentId)
      intervening.push({ current, parent })
      revision = parent.revision
    }
    throw contentConflict("[vitehub] Content cannot establish the draft's published bases from its recent history. Preserve the draft edits, recreate the draft from published, and reapply the edits through Content before publishing.", { ref: "draft", revision: head.id })
  }

  /** A publish receipt resolves only documents that have not changed on draft since that publish's source revision. */
  async function withoutPublishedBases(bases: Record<string, string | null>, head: WorkspaceRevision, published: OpenedRevision | undefined): Promise<Record<string, string | null>> {
    if (!Object.keys(bases).length || !published) return bases
    const receipts = new Map<string, Set<string>>()
    const retained = await history()
    for (const path of Object.keys(bases)) {
      if ((published.files.get(path) ?? null) === bases[path]) continue
      const remember = (revision: WorkspaceRevision) => {
        const metadata = Object(revision.metadata?.content)
        const source: unknown = Reflect.get(metadata, "draft")
        if (Reflect.get(metadata, "action") !== "publish" || typeof source !== "string" || !contentCommitPaths(revision)?.has(path)) return
        const paths = receipts.get(source) ?? new Set<string>()
        paths.add(path)
        receipts.set(source, paths)
      }
      remember(published.revision)
      let cursor: string | undefined = published.revision.id
      do {
        const page = await retained.list({ ref: "published", path, cursor, limit: 100 })
        for (const revision of page.revisions) remember(revision)
        cursor = page.cursor
      } while (cursor)
    }
    if (!receipts.size) return bases
    const changed = new Set<string>()
    let current: OpenedRevision | undefined = await openRevision(head)
    while (current) {
      for (const path of receipts.get(current.revision.id) ?? []) {
        if (!changed.has(path)) delete bases[path]
      }
      receipts.delete(current.revision.id)
      if (!receipts.size || !Object.keys(bases).length) break
      const parent: OpenedRevision | undefined = current.revision.parentId ? await openRevision(current.revision.parentId) : undefined
      for (const path of Object.keys(bases)) {
        if (current.files.get(path) !== parent?.files.get(path)) changed.add(path)
      }
      current = parent
    }
    return bases
  }

  /** Carry unresolved bases forward, unless this write explicitly acknowledges a reviewed published digest. */
  async function nextBases(
    published: OpenedRevision | undefined,
    draftHead: WorkspaceRevision | null,
    opened: OpenedRevision | undefined,
    touched: Record<string, string | null>,
    reviewed: string | null | undefined,
  ): Promise<{ bases: Record<string, string | null>, synced?: string }> {
    const next: Record<string, string | null> = {}
    for (const [carried, base] of Object.entries(await trackedDraftBases(draftHead, published))) {
      if ((opened?.files.get(carried) ?? null) !== (published?.files.get(carried) ?? null)) next[carried] = base
    }
    for (const [path, current] of Object.entries(touched)) {
      if (reviewed !== undefined) next[path] = reviewed
      else if (!Object.hasOwn(next, path)) next[path] = current
    }
    const synced = draftHead ? draftSynced(draftHead) : opened?.revision.id
    return { bases: next, ...(synced ? { synced } : {}) }
  }

  /** The draft and published heads that the last sync found merged, and the pair it found conflicting. An unchanged pair costs no request. */
  let mergedKey: string | undefined
  let conflictKey: string | undefined

  /** Follow draft history across syncs that preserve this document, stopping at its imported published baseline. */
  async function draftHeld(path: string, digest: string | null | undefined, head: WorkspaceRevision): Promise<boolean> {
    const retained = await history()
    let revision: WorkspaceRevision | undefined = head
    let boundary: string | undefined
    let matched = false
    while (revision) {
      boundary ??= draftSynced(revision)
      if (revision.id === boundary) return matched
      const opened = await openRevision(revision)
      if ((opened.files.get(path) ?? null) === (digest ?? null)) matched = true
      const content = revision.metadata?.content
      if (content && typeof content === "object" && "action" in content && content.action === "sync") {
        const parent: OpenedRevision | undefined = revision.parentId ? await openRevision(revision.parentId) : undefined
        if (!parent || parent.files.get(path) !== opened.files.get(path)) return matched
        boundary = undefined
        revision = parent.revision
        continue
      }
      if (boundary && matched) return true
      revision = revision.parentId ? (await retained.open(revision.parentId)).revision : undefined
    }
    return false
  }

  let warnedSync = false

  /**
   * Bring `published` into the draft when it moved since the draft last merged it, with the Merges API of the Store.
   * Documents the draft did not change arrive as they are. Where both sides changed a document, the Store keeps the
   * draft's version and reports it: if `published` holds a version that the draft once had (the draft's own publish,
   * merged or squashed), the draft's newer text simply wins; otherwise the document keeps its old base, so publish()
   * names it as changed on both sides. Other documents keep syncing. A failed merge (permissions, a missing branch, rate
   * limits) skips the sync and warns once. It never fails the write or the publish.
   */
  async function syncDraft(): Promise<void> {
    const retained = await history()
    const publishedRef = await retained.forksFrom?.("draft")
    const merge = retained.merge
    if (publishedRef === undefined || !merge) return
    try {
      const [draftHead, publishedHead] = await Promise.all([retained.head({ ref: "draft" }), retained.head({ ref: publishedRef })])
      if (!draftHead || !publishedHead || draftSynced(draftHead) === publishedHead.id) return
      const key = `${draftHead.id}:${publishedHead.id}`
      if (mergedKey === key || conflictKey === key) return
      const synced = draftSynced(draftHead)
      const [published, previous] = await Promise.all([openRevision(publishedHead), synced ? openRevision(synced) : undefined])
      const carried = await trackedDraftBases(draftHead, published)
      const bases: Record<string, string | null> = {}
      for (const [path, base] of Object.entries(carried)) {
        const digest = published.files.get(path) ?? null
        bases[path] = previous && (previous.files.get(path) ?? null) === digest ? base : digest
      }
      const content = { action: "sync", synced: publishedHead.id }
      try {
        const revision = await contentWrites.run("write", () => merge({
          from: publishedRef,
          into: "draft",
          message: "Bring published content into the draft",
          metadata: { content: { ...content, bases } },
          onConflict: async (conflicts, { read }) => {
            const left: string[] = []
            const merged: Record<string, string> = {}
            for (const { path, ours, theirs } of conflicts) {
              const format = documentFormat(path)
              if (format === undefined || !Object.hasOwn(carried, path)) continue
              if (await draftHeld(path, theirs, draftHead)) {
                bases[path] = theirs
                continue
              }
              const base = carried[path] ?? null
              if (base !== null && ours !== null && theirs !== null) {
                const [baseText, oursText, theirsText] = await Promise.all([base, ours, theirs].map(async digest => new TextDecoder().decode(await read(digest))))
                const result = mergeContentDocument(baseText!, oursText!, theirsText!, format)
                if ("text" in result) {
                  merged[path] = result.text
                  bases[path] = theirs
                  continue
                }
              }
              bases[path] = carried[path] ?? null
              left.push(path)
            }
            const paths = Object.keys(merged)
            return {
              metadata: { content: { ...content, bases, ...(paths.length ? { merged: paths } : {}), ...(left.length ? { conflicts: left } : {}) } },
              ...(paths.length ? { files: merged } : {}),
            }
          },
        }))
        if (revision && revision.id !== draftHead.id) events.notify("draft", revision.id)
      }
      catch (error) {
        if (!isWorkspaceConflict(error)) throw error
        conflictKey = key
        return
      }
      mergedKey = key
    }
    catch (error) {
      if (!warnedSync) {
        warnedSync = true
        console.warn(`[vitehub] Content could not bring ${JSON.stringify(publishedRef)} into the draft of Workspace ${JSON.stringify(workspaceName)}; writes go on without it: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /**
   * The documents that an open publish pull request would change, by path, with the pull request. The Store finds the
   * publish branches and their open pull requests; the documents are the ones whose bytes differ between the branch and
   * the merge base with the published branch. A document is pending until `published` has the bytes of the branch.
   */
  const loadPendingPublishes = singleFlight(async (): Promise<Map<string, ContentPullRequest>> => {
    const pending = new Map<string, ContentPullRequest>()
    if (options.publish !== "pr") return pending
    const retained = await history()
    if (!retained.pullRequests) return pending
    const requests = await retained.pullRequests({ headPrefix: publishBranchPrefix })
    if (!requests.length) return pending
    const published = (await refState("published")).opened?.files
    for (const request of requests) {
      if (request.base !== "published") continue
      const head = await retained.head({ ref: request.head })
      const base = request.mergeBase ?? head?.parentId
      if (!head || !base) continue
      const [branch, parent] = await Promise.all([openRevision(head), openRevision(base)])
      for (const path of new Set([...branch.files.keys(), ...parent.files.keys()])) {
        const bytes = branch.files.get(path) ?? null
        if (pending.has(path) || bytes === (parent.files.get(path) ?? null) || bytes === (published?.get(path) ?? null)) continue
        pending.set(path, { number: request.number, url: request.url })
      }
    }
    return pending
  })

  async function pendingPublishes(): Promise<Map<string, ContentPullRequest>> {
    if (options.publish !== "pr") return new Map()
    await history()
    return await loadPendingPublishes()
  }

  const loadDocumentSchedulesMap = singleFlight(async (): Promise<ReadonlyMap<string, ContentDocumentSchedule>> =>
    await supportsScheduling() ? await schedules.documentSchedules() : new Map<string, ContentDocumentSchedule>(),
  )

  async function documentSchedulesMap(): Promise<ReadonlyMap<string, ContentDocumentSchedule>> {
    await history()
    return await loadDocumentSchedulesMap()
  }

  async function seedDraft(retained: WorkspaceRetainedHistory): Promise<void> {
    const published = await retained.head({ ref: "published" })
    if (!published) return
    const view = await retained.open(published.id)
    const paths = (await view.list("", { recursive: true })).filter(entry => entry.type === "file").map(entry => entry.path)
    if (paths.length) await view.preload?.(paths)
    const files = Object.fromEntries(await mapWithLimit(paths, 8, async path => [path, await view.readFile(path, { encoding: "binary" })] as const))
    try {
      await contentWrites.run("write", () => retained.commit({ ref: "draft", ifHead: null, files, message: "Start the draft from published content", metadata: { content: { action: "seed", from: published.id } } }))
    }
    catch (error) {
      if (!isWorkspaceConflict(error)) throw error
    }
  }

  const collections = new Map<string, CollectionRuntime>()
  let mutationTail = Promise.resolve()
  async function acquireMutation(): Promise<() => void> {
    let release!: () => void
    const turn = new Promise<void>(resolve => { release = resolve })
    const previous = mutationTail
    mutationTail = previous.then(() => turn)
    await previous
    return release
  }

  /** One lease check per Workspace commit, for all of its documents, so the error names every held one. */
  const commitLeaseChecks = new WeakMap<WorkspaceWriteCommit, Promise<void>>()

  /**
   * A Workspace commit to the draft from outside Content, such as `vitehub push` or an Agent, fails while another
   * session holds the edit lease of a document that it writes. Content's own writes checked the lease of their caller.
   * `lease: "override"` in the revision metadata writes anyway.
   */
  async function assertNoHeldLeases(input: WorkspaceWriteInput): Promise<void> {
    const commit = input.commit
    if (input.ref !== "draft" || !commit || contentWrites.getStore() || commit.metadata.lease === "override") return
    let check = commitLeaseChecks.get(commit)
    if (!check) {
      check = heldLeases(commit.paths, input.partition)
      commitLeaseChecks.set(commit, check)
    }
    await check
  }

  async function heldLeases(paths: readonly string[], partition: string | undefined): Promise<void> {
    const documents = paths.flatMap((path) => {
      const collection = [...collections.values()].find(candidate => candidate.sessionCollection.lease && candidate.compiled.match(path))
      return collection ? [{ collection, id: collection.idFor(path) }] : []
    })
    const holders = await mapWithLimit(documents, 8, async ({ collection, id }) => {
      const holder = await sessionsOf(partition).holder(collection.sessionCollection, id, undefined)
      return holder ? [{ collection: collection.name, id, holder }] : []
    })
    const [first, ...rest] = holders.flat()
    if (first) throw contentLeasesHeld([first, ...rest])
  }

  const plugin = options.tenant !== undefined ? () => {} : registerWorkspacePlugin(workspaceName, {
    id: "vitehub.content",
    get rules() {
      return Object.fromEntries(Object.values(options.collections).flatMap(definition => definition.paths.map(path => [path, { write: true }] as const)))
    },
    hooks: {
      "write:validate": async (input) => {
        const path = input.path.replace(/^\/+/, "")
        for (const collection of collections.values()) {
          if (!collection.compiled.match(path)) continue
          const id = collection.idFor(path)
          await assertNoHeldLeases(input)
          if (input.operation === "rm") {
            if (input.ref === "published" && contentWrites.getStore() !== "publish") {
              throw contentErrorDiagnostics.CONTENT_R0013({
                message: `[vitehub] Content document ${JSON.stringify(`${collection.name}/${id}`)} leaves the published site only through content.publish(). Remove it from the draft with remove(), then publish the deletion.`,
              })
            }
            return
          }
          if (input.operation === "mkdir") {
            throw contentInvalid(collection.name, id, path, [{ message: `${path} is a document path of collection ${JSON.stringify(collection.name)}. A directory cannot take its place.`, path: [] }])
          }
          const text = textOf(input.content)
          if (text === undefined) {
            throw contentInvalid(collection.name, id, path, [{ message: input.content === undefined ? "The write has no file content." : "The file is not UTF-8 text. Content documents are Markdown, JSON, or YAML text.", path: [] }])
          }
          if (collection.overridable && input.partition !== undefined && input.metadata?.hidden === true && text === "") return
          const parsed = await collection.parseText(text)
          if (parsed.issues && (parsed.malformed || input.ref !== "draft")) throw contentInvalid(collection.name, collection.idFor(path), path, parsed.issues)
        }
      },
    },
  })

  type CollectionRuntime = ReturnType<typeof createCollection>

  function createCollection(name: string, definition: ContentCollectionDefinition) {
    const single = definition.kind === "singleton" ? compileSingletonPath(definition.path) : undefined
    const compiled: CompiledDocumentsPath = single ?? compileDocumentsPath(definition.paths)
    const locales = definition.kind === "documents" ? definition.locales : undefined
    const sourceLocale = locales?.[0]
    const localeCompiled = new Map((locales ?? []).map(locale => [locale, compileDocumentsPath(localeGlobs(definition.kind === "documents" ? definition.localePaths ?? [] : [], locale))]))
    const format = compiled.format
    const fieldNames = new Set(Object.keys(definition.fields))
    const overridable = definition.kind === "documents" && definition.tenants === "override"
    const schema = fieldsJsonSchema(definition.fields)
    warnUntypedFields(name, schema)
    const comarkSchema: JsonSchema = comarkJsonSchema(schema)
    const parsedTexts = new BoundedCache<Promise<ParsedText>>(10_000)
    const parsedNodes = options.markdownDependencies === "sources" ? createScopedMarkdownCache() : createMarkdownCache()
    const sessionCollection: SessionCollection = {
      name,
      lease: definition.editing.lease,
      documentId: (id) => {
        const documentId = id ?? single?.id
        pathFor(documentId)
        // SAFETY: pathFor() accepts only nonempty string ids.
        return documentId as string
      },
    }
    const indexes = new BoundedCache<Promise<IndexedDocument[]>>(4 * (locales?.length ?? 1))
    const searchFields = ((definition.kind === "documents" ? definition.search : undefined) ?? [
      ...Object.keys(definition.fields).filter((field) => {
        const type = Reflect.get(Object(Reflect.get(Object(schema.properties), field)), "type")
        return type === "string" || (Array.isArray(type) && type.includes("string")) || type === undefined
      }),
      ...(format === "markdown" ? ["body"] : []),
    ]).map(fieldPath)

    function fieldPath(field: string): string {
      return fieldNames.has(field) ? `data.${field}` : field
    }

    /**
     * The locale a read or write takes: the source locale when omitted, and undefined in a collection without locales.
     * An unknown locale throws `CONTENT_LOCALE_UNKNOWN`.
     */
    function localeOf(locale: unknown): string | undefined {
      if (!locales) {
        if (locale === undefined) return
        throw contentErrorDiagnostics.CONTENT_LOCALE_UNKNOWN({ collection: name, locale, locales: undefined })
      }
      if (locale === undefined) return sourceLocale
      if (String(locale) !== locale || !locales.includes(locale)) {
        throw contentErrorDiagnostics.CONTENT_LOCALE_UNKNOWN({ collection: name, locale, locales })
      }
      return locale
    }

    /** The compiled globs of one locale, or of the whole collection without locales. */
    function compiledFor(locale: string | undefined): CompiledDocumentsPath {
      return locale === undefined ? compiled : localeCompiled.get(locale) ?? compiled
    }

    /** The `locale` key of a read result, revision metadata, or status, in a collection with locales. */
    function localeKey(locale: string | undefined): { locale?: string } {
      return locale === undefined ? {} : { locale }
    }

    function idFor(path: string): string {
      const own = [...localeCompiled.values()].find(entry => entry.match(path)) ?? compiled
      return path.slice(own.base.length, path.length - own.extension.length)
    }

    function pathFor(id: unknown, requested?: unknown): string {
      if (single) {
        if (id !== single.id) {
          throw contentErrorDiagnostics.CONTENT_SINGLETON_ID_MISMATCH({ name, id: single.id, path: single.path, received: id })
        }
        return single.path
      }
      if (String(id) !== id || !id || id.startsWith("/") || id.endsWith("/") || id.includes("\\")
        || id.split("/").some(segment => !segment || segment === "." || segment === "..")) {
        throw contentErrorDiagnostics.CONTENT_DOCUMENT_ID_INVALID({ id })
      }
      const own = compiledFor(localeOf(requested))
      const path = `${own.base}${id}${own.extension}`
      if (!own.match(path)) {
        throw contentErrorDiagnostics.CONTENT_DOCUMENT_OUTSIDE_COLLECTION({ id, collection: name, path: definition.path })
      }
      return path
    }

    /** The documents of one locale, by id. Without locales, every document of the collection. */
    function entries(files: ReadonlyMap<string, string>, locale: string | undefined = sourceLocale): Map<string, CollectionEntry> {
      const own = compiledFor(locale)
      const result = new Map<string, CollectionEntry>()
      for (const [path, digest] of files) {
        if (own.match(path)) result.set(path.slice(own.base.length, path.length - own.extension.length), { path, digest })
      }
      return result
    }

    async function parseText(text: string): Promise<ParsedText> {
      const file = parseDocumentFile(text, format)
      if ("issues" in file) return { issues: file.issues, malformed: true }
      const derivedFrom = derivedFromOf(file.frontmatter)
      const lineage = derivedFrom ? { derivedFrom } : {}
      const result = await validateFields(definition.fields, file.frontmatter)
      if (result.issues) return { data: file.frontmatter, body: file.body, issues: result.issues, ...lineage }
      return { data: result.data, body: file.body, ...lineage }
    }

    async function parseEntry(opened: OpenedRevision, entry: CollectionEntry): Promise<ParsedText> {
      return await memoize(parsedTexts, entry.digest, async () => await parseText(await readText(opened, entry.path)))
    }

    async function parseBytes(bytes: Uint8Array, digest: string): Promise<ParsedText> {
      return await memoize(parsedTexts, digest, async () => await parseText(new TextDecoder().decode(bytes)))
    }

    /** Parse many entries, after one preload of the files that no parse has read yet. */
    async function parseEntries(opened: OpenedRevision, list: readonly CollectionEntry[]): Promise<void> {
      await preload(opened, list.filter(entry => parsedTexts.get(entry.digest) === undefined).map(entry => entry.path))
    }

    function documentOf(
      id: string,
      entry: CollectionEntry,
      parsed: { data: Record<string, unknown>, body: string, issues?: ContentFieldIssue[] | undefined, derivedFrom?: ContentDerivedFrom | undefined },
      revision: WorkspaceRevision,
      updatedAt: string | null,
      locale?: string,
    ): IndexedDocument {
      const document: IndexedDocument = { collection: name, id, path: entry.path, data: { ...parsed.data }, body: parsed.body, digest: entry.digest, revision: revision.id, updatedAt, ...localeKey(locale) }
      if (parsed.issues?.length) document.issues = parsed.issues.map(issue => ({ ...issue, path: [...issue.path] }))
      if (parsed.derivedFrom) document.derivedFrom = { ...parsed.derivedFrom }
      if (definition.url !== undefined) document.url = contentDocumentUrl(definition.url, document, sourceLocale)
      return document
    }

    /** The source locale version of a document, read for a locale without a translation: its URL is the requested locale's. */
    function fallbackOf(document: IndexedDocument, locale: string | undefined): IndexedDocument {
      const result: IndexedDocument = { ...document, fallback: true }
      if (definition.url !== undefined) result.url = contentDocumentUrl(definition.url, { ...document, ...localeKey(locale) }, sourceLocale)
      return result
    }

    /** A draft lists work in progress with its issues. `published` and malformed files list only what validates. */
    function listable(opened: OpenedRevision, parsed: ParsedText): parsed is ParsedText & { data: Record<string, unknown> } {
      return !parsed.malformed && (!parsed.issues || opened.revision.ref !== "published")
    }

    async function index(opened: OpenedRevision, locale: string | undefined = sourceLocale): Promise<IndexedDocument[]> {
      return await memoize(indexes, `${opened.key}\0${locale ?? ""}`, async () => {
        const listed = [...entries(opened.files, locale)]
        await parseEntries(opened, listed.map(([, entry]) => entry))
        const documents = await mapWithLimit(listed, 8, async ([id, entry]) => {
          const parsed = await parseEntry(opened, entry)
          if (listable(opened, parsed)) return documentOf(id, entry, parsed, opened.revision, null, locale)
          console.warn(contentInvalid(name, id, entry.path, parsed.issues).message)
          return undefined
        })
        return documents.filter(document => document !== undefined).sort((left, right) => left.id.localeCompare(right.id))
      })
    }

    /** Documents with the `updatedAt` of their path in `opened`. The preview frame's draft keeps its own. */
    async function withUpdatedAt<T extends { id: string, path: string, updatedAt: string | null }>(opened: OpenedRevision, items: readonly T[], framedItem?: { id: string }): Promise<T[]> {
      const dated = items.filter(item => item.id !== framedItem?.id)
      const dates = await updatedAtOf(opened, dated.map(item => item.path))
      return items.map(item => item.id === framedItem?.id ? item : { ...item, updatedAt: dates.get(item.path) ?? null })
    }

    function queryOf(options: ContentListOptions): Record<string, string | string[]> {
      const query: Record<string, string | string[]> = {}
      const filter: Record<string, unknown> = options.filter ?? {}
      for (const [field, raw] of Object.entries(filter)) {
        if (raw === undefined || raw === null) continue
        if (field === "empty") {
          query.empty = (Array.isArray(raw) ? raw : [raw]).map(value => fieldPath(String(value)))
          continue
        }
        query[fieldPath(field)] = (Array.isArray(raw) ? raw : [raw]).map(value =>
          Object.prototype.toString.call(value) === "[object Date]" ? new Date(Number(value)).toISOString() : String(value))
      }
      if (options.search !== undefined) query.search = String(options.search)
      return query
    }

    /** The document of this collection that the current preview frame reads as a draft, for a read without `ref` or `revision`. */
    function framed(options: ContentReadOptions): { id: string, path: string, document?: { data: Record<string, unknown>, body?: string } } | undefined {
      if (options.ref !== undefined || options.revision !== undefined) return
      if (localeOf(options.locale) !== sourceLocale) return
      const frame = previewFrame()
      if (frame?.collection !== name) return
      try {
        return { id: frame.id, path: pathFor(frame.id), document: frame.document }
      }
      catch {
        return undefined
      }
    }

    /**
     * The draft of the framed document: the version the frame posted, read like a stored file, else the stored draft.
     * A posted version that cannot be read as a file falls back to the stored draft.
     */
    async function frameDraft(target: { id: string, path: string, document?: { data: Record<string, unknown>, body?: string } }, withNodes = false): Promise<IndexedDocument | null> {
      const opened = (await refState("draft")).opened
      if (!opened) return null
      const updatedAt = (await updatedAtOf(opened, [target.path])).get(target.path) ?? null
      const frontmatter = target.document && normalizeFrontmatter(target.document.data)
      if (target.document && frontmatter && "data" in frontmatter) {
        let posted: { text: string, document: IndexedDocument } | undefined
        try {
          const text = renderDocumentFile(orderFrontmatter(frontmatter.data, fieldNames), format === "markdown" ? target.document.body ?? "" : "", format)
          const parsed = await parseText(text)
          if (!parsed.malformed) posted = { text, document: documentOf(target.id, { path: target.path, digest: await sha256(text) }, parsed, opened.revision, updatedAt, sourceLocale) }
        }
        catch {
          // A draft that its format cannot write renders the stored draft too.
        }
        if (posted) {
          const { document, text } = posted
          return withNodes ? await addNodes(opened, document, () => text, true) : document
        }
      }
      const digest = opened.files.get(target.path)
      if (digest === undefined) return null
      const entry = { path: target.path, digest }
      const parsed = await parseEntry(opened, entry)
      if (!listable(opened, parsed)) return null
      const document = documentOf(target.id, entry, parsed, opened.revision, updatedAt, sourceLocale)
      return withNodes ? await addNodes(opened, document, () => readText(opened, entry.path), true) : document
    }

    const { listing, referenceIndex, frameIndex } = createCollectionListing({ definition, fieldPath, index, searchFields, withUpdatedAt })

    async function list(options: ContentListOptions = {}): Promise<ContentPage> {
      const locale = localeOf(options.locale)
      const opened = await openFor("list", options)
      let stored = opened ? await index(opened, locale) : []
      if (opened && locale !== sourceLocale) {
        const translated = new Set(stored.map(item => item.id))
        const fallbacks = (await index(opened, sourceLocale)).filter(item => !translated.has(item.id)).map(item => fallbackOf(item, locale))
        stored = [...stored, ...fallbacks].sort((left, right) => left.id.localeCompare(right.id))
      }
      const target = framed(options)
      const draftItem = target && await frameDraft(target)
      const query = queryOf(options)
      const sort = options.sort ?? (definition.kind === "documents" ? definition.sort : undefined)
      const allDates = sort?.field === "updatedAt" || Object.hasOwn(query, "updatedAt") || options.facets?.includes("updatedAt") === true
      if (allDates && opened) stored = await withUpdatedAt(opened, stored)
      const items = target
        ? [...stored.filter(item => item.id !== target.id), ...draftItem ? [draftItem] : []].sort((left, right) => left.id.localeCompare(right.id))
        : stored
      const digest = `${name}:${locale ? `${locale}:` : ""}${opened?.key ?? "empty"}${allDates ? ":dated" : ""}${target ? `:${target.id}@${draftItem?.digest ?? "none"}` : ""}`
      const listed = listing(items, digest, sort, undefined, options.facets)
      const page = await listed.page({ cursor: options.cursor, limit: options.limit, query, signal: options.signal })
      const facets = page.facets && Object.fromEntries(Object.entries(page.facets).map(([path, values]) => [path.replace(/^data\./, ""), values]))
      const dated = allDates || !opened ? page.items : await withUpdatedAt(opened, page.items, draftItem ?? undefined)
      const result: ContentPage = { items: isolated(dated), nextCursor: page.nextCursor, total: page.total ?? page.items.length, revision: opened?.key ?? null }
      if (facets) result.facets = facets
      return result
    }

    async function openFor(method: string, readOptions: ContentReadOptions): Promise<OpenedRevision | undefined> {
      if (readOptions.revision !== undefined && readOptions.ref !== undefined) {
        throw contentErrorDiagnostics.CONTENT_READ_REF_CONFLICT({ method })
      }
      return readOptions.revision !== undefined
        ? await openRead(String(readOptions.revision), options.base, openRevision, overlays)
        : (await refState(assertRef(readOptions.ref, defaultRef()))).opened
    }

    async function get(id: string, options: ContentReadOptions = {}): Promise<IndexedDocument | null> {
      return isolated(await readShared(id, options))
    }

    async function readShared(id: string, options: ContentReadOptions, nodes = true): Promise<IndexedDocument | null> {
      const locale = localeOf(options.locale)
      const path = pathFor(id, locale)
      const target = framed(options)
      if (target?.path === path) return await withLocales(await frameDraft(target, true), (await refState("draft")).opened)
      const opened = await openFor("get", options)
      if (!opened) return null
      const historical = options.revision === undefined ? id : await historicalId(opened, name, id, locale, sourceLocale, options.canReadDocument)
      if (historical === undefined) return null
      const ref = options.revision === undefined ? options.ref ?? defaultRef() : "historical"
      if (opened.files.has(pathFor(historical, locale))) return await withLocales(await read(opened, historical, locale, nodes, ref), opened)
      if (locale === sourceLocale) return null
      const source = await read(opened, historical, sourceLocale, nodes, ref)
      return await withLocales(source && fallbackOf(source, locale), opened)
    }

    async function addNodes(opened: OpenedRevision, document: IndexedDocument, text: () => string | Promise<string>, marked: boolean, ref = "draft"): Promise<IndexedDocument> {
      if (!parseMarkdown || format !== "markdown") return document
      options.assertMarkdownOpen?.()
      const { path, digest } = document
      const parse = async () => await parseMarkdown(name, path, await text(), comarkSchema, marked)
      const frame = previewFrame()
      const frameKey = frame || options.markdownDependencies ? await previewKey(frame) : undefined
      const key = JSON.stringify([opened.key, ref, defaultRef(), frameKey, path, digest, marked])
      document.nodes = await parsedNodes(key, path, parse)
      return document
    }

    /**
     * Adds the source locale version of the document, and the page of the document in each locale that has its own
     * version, on the same revision.
     */
    async function withLocales(document: IndexedDocument | null, opened: OpenedRevision | undefined): Promise<IndexedDocument | null> {
      if (!document || !opened || !locales) return document
      const source = await sourceVersion(opened, document.id)
      if (source) document.source = source
      const url = definition.url
      if (url === undefined) return document
      const present = locales.flatMap((locale) => {
        const path = pathFor(document.id, locale)
        const digest = opened.files.get(path)
        return digest === undefined ? [] : [{ locale, path, digest }]
      })
      const needsData = !contentUrlNeedsOnlyId(url, true)
      if (needsData && present.length) await parseEntries(opened, present)
      const resolved = await Promise.all(present.map(async ({ locale, path, digest }) => {
        let data: Record<string, unknown> = {}
        if (needsData) {
          const parsed = await parseEntry(opened, { path, digest })
          if (!listable(opened, parsed)) return undefined
          data = parsed.data
        }
        const page = contentDocumentUrl(url, { id: document.id, data, locale }, sourceLocale)
        return page === null ? undefined : { locale, url: page }
      }))
      document.alternates = resolved.filter((alternate): alternate is ContentAlternate => alternate !== undefined)
      return document
    }

    async function read(opened: OpenedRevision, id: string, locale: string | undefined, nodes: boolean, ref: string): Promise<IndexedDocument | null> {
      const path = pathFor(id, locale)
      const digest = opened.files.get(path)
      if (digest === undefined) return null
      const entry = { path, digest }
      const parsed = await parseEntry(opened, entry)
      if (parsed.malformed || (parsed.issues && opened.revision.ref === "published")) throw contentInvalid(name, id, path, parsed.issues)
      const document = documentOf(id, entry, parsed, opened.revision, (await updatedAtOf(opened, [path])).get(path) ?? null, locale)
      return nodes ? await addNodes(opened, document, () => readText(opened, path), false, ref) : document
    }

    async function raw(id: string, options: ContentReadOptions = {}): Promise<ContentRawDocument | null> {
      const locale = localeOf(options.locale)
      pathFor(id, locale)
      const opened = await openFor("raw", options)
      if (!opened) return null
      const historical = options.revision === undefined ? id : await historicalId(opened, name, id, locale, sourceLocale, options.canReadDocument)
      if (historical === undefined) return null
      const path = pathFor(historical, locale)
      const digest = opened.files.get(path)
      if (digest === undefined) return null
      return { collection: name, id: historical, path, text: await readText(opened, path), digest, revision: opened.revision.id, ...localeKey(locale) }
    }

    async function commitDocument(
      id: string,
      path: string,
      change: { text: string, digest: string, data: Record<string, unknown>, body: string, issues?: ContentFieldIssue[] | undefined, derivedFrom?: ContentDerivedFrom | undefined, base?: string } | { delete: true } | { to: string },
      writeOptions: ContentWriteOptions,
      action: "save" | "remove" | "restore" | "rename" | "revert" | "rebase",
      locale: string | undefined,
    ): Promise<IndexedDocument | undefined> {
      if (writeOptions.ifDigest !== undefined && writeOptions.ifDigest !== null && String(writeOptions.ifDigest) !== writeOptions.ifDigest) {
        throw contentErrorDiagnostics.CONTENT_DIGEST_INVALID({ option: "ifDigest" })
      }
      if (writeOptions.ifPublishedDigest !== undefined && writeOptions.ifPublishedDigest !== null && String(writeOptions.ifPublishedDigest) !== writeOptions.ifPublishedDigest) {
        throw contentErrorDiagnostics.CONTENT_DIGEST_INVALID({ option: "ifPublishedDigest" })
      }
      if (writeOptions.session !== undefined && (String(writeOptions.session) !== writeOptions.session || !writeOptions.session)) {
        throw contentErrorDiagnostics.CONTENT_WRITE_SESSION_INVALID()
      }
      if (writeOptions.lease !== undefined && writeOptions.lease !== "override") {
        throw contentErrorDiagnostics.CONTENT_WRITE_LEASE_INVALID()
      }
      const documents = [{ collection: name, id, ...localeKey(locale) }]
      const message = writeOptions.message ?? ("to" in change ? `Rename ${name}/${id} to ${name}/${change.to}` : `${action[0]!.toUpperCase()}${action.slice(1)} ${name}/${id}${locale !== sourceLocale ? ` (${locale})` : ""}`)
      const translation = locale !== sourceLocale
      if (writeOptions.lease !== "override" && !translation) {
        const holder = await sessions.holder(sessionCollection, id, writeOptions.session)
        if (holder) throw contentLeaseHeld(name, id, holder)
      }
      const retained = await history()
      const baseRef = await retained.forksFrom?.("draft")
      async function checkPublished(published: OpenedRevision | undefined) {
        if (writeOptions.ifPublishedDigest === undefined) return
        const actual = published?.hidden?.has(path) ? null : published?.files.get(path) ?? (overridable ? (await options.base?.published())?.files.get(path) : undefined) ?? null
        if (writeOptions.ifPublishedDigest !== actual) {
          throw contentConflict(`[vitehub] Content document ${JSON.stringify(`${name}/${id}`)} changed on the published branch.`, {
            actual, collection: name, expected: writeOptions.ifPublishedDigest, id, path, ref: "published",
          })
        }
      }
      if (writeOptions.ifPublishedDigest !== undefined) {
        const publishedHead = await retained.head({ ref: baseRef ?? "published" })
        await checkPublished(publishedHead ? await openRevision(publishedHead) : undefined)
      }
      let trashed: ContentTrashEntry | undefined
      for (let attempt = 1; ; attempt++) {
        if (baseRef !== undefined) await syncDraft()

        const release = await acquireMutation()
        let revision: WorkspaceRevision | undefined
        let needsSeed = false
        try {
          const head = await retained.head({ ref: "draft" })
          if (!head && baseRef === undefined && attempt === 1) {
            needsSeed = true
          }
          else {
            const base = head ?? (baseRef === undefined ? null : await retained.head({ ref: baseRef }))
            const opened = base ? await openRevision(base) : undefined
            const current = opened?.files.get(path) ?? null
            const hidden = opened?.hidden?.has(path) ?? false
            const overridden = !("to" in change) && overridable ? await baseOf(options.base, opened, path) : undefined
            const hide = action === "remove" && !hidden && typeof overridden?.digest === "string" ? hideFile(overridden.base) : undefined
            const shown = hidden ? null : current ?? overridden?.digest ?? null
            if (writeOptions.ifDigest !== undefined && writeOptions.ifDigest !== shown) {
              throw contentConflict(`[vitehub] Content document ${JSON.stringify(`${name}/${id}`)} changed on the draft.`, {
                actual: shown, collection: name, expected: writeOptions.ifDigest, id, path, ref: "draft",
              })
            }
            if (writeOptions.ifBaseDigest !== undefined && writeOptions.ifBaseDigest !== overridden?.digest) {
              throw contentConflict(`[vitehub] The base of Content document ${JSON.stringify(`${name}/${id}`)} changed.`, {
                actual: overridden?.digest ?? null, collection: name, expected: writeOptions.ifBaseDigest, id, path, ref: "published",
              })
            }
            const recordedBase = "text" in change ? change.base ?? writeOptions.ifBaseDigest : undefined
            const publishedHead = baseRef !== undefined || writeOptions.ifPublishedDigest !== undefined
              ? await retained.head({ ref: baseRef ?? "published" }) : null
            const published = publishedHead ? await openRevision(publishedHead) : undefined
            await checkPublished(published)
            if (!("text" in change) && current === null && !hide && !(action === "revert" && hidden)) throw contentNotFound(name, id)
            if ("text" in change && current === change.digest && (recordedBase === undefined || recordedBase === opened?.metadata?.get(path)?.base) && opened && writeOptions.ifPublishedDigest === undefined) {
              const parsed = await parseEntry(opened, { path, digest: current })
              if (!parsed.malformed) return documentOf(id, { path, digest: current }, parsed, opened.revision, (await updatedAtOf(opened, [path])).get(path) ?? null, locale)
            }
            const moved = "to" in change && opened ? await renameChanges(opened, id, change.to) : undefined
            const touched = moved?.touched ?? { [path]: current }
            const recorded = baseRef === undefined ? undefined : await nextBases(published, head, opened, touched, writeOptions.ifPublishedDigest === undefined ? undefined : published?.hidden?.get(path) ?? published?.files.get(path) ?? null)
            const changed = moved?.documents ?? documents
            const metadata = writeMetadata(writeOptions.metadata, { action, documents: changed, ...recorded })
            if (action === "remove" && !hide && opened && await supportsScheduling()) {
              const published = (await refState("published")).opened?.files.has(path) ?? false
              trashed = { collection: name, id, ...localeKey(locale), path, revision: opened.revision.id, removedAt: new Date().toISOString(), published, ...(writeOptions.metadata ? { metadata: writeOptions.metadata } : {}) }
              await trash.record(trashed)
            }
            try {
              revision = await contentWrites.run("write", () => retained.commit({
                ref: "draft",
                ifHead: head?.id ?? null,
                ...(writeOptions.ifPublishedDigest !== undefined ? { ifHeads: { [baseRef ?? "published"]: publishedHead?.id ?? null } } : {}),
                ...(!head && base && baseRef !== undefined ? { startFrom: base.id } : {}),
                changes: moved?.changes ?? ("text" in change
                  ? { put: { [path]: overridden ? { content: change.text, metadata: { base: recordedBase ?? overridden.base } } : change.text } }
                  : hide ? { put: { [path]: hide } } : { delete: [path] }),
                message,
                metadata,
              }))
            }
            catch (error) {
              if (!isWorkspaceConflict(error) || conflictRef(error) !== "draft" || attempt >= maxCommitAttempts) throw error
            }
          }
        }
        finally {
          release()
          if (trashed && !revision) {
            await trash.forget([trashed]).catch(() => undefined)
            trashed = undefined
          }
        }
        if (needsSeed) {
          await seedDraft(retained)
          continue
        }
        if (!revision) continue
        events.notify("draft", revision.id)
        if (!translation) {
          if (writeOptions.session !== undefined) await sessions.renew(sessionCollection, id, writeOptions.session)
          await refreshLiveRoom(id, writeOptions.session)
        }
        if (!("text" in change)) return
        texts.set(change.digest, change.text)
        return documentOf(id, { path, digest: change.digest }, change, revision, revision.createdAt.toISOString(), locale)
      }
    }

    /**
     * A write from outside the live room of a document, such as an Agent, the CLI, or another route, re-seeds that room
     * when it has no unsaved edits. The room's own saves carry its lease session and skip this.
     */
    async function refreshLiveRoom(id: string, session: string | undefined): Promise<void> {
      const live = options.live === false || format !== "markdown" ? undefined : contentLive()
      if (!live) return
      if (session !== undefined && session === await contentLiveSession(name, id)) return
      try {
        await live.refresh(contentTenantRoom(options.tenant, single ? name : contentLiveRoom(name, id)))
      }
      catch {
        // The room finds the change at its next save.
      }
    }

    async function save(id: string, input: ContentSaveInput, writeOptions: ContentWriteOptions = {}): Promise<IndexedDocument> {
      const locale = localeOf(writeOptions.locale)
      const path = pathFor(id, locale)
      if (input === null || Object(input) !== input) throw contentInvalid(name, id, path, [{ message: "save() requires { data, body }.", path: [] }])
      const body = input.body === undefined ? "" : input.body
      if (String(body) !== body) throw contentInvalid(name, id, path, [{ message: "body must be a Markdown string.", path: ["body"] }])
      if (format !== "markdown" && body) {
        throw contentInvalid(name, id, path, [{ message: `${format === "json" ? "JSON" : "YAML"} documents have no body. Store the value in a field.`, path: ["body"] }])
      }
      const normalized = normalizeFrontmatter(input.data)
      if ("issue" in normalized) throw contentInvalid(name, id, path, [{ message: normalized.issue, path: [] }])
      const frontmatter = normalized.data
      const { sourceDigest } = writeOptions
      if (sourceDigest !== undefined && (locale === undefined || locale === sourceLocale)) {
        throw contentErrorDiagnostics.CONTENT_SOURCE_DIGEST_INVALID({ problem: `[vitehub] Content sourceDigest is for a translation. Save it with the locale of the translation, one of ${JSON.stringify(locales?.slice(1) ?? [])}.` })
      }
      if (sourceDigest !== undefined && (String(sourceDigest) !== sourceDigest || !lineageDigestPattern.test(sourceDigest))) {
        throw contentErrorDiagnostics.CONTENT_SOURCE_DIGEST_INVALID({ problem: `[vitehub] Content sourceDigest must be the source.digest of the get() you translated, "sha256-" and 64 hex characters. Received ${JSON.stringify(sourceDigest)}.` })
      }
      if (locales) {
        delete frontmatter.derivedFrom
        if (locale !== sourceLocale) {
          const derivedFrom = sourceDigest === undefined ? await translationSource(id, locale) : { path: pathFor(id, sourceLocale), digest: sourceDigest }
          if (derivedFrom) frontmatter.derivedFrom = derivedFrom
        }
      }
      const previous = format === "markdown" ? (await raw(id, { ref: "draft", ...localeKey(locale) }))?.text : undefined
      const { text, validated, stored } = await prepareDocumentSave(definition.fields, fieldNames, frontmatter, body, format, previous)
      if ("issues" in stored) throw contentInvalid(name, id, path, stored.issues)
      const derivedFrom = derivedFromOf(stored.frontmatter)
      const lineage = derivedFrom ? { derivedFrom } : {}
      const change = validated.issues
        ? { text, digest: await sha256(text), data: stored.frontmatter, body: stored.body, issues: validated.issues, ...lineage }
        : { text, digest: await sha256(text), data: validated.data, body: stored.body, ...lineage }
      // SAFETY: A put always returns the stored document.
      return (await commitDocument(id, path, change, writeOptions, "save", locale))!
    }

    /**
     * The `derivedFrom` of a translation saved without `sourceDigest`: the one the translation on the draft records, so a
     * fix keeps a stale translation stale, or for a new translation the source locale version on the draft.
     */
    async function translationSource(id: string, locale: string | undefined): Promise<ContentDerivedFrom | undefined> {
      const opened = (await refState("draft")).opened
      if (!opened) return
      const path = pathFor(id, locale)
      if (opened.files.has(path)) return (await lineageOf(opened, path)).derivedFrom
      return await sourceVersion(opened, id)
    }

    /** The source locale version of a document on a revision, in the form a translation records it. */
    async function sourceVersion(opened: OpenedRevision, id: string): Promise<ContentDerivedFrom | undefined> {
      const path = pathFor(id, sourceLocale)
      if (!opened.files.has(path)) return
      return { path, digest: (await lineageOf(opened, path)).digest }
    }

    async function remove(id: string, writeOptions: ContentWriteOptions = {}): Promise<void> {
      const locale = localeOf(writeOptions.locale)
      await commitDocument(id, pathFor(id, locale), { delete: true }, writeOptions, "remove", locale)
    }

    /** The base reader, the published base, and the tenant's own draft revision of a base document, for `revert()` and `rebase()`. */
    async function overridden(id: string, path: string) {
      const reader = overridable ? options.base : undefined
      const published = await reader?.published()
      const current = published?.files.get(path)
      if (!reader || !published || current === undefined) throw contentErrorDiagnostics.CONTENT_OVERRIDE_BASE_MISSING({ collection: name, id })
      return { reader, published, current, own: (await refState("draft")).opened?.overlay?.own }
    }

    async function revert(id: string, writeOptions: ContentWriteOptions = {}): Promise<IndexedDocument> {
      const locale = localeOf(writeOptions.locale)
      const path = pathFor(id, locale)
      const { own } = await overridden(id, path)
      if (own?.files.has(path) || own?.hidden?.has(path)) await commitDocument(id, path, { delete: true }, writeOptions, "revert", locale)
      // SAFETY: The base has the document, and the draft no longer has a file of the tenant at its path.
      return (await get(id, { ref: "draft", ...localeKey(locale) }))!
    }

    async function rebase(id: string, writeOptions: ContentWriteOptions = {}): Promise<ContentRebaseResult> {
      const locale = localeOf(writeOptions.locale)
      const path = pathFor(id, locale)
      const { reader, published, current, own } = await overridden(id, path)
      if (own?.hidden?.has(path)) throw contentErrorDiagnostics.CONTENT_OVERRIDE_HIDDEN({ collection: name, id })
      const recorded = own?.metadata?.get(path)?.base
      // SAFETY: The draft shows the base document or the tenant's override, since it does not hide it.
      if (!own?.files.has(path) || recorded === current) return { document: (await get(id, { ref: "draft", ...localeKey(locale) }))! }
      const [base, theirs, ours] = await Promise.all([
        typeof recorded === "string" ? reader.text(path, recorded) : undefined,
        published.view.readFile(path),
        readText(own, path),
      ])
      const merged = mergeContentDocument(base, ours, theirs, format)
      if ("conflicts" in merged) return { ...merged, base: current }
      const parsed = await parseText(merged.text)
      if (parsed.malformed) throw contentInvalid(name, id, path, parsed.issues)
      const change = { text: merged.text, digest: await sha256(merged.text), data: parsed.data, body: parsed.body, issues: parsed.issues, derivedFrom: parsed.derivedFrom, base: current }
      // SAFETY: commitDocument() returns the merged document it put on the draft.
      return { document: (await commitDocument(id, path, change, { ...writeOptions, ifDigest: writeOptions.ifDigest === undefined ? own.files.get(path)! : writeOptions.ifDigest }, "rebase", locale))! }
    }

    /** Moves each locale of a document to `to`, and points the `derivedFrom` of its translations at the moved source. */
    async function renameChanges(opened: OpenedRevision, id: string, to: string) {
      const all = (locales ?? [undefined]).map(locale => ({ locale, from: pathFor(id, locale), target: pathFor(to, locale) }))
      if (all.some(move => opened.files.has(move.target))) throw contentErrorDiagnostics.CONTENT_RENAME_TARGET_EXISTS({ collection: name, id: to })
      const moves = all.filter(move => opened.files.has(move.from))
      const source = { from: pathFor(id, sourceLocale), target: pathFor(to, sourceLocale) }
      const put: Record<string, string> = {}
      const touched: Record<string, string | null> = {}
      for (const { from, target } of moves) {
        const text = await readText(opened, from)
        const file = parseDocumentFile(text, format)
        const derivedFrom = "frontmatter" in file ? derivedFromOf(file.frontmatter) : undefined
        put[target] = "frontmatter" in file && derivedFrom?.path === source.from
          ? renderDocumentFile({ ...file.frontmatter, derivedFrom: { ...derivedFrom, path: source.target } }, file.body, format)
          : text
        touched[from] = opened.files.get(from) ?? null
        touched[target] = null
      }
      const entries = (renamed: string, extra: { renamedFrom?: string, removed?: boolean }) => moves.map(move => ({ collection: name, id: renamed, ...localeKey(move.locale), ...extra }))
      return { changes: { put, delete: moves.map(move => move.from) }, documents: [...entries(to, { renamedFrom: id }), ...entries(id, { removed: true })], touched }
    }

    async function rename(id: string, to: string, renameOptions: ContentRenameOptions = {}): Promise<IndexedDocument> {
      const path = pathFor(id)
      pathFor(to)
      const schedule = await supportsScheduling() ? (await schedules.documentSchedules()).get(contentScheduleKey(name, id)) : undefined
      if (schedule && schedule.status !== "failed") throw contentErrorDiagnostics.CONTENT_RENAME_SCHEDULED({ collection: name, id, schedule: schedule.id })
      await commitDocument(id, path, { to }, renameOptions, "rename", sourceLocale)
      // SAFETY: The rename commit put the document at `to` on the draft.
      return (await get(to, { ref: "draft" }))!
    }

    async function restoreFromTrash(id: string, writeOptions: ContentWriteOptions = {}): Promise<IndexedDocument> {
      const entry = await trash.entry(name, id, localeOf(writeOptions.locale))
      return await restore(id, entry.revision, { ...writeOptions, ifDigest: null })
    }

    const purge = (id: string): Promise<void> => trash.purge(name, id)
    const listTrash = (): Promise<ContentTrashEntry[]> => trash.list(name)

    async function restore(id: string, revision: string, writeOptions: ContentWriteOptions = {}): Promise<IndexedDocument> {
      const locale = localeOf(writeOptions.locale)
      const path = pathFor(id, locale)
      const opened = await openRevision(String(revision))
      const historical = await historicalId(opened, name, id, locale, sourceLocale, writeOptions.canReadDocument)
      if (historical === undefined) throw contentNotFound(name, id)
      const sourcePath = pathFor(historical, locale)
      const previousDigest = opened.files.get(sourcePath)
      if (previousDigest === undefined) throw contentNotFound(name, id)
      const text = await readText(opened, sourcePath)
      const parsed = await parseText(text)
      if (parsed.malformed) throw contentInvalid(name, id, path, parsed.issues)
      const file = parseDocumentFile(text, format)
      const moved = historical !== id && "frontmatter" in file && parsed.derivedFrom?.path === pathFor(historical, sourceLocale)
        ? { ...parsed.derivedFrom, path: pathFor(id, sourceLocale) }
        : undefined
      const restored = moved && "frontmatter" in file ? renderDocumentFile({ ...file.frontmatter, derivedFrom: moved }, file.body, format) : text
      const base = opened.metadata?.get(sourcePath)?.base
      // SAFETY: commitDocument in restore mode always returns the restored document.
      const document = (await commitDocument(id, path, { text: restored, digest: moved ? await sha256(restored) : previousDigest, data: parsed.data, body: parsed.body, issues: parsed.issues, derivedFrom: moved ?? parsed.derivedFrom, ...(typeof base === "string" ? { base } : {}) }, writeOptions, "restore", locale))!
      await trash.forgetPath(path).catch(() => undefined)
      return document
    }

    /**
     * How the translation of a document in one locale compares with its source locale version on the draft. Only the
     * source locale file of the same id counts: a `derivedFrom` that names another file, which a Workspace write can
     * record, is stale.
     */
    async function translationState(opened: OpenedRevision, id: string, locale: string): Promise<ContentTranslationState> {
      const path = pathFor(id, locale)
      if (!opened.files.has(path)) return "missing"
      const { derivedFrom } = await lineageOf(opened, path)
      const source = pathFor(id, sourceLocale)
      if (derivedFrom?.path !== source || !opened.files.has(source)) return "stale"
      return (await lineageOf(opened, source)).digest === derivedFrom.digest ? "current" : "stale"
    }

    function status(id: string, options?: ContentStatusOptions): Promise<ContentDocumentStatus | null>
    function status(options?: ContentStatusOptions): Promise<ContentDocumentStatus[]>
    async function status(first?: string | ContentStatusOptions, second?: ContentStatusOptions): Promise<ContentDocumentStatus | ContentDocumentStatus[] | null> {
      const id = typeof first === "string" ? first : undefined
      const statusOptions: { locale?: unknown, ref?: unknown } = Object(id === undefined ? first : second)
      const locale = localeOf(statusOptions.locale)
      const targetPath = id === undefined ? undefined : pathFor(id, locale)
      const [draft, published, scheduled, pending] = await Promise.all([
        refState("draft"),
        refState("published"),
        documentSchedulesMap(),
        pendingPublishes(),
      ])
      const ownDraft = overridable ? draft.opened?.overlay?.own : undefined
      const resolved = await resolveStatusEntries({
        id, path: targetPath, draft: draft.opened, published: published.opened, ownDraft,
        compiled: compiledFor(locale), entries: files => entries(files, locale),
        findRenames: (added, deleted) => draftRenames(name, locale, added, deleted),
      })
      if (!resolved) return null
      const { draftEntries, hiddenEntries, publishedEntries, renamedFrom } = resolved
      const needsBases = targetPath === undefined || overridable || draft.opened?.files.get(targetPath) !== published.opened?.files.get(targetPath)
      const bases = needsBases && (await history().then(retained => retained.forksFrom?.("draft"))) !== undefined ? await trackedDraftBases(draft.revision, published.opened, targetPath) : undefined
      const renamedTo = new Map([...renamedFrom].map(([to, from]) => [from, to]))
      const issueCounts = new Map<string, number>()
      const counted = id === undefined ? [...draftEntries] : draftEntries.has(id) ? [[id, draftEntries.get(id)!] as const] : []
      if (draft.opened) await parseEntries(draft.opened, counted.map(([, entry]) => entry))
      await mapWithLimit(counted, 8, async ([documentId, entry]) => {
        const parsed = await parseEntry(draft.opened!, entry)
        if (parsed.issues?.length) issueCounts.set(documentId, parsed.issues.length)
      })
      const conflicts = new Map<string, string | null>()
      if (bases && draft.revision) {
        const ids = id === undefined ? new Set([...draftEntries.keys(), ...publishedEntries.keys()]) : new Set([id])
        await mapWithLimit([...ids], 8, async (documentId) => {
          const path = pathFor(documentId, locale)
          const publishedDigest = publishedEntries.get(documentId)?.digest
          if (!Object.hasOwn(bases, path) || (draftEntries.get(documentId)?.digest ?? null) === (publishedDigest ?? null)) return
          if ((publishedDigest ?? null) === bases[path]) return
          if (await draftHeld(path, publishedDigest, draft.revision!)) return
          conflicts.set(documentId, bases[path] ?? null)
        })
      }
      const translations = new Map<string, Record<string, ContentTranslationState>>()
      if (locales && locale === sourceLocale && draft.opened) {
        const opened = draft.opened
        const ids = id === undefined ? [...draftEntries.keys()] : draftEntries.has(id) ? [id] : []
        const otherLocales = locales.slice(1)
        await preloadUncachedPaths(opened, translationLineagePaths(opened.files, ids, sourceLocale, otherLocales, pathFor), (path, digest) => lineages.get(`${path}\0${digest}`) !== undefined)
        await mapWithLimit(ids, 8, async (documentId) => {
          const states: Record<string, ContentTranslationState> = {}
          for (const other of otherLocales) states[other] = await translationState(opened, documentId, other)
          translations.set(documentId, states)
        })
      }
      const statusOf = (documentId: string): ContentDocumentStatus | null => {
        const draftDigest = draftEntries.get(documentId)?.digest ?? null
        const publishedDigest = publishedEntries.get(documentId)?.digest ?? null
        if (draftDigest === null && publishedDigest === null && !hiddenEntries.has(documentId)) return null
        const path = pathFor(documentId, locale)
        const changed = draftDigest !== publishedDigest || (overridable && storedDocumentChanged(ownDraft, published.opened?.overlay?.own, path))
        const publishedOnly = bases !== undefined && changed && !Object.hasOwn(bases, path)
        const state: ContentDocumentState = publishedOnly
          ? publishedDigest === null ? "deleted" : "published"
          : draftDigest === null
            ? publishedDigest === null ? "published" : "deleted"
            : publishedDigest === null ? "draft" : changed ? "changed" : "published"
        const status: ContentDocumentStatus = { collection: name, id: documentId, ...localeKey(locale), state, draft: draftDigest, published: publishedDigest }
        const issues = issueCounts.get(documentId)
        if (issues) status.issues = issues
        const schedule = locale === sourceLocale ? scheduled.get(contentScheduleKey(name, documentId)) : undefined
        if (schedule) status.schedule = schedule
        const pullRequest = pending.get(path)
        if (pullRequest) status.pullRequest = pullRequest
        if (conflicts.has(documentId)) status.conflict = { base: conflicts.get(documentId) ?? null }
        const states = translations.get(documentId)
        if (states) status.translations = states
        const from = renamedFrom.get(documentId)
        if (from !== undefined) status.renamedFrom = from
        const to = renamedTo.get(documentId)
        if (to !== undefined) status.renamedTo = to
        const overlay = overridable ? ((statusOptions.ref ?? (draftDigest === null && publishedDigest !== null ? "published" : "draft")) === "published" ? published : draft).opened?.overlay : undefined
        if (overlay) {
          status.origin = !overlay.base.files.has(path) ? "own" : overlay.own?.files.has(path) ? "override" : "base"
          status.hidden = hiddenEntries.has(documentId)
          const current = overlay.base.files.get(path)
          const recorded = (statusOptions.ref === "published" ? overlay.own : ownDraft)?.metadata?.get(path)?.base
          const digest = typeof recorded === "string" ? recorded : current
          if (current !== undefined && digest !== undefined) status.base = { digest, changed: digest !== current }
        }
        else if (overridable && options.base) status.origin = "own"
        return status
      }
      if (id !== undefined) return statusOf(id)
      return [...new Set([...draftEntries.keys(), ...publishedEntries.keys(), ...hiddenEntries.keys()])].sort().map(statusOf).filter(entry => entry !== null)
    }

    const published = defineCollection({
      source: {
        ...array<ContentDocumentSummary, string>([], { filters: [...fieldNames, "id"], search: searchFields }),
        load: async ({ cursor, limit, query, signal }) => {
          const { empty, search, ...values } = query
          const filter: NonNullable<ContentListOptions["filter"]> = { ...values }
          if (empty) filter.empty = empty
          return await list({ cursor, limit, search, signal, filter })
        },
      },
      route: false,
    })

    const seoField = Object.entries(definition.fields).find(([, field]) => isContentSeoField(field))?.[0]
    const titleField = definition.titleField ?? defaultTitleField(schema)
    const shared = {
      name,
      label: definition.label ?? titleCase(name),
      ...(titleField ? { titleField } : {}),
      format,
      routable: definition.url !== undefined,
      ...(typeof definition.url === "string" ? { urlPattern: definition.url } : {}),
      ...(seoField ? { seo: seoField } : {}),
      fields: Object.freeze([...fieldNames]),
      schema,
      editing: definition.editing,
      page: published.page,
      parseQuery: published.parseQuery,
      querySchema: published.querySchema,
      query: published.query,
      all: published.all,
      list,
    }
    const components = definition.components ?? {}
    let collection: AnyContentCollection
    const isId = (value: unknown): value is string => String(value) === value
    if (single) {
      const id = single.id
      const singleton: ContentSingleton = {
        ...shared,
        kind: "singleton",
        path: single.path,
        paths: [single.path],
        id,
        components,
        get: ((first?: string | ContentReadOptions, second?: ContentReadOptions) => isId(first) ? get(first, second) : get(id, first)) as ContentSingleton["get"],
        raw: ((first?: string | ContentReadOptions, second?: ContentReadOptions) => isId(first) ? raw(first, second) : raw(id, first)) as ContentSingleton["raw"],
        save: ((first: string | ContentSaveInput, second?: ContentSaveInput | ContentWriteOptions, third?: ContentWriteOptions) =>
          // SAFETY: The id form passes (id, input, options); the short form passes (input, options).
          isId(first) ? save(first, second as ContentSaveInput, third) : save(id, first, second as ContentWriteOptions | undefined)) as ContentSingleton["save"],
        remove: ((first?: string | ContentWriteOptions, second?: ContentWriteOptions) => isId(first) ? remove(first, second) : remove(id, first)) as ContentSingleton["remove"],
        restore: ((first?: string | ContentWriteOptions, second?: string | ContentWriteOptions, third?: ContentWriteOptions) => {
          // SAFETY: The (id, revision, options) form is the only one with a string in second place.
          if (isId(second)) return restore(first as string, second, third)
          if (isId(first) && first !== id) return restore(id, first, second)
          return restoreFromTrash(id, isId(first) ? second : first)
        }) as ContentSingleton["restore"],
        trash: listTrash,
        purge: async (documentId?: string) => {
          pathFor(documentId === undefined ? id : documentId)
          await purge(id)
        },
        status: (documentId?: string, statusOptions?: Pick<ContentStatusOptions, "ref">) => status(documentId === undefined ? id : documentId, statusOptions),
      }
      collection = singleton
    }
    else {
      const { singularLabel, sort } = definition.kind === "documents" ? definition : {}
      collection = { ...shared, kind: "documents", path: definition.path, paths: definition.paths, components, ...(singularLabel ? { singularLabel } : {}), ...(sort ? { sort } : {}), ...(locales ? { locales } : {}), get, raw, save, remove, revert, rebase, rename, status, trash: listTrash, purge,
        restore: (first: string, second?: string | ContentWriteOptions, third?: ContentWriteOptions) =>
          isId(second) ? restore(first, second, third) : restoreFromTrash(first, second) }
    }

    registerReferenceDocumentReader(collection, async (readOptions) => {
      const opened = await openFor("list", readOptions)
      const items: ContentDocumentSummary[] = []
      const target = framed(readOptions)
      for (const locale of locales ?? [undefined]) {
        const stored = target && locale === sourceLocale
          ? await frameIndex(opened, locale, target.id, await frameDraft(target))
          : opened ? target ? await referenceIndex(opened, locale) : await index(opened, locale) : []
        for (const item of stored) items.push(referenceSummary(item))
      }
      return items
    })

    let warnedUrl = false

    /**
     * The app path and id of each document on one revision, for `resolve()`. Without `url`, or with a pattern of `:id`
     * alone, the ids are enough; any other `url` reads the documents that `list()` reads.
     */
    async function routes(opened: OpenedRevision): Promise<Array<[path: string, id: string, locale: string | undefined]>> {
      const url = definition.url
      const source = entries(opened.files, sourceLocale)
      const found = (locales ?? [undefined]).flatMap((locale) => {
        const own = locale === sourceLocale ? source : entries(opened.files, locale)
        const merged = new Map([...source, ...own])
        return [...merged].map(([id, entry]) => ({ id, entry, locale }))
      })
      let documents: Array<{ id: string, data: Record<string, unknown>, locale?: string }>
      if (url === undefined || contentUrlNeedsOnlyId(url, locales !== undefined)) {
        documents = found.map(({ id, locale }) => ({ id, data: {}, ...localeKey(locale) }))
      }
      else {
        await parseEntries(opened, found.map(({ entry }) => entry))
        documents = (await mapWithLimit(found, 8, async ({ id, entry, locale }) => {
          const parsed = await parseEntry(opened, entry)
          return listable(opened, parsed) ? { id, data: parsed.data, ...localeKey(locale) } : undefined
        })).filter(document => document !== undefined)
      }
      const result: Array<[path: string, id: string, locale: string | undefined]> = []
      for (const document of documents) {
        try {
          const route = defaultRoute(document.id)
          const path = url === undefined
            ? document.locale === undefined || document.locale === sourceLocale ? route : `/${document.locale}${route === "/" ? "" : route}`
            : contentDocumentUrl(url, document, sourceLocale)
          if (path !== null) result.push([path, document.id, document.locale])
        }
        catch (error) {
          if (!warnedUrl) {
            warnedUrl = true
            console.warn(`[vitehub] The url of Content collection ${JSON.stringify(name)} failed for document ${JSON.stringify(document.id)}. resolve() skips documents whose url fails: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      return result
    }

    async function resolveFrame(path: string): Promise<ContentResolved | undefined> {
      const target = framed({})
      if (!target || single) return
      const document = await frameDraft(target)
      if (!document) return
      const url = definition.url === undefined ? defaultRoute(document.id) : document.url
      if (typeof url === "string" && normalizeRoute(url) === path) {
        return { collection: name, id: document.id, ...localeKey(document.locale) }
      }
    }

    registerCollectionProbe(collection, createCollectionProbe({ index: referenceIndex, kind: definition.kind, locales, localeOf, pathFor, framed, frameDraft, openFor, parseEntry, listable, documentOf }))
    return { name, single, compiled, comarkSchema, collection, entries, idFor, index, locales, localeOf, parseBytes, parseEntry, parseText, pathFor, readShared, resolveFrame, routes: single ? undefined : routes, sessionCollection, overridable }
  }

  for (const [name, definition] of Object.entries(options.collections)) {
    collections.set(name, createCollection(name, definition))
  }

  function requireCollection(name: unknown): CollectionRuntime {
    const collection = String(name) === name ? collections.get(name) : undefined
    if (!collection) {
      throw contentErrorDiagnostics.CONTENT_COLLECTION_UNKNOWN({ name })
    }
    return collection
  }

  interface PublishTarget {
    collection: CollectionRuntime
    id: string
    /** The locale of the document, in a collection with locales. */
    locale?: string
    path: string
    /** The digest `expect` requires on the draft. */
    digest?: string | null
  }

  function publishInvalid(message: string): Error {
    return contentErrorDiagnostics.CONTENT_R0009({ message: `[vitehub] ${message}` })
  }

  function readExpectations(publishOptions: ContentPublishOptions): PublishTarget[] | undefined {
    if (publishOptions.expect === undefined) return
    if (publishOptions.collection !== undefined || publishOptions.ids !== undefined) {
      throw publishInvalid("publish({ expect }) names every document to publish. Do not combine it with collection or ids.")
    }
    return expectationTargets("publish", publishOptions.expect)
  }

  /** Validate `expect` entries of `publish()` or `schedule()`: known documents, one entry each, and digests. */
  function expectationTargets(method: string, expected: unknown): PublishTarget[] {
    const invalidExpectation = (message: string) => method === "publish"
      ? contentErrorDiagnostics.CONTENT_R0009({ message: `[vitehub] ${message}` })
      : contentErrorDiagnostics.CONTENT_R0011({ message: `[vitehub] ${message}` })
    if (!Array.isArray(expected) || !expected.length) {
      throw invalidExpectation(`${method}({ expect }) requires a non-empty list of { collection, id, digest }.`)
    }
    const seen = new Set<string>()
    return expected.map((entry: unknown) => {
      if (entry === null || Object(entry) !== entry) throw invalidExpectation(`Each ${method}({ expect }) entry must be { collection, id, digest }.`)
      const digest: unknown = Reflect.get(Object(entry), "digest")
      const collection = requireCollection(Reflect.get(Object(entry), "collection"))
      const id: unknown = Reflect.get(Object(entry), "id") ?? collection.single?.id
      const locale = collection.localeOf(Reflect.get(Object(entry), "locale"))
      if (method === "schedule" && locale !== collection.locales?.[0]) {
        throw invalidExpectation(`schedule() publishes source locale documents only. Publish the ${JSON.stringify(locale)} translation with publish({ expect }).`)
      }
      const path = collection.pathFor(id, locale)
      // SAFETY: collection.pathFor() throws unless id is a nonempty string.
      const documentId = id as string
      if (digest !== null && (String(digest) !== digest || !digest)) {
        throw invalidExpectation(`${method}({ expect }) digest for ${JSON.stringify(`${collection.name}/${documentId}`)} must be a digest string, or null for a deleted document.`)
      }
      if (seen.has(path)) throw invalidExpectation(`${method}({ expect }) lists ${JSON.stringify(`${collection.name}/${documentId}`)} more than once.`)
      seen.add(path)
      return { collection, id: documentId, ...(locale === undefined ? {} : { locale }), path, digest }
    })
  }

  /** `schedule` names the schedule that runs this publish, on the revision metadata. */
  async function publish(publishOptions: ContentPublishOptions = {}, schedule?: string, beforeCommit?: () => Promise<boolean>): Promise<ContentPublishResult> {
    if (publishOptions === null || Object(publishOptions) !== publishOptions) throw publishInvalid("publish() options must be an object.")
    const expectations = readExpectations(publishOptions)
    if (publishOptions.ids !== undefined && publishOptions.collection === undefined) {
      throw publishInvalid("publish({ ids }) requires collection.")
    }
    if (publishOptions.ids !== undefined && (!Array.isArray(publishOptions.ids) || !publishOptions.ids.length)) {
      throw publishInvalid("publish({ ids }) requires a non-empty list of document ids.")
    }
    if (publishOptions.ifHead !== undefined && publishOptions.ifHead !== null && (String(publishOptions.ifHead) !== publishOptions.ifHead || !publishOptions.ifHead)) {
      throw publishInvalid("publish({ ifHead }) must be a revision id or null.")
    }
    const selected = publishOptions.collection === undefined ? [...collections.values()] : [requireCollection(publishOptions.collection)]
    const retained = await history()
    for (let attempt = 1; ; attempt++) {
      await syncDraft()
      const [draftHead, publishedHead] = await Promise.all([retained.head({ ref: "draft" }), retained.head({ ref: "published" })])
      const base = await options.base?.published()
      const actual = base ? overlayKey(publishedHead?.id, base) : publishedHead?.id ?? null
      if (publishOptions.ifHead !== undefined && actual !== publishOptions.ifHead) {
        throw contentConflict("[vitehub] The published Content changed before publish().", {
          actual, expected: publishOptions.ifHead, ref: "published",
        })
      }
      const published = publishedHead ? await openRevision(publishedHead) : undefined
      const draft = draftHead ? await openRevision(draftHead) : published
      const baseFiles = base?.files
      const visibleDigest = (opened: OpenedRevision | undefined, path: string) => opened?.hidden?.has(path) ? null : opened?.files.get(path) ?? baseFiles?.get(path) ?? null
      if (expectations) {
        const mismatches: ContentPublishMismatch[] = []
        for (const { collection, id, locale, path, digest } of expectations) {
          const actual = visibleDigest(draft, path)
          if (actual !== digest) mismatches.push({ collection: collection.name, id, ...(locale === undefined ? {} : { locale }), expected: digest ?? null, actual })
        }
        if (mismatches.length) throw mismatchError("publish", mismatches)
      }
      if (!draftHead || !draft) {
        if (publishOptions.ids) throw contentNotFound(selected[0]!.name, publishOptions.ids[0]!)
        return { revision: null, documents: [] }
      }
      const targets: PublishTarget[] = expectations ?? []
      const draftFiles = storedFiles(draft)
      const publishedFiles = published ? storedFiles(published) : new Map<string, string>()
      if (!expectations) {
        for (const collection of selected) {
          const found = new Set<string>()
          for (const locale of collection.locales ?? [undefined]) {
            const ids = publishOptions.ids ?? [...new Set([
              ...collection.entries(draftFiles, locale).keys(),
              ...collection.entries(publishedFiles, locale).keys(),
            ])].sort()
            for (const id of ids) {
              const path = collection.pathFor(id, locale)
              if (!draftFiles.has(path) && !publishedFiles.has(path)) continue
              found.add(id)
              targets.push({ collection, id, ...(locale === undefined ? {} : { locale }), path })
            }
          }
          const missing = publishOptions.ids?.find(id => !found.has(id))
          if (missing !== undefined) throw contentNotFound(collection.name, missing)
        }
      }
      const put: Record<string, Uint8Array | { content: Uint8Array, metadata: Record<string, unknown> }> = {}
      const remove: string[] = []
      const documents: ContentPublishedDocument[] = []
      const invalid: ContentInvalidDocument[] = []
      const moved: ContentPublishMismatch[] = []
      const bases = (await retained.forksFrom?.("draft")) === undefined ? undefined : await trackedDraftBases(draftHead, published)
      const changedTargets = targets.filter(({ path }) => storedDocumentChanged(draft, published, path) && (!bases || Object.hasOwn(bases, path)))
      const conflicts = bases
        ? await mapWithLimit(changedTargets, 8, async ({ collection, id, locale, path }) => {
            const publishedDigest = publishedFiles.get(path)
            return (publishedDigest ?? null) !== bases[path] && !await draftHeld(path, publishedDigest, draftHead)
              ? { collection: collection.name, id, ...(locale === undefined ? {} : { locale }), expected: bases[path] ?? null, actual: publishedDigest ?? null }
              : undefined
          })
        : []
      for (const conflict of conflicts) if (conflict) moved.push(conflict)
      if (moved.length) {
        const lines = moved.map(({ collection, id, actual }) => `- ${collection}/${id}: ${actual === null ? "deleted on" : "changed on"} the published branch`)
        throw contentConflict(`[vitehub] These documents changed on the published branch after the draft changed them, so publish() published nothing:\n${lines.join("\n")}\nOpen each document to see the published version with get(id, { ref: 'published' }), reapply your edit, and save with ifPublishedDigest set to that version's digest (null if deleted). Keep ifDigest set to the current draft digest, then publish again.`, {
          ref: "published",
          documents: moved.map(entry => ({ ...entry })),
        })
      }
      const readByPath = await readPublishEntries(draft, draftFiles, changedTargets, ({ collection }, bytes, digest) => collection.parseBytes(bytes, digest))
      for (const { collection, id, locale, path } of changedTargets) {
        const localized = locale === undefined ? {} : { locale }
        if (draftFiles.get(path) === undefined) remove.push(path)
        else {
          const { bytes, parsed } = readByPath.get(path)!
          if (parsed?.issues) {
            invalid.push({ collection: collection.name, id, path, issues: parsed.issues })
            continue
          }
          const metadata = draft.metadata?.get(path)
          put[path] = metadata ? { content: bytes, metadata } : bytes
        }
        documents.push({ collection: collection.name, id, ...localized, change: visibleDigest(published, path) === null ? "add" : visibleDigest(draft, path) === null ? "delete" : "update" })
      }
      if (invalid.length) throw contentInvalidDocuments("publish", invalid)
      if (!documents.length) return { revision: null, documents: [] }
      await markPublishedRenames(documents, (collection, locale, added, deleted) => {
        if (!publishOptions.requireRenamePairs) return draftRenames(collection, locale, [...added], deleted)
        const runtime = requireCollection(collection)
        const draftEntries = runtime.entries(draft.files, locale)
        const publishedEntries = published ? runtime.entries(published.files, locale) : new Map<string, CollectionEntry>()
        return draftRenames(collection, locale, [...draftEntries.keys()].filter(id => !publishedEntries.has(id)), new Set([...publishedEntries.keys()].filter(id => !draftEntries.has(id))))
      })
      const commitMessage = publishOptions.message ?? `Publish ${documents.length} Content document${documents.length === 1 ? "" : "s"}`
      const commitMetadata = writeMetadata(publishOptions.metadata, {
        action: "publish",
        draft: draftHead.id,
        documents: documents.map(({ collection, id, locale, renamedFrom, change }) => ({ collection, id, ...(locale === undefined ? {} : { locale }), ...(renamedFrom === undefined ? {} : { renamedFrom }), ...(change === "delete" ? { removed: true } : {}) })),
        ...(schedule ? { schedule } : {}),
      })
      /** Commit the changes to `published`, or to a branch with a pull request into it. */
      const land = async (ifHeads: { draft: string } | undefined): Promise<ContentPublishResult> => {
        if (options.publish !== "pr") {
          const revision = await contentWrites.run("publish", () => retained.commit({
            ref: "published",
            ifHead: publishedHead?.id ?? null,
            ...(ifHeads ? { ifHeads } : {}),
            changes: { put, delete: remove },
            message: commitMessage,
            metadata: commitMetadata,
          }))
          return { revision, documents }
        }
        if (!retained.openPullRequest) {
          throw contentErrorDiagnostics.CONTENT_PUBLISH_PR_UNSUPPORTED({ workspace: workspaceName })
        }
        const pending = await pendingPublishes()
        const clashes = documents.flatMap(({ collection, id, locale }) => {
          const request = pending.get(requireCollection(collection).pathFor(id, locale))
          return request ? [{ collection, id, ...request }] : []
        })
        if (clashes.length) {
          const lines = clashes.map(({ collection, id, number, url }) => `- ${collection}/${id}: pull request #${number} (${url})`)
          throw contentErrorDiagnostics.CONTENT_R0017({ message: `[vitehub] publish() published nothing, because open pull requests already publish these documents:\n${lines.join("\n")}\nMerge or close the pull request, then publish again.` })
        }
        const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14)
        const branch = `${publishBranchPrefix}${draftHead.id.slice(0, 7)}-${stamp}-${randomUUID()}`
        const revision = await contentWrites.run("publish", () => retained.commit({
          ref: branch,
          ifHead: null,
          ...(publishedHead ? { startFrom: publishedHead.id } : {}),
          ...(ifHeads ? { ifHeads } : {}),
          changes: { put, delete: remove },
          message: commitMessage,
          metadata: commitMetadata,
        }))
        const lines = documents.map(({ collection, id, locale, change }) => `- ${markdownCode(`${collection}/${id}${locale === undefined ? "" : ` (${locale})`}`)} (${change})`)
        let pullRequest
        try {
          pullRequest = await retained.openPullRequest({
            head: branch,
            base: "published",
            reservation: { headPrefix: publishBranchPrefix, paths: documents.map(({ collection, id, locale }) => requireCollection(collection).pathFor(id, locale)) },
            title: pullRequestTitle(commitMessage),
            body: `${lines.join("\n")}\n\nMessage:\n\n${markdownFence(commitMessage)}\n\nPublished from the Content draft ${markdownCode(draftHead.id.slice(0, 7))}. The documents go live when this pull request merges.`,
            deleteHeadOnFailure: true,
          })
        }
        catch (error) {
          if (isWorkspaceConflict(error) && conflictRef(error) === "pull-request") {
            throw contentErrorDiagnostics.CONTENT_R0017({ message: error instanceof Error ? error.message : String(error) })
          }
          throw error
        }
        return { revision, documents, pullRequest: { number: pullRequest.number, url: pullRequest.url }, pending: true }
      }
      const release = await acquireMutation()
      let result: ContentPublishResult
      try {
        const latestDraftHead = await retained.head({ ref: "draft" })
        let draftExpectation: { draft: string } | undefined = draftHead ? { draft: draftHead.id } : undefined
        if ((latestDraftHead?.id ?? null) !== (draftHead?.id ?? null)) {
          const latestDraft = latestDraftHead ? await openRevision(latestDraftHead) : undefined
          const moved = expectations?.some(({ path, digest }) => visibleDigest(latestDraft, path) !== (digest ?? null)) ?? true
          if (moved) throw contentConflict("[vitehub] The draft Content changed before publish().", {
            ref: "draft", expected: draftHead?.id ?? null, actual: latestDraftHead?.id ?? null,
            ...(expectations ? { documents: expectations.map(({ collection, id, path, digest }) => ({
              collection: collection.name, id, expected: digest ?? null, actual: visibleDigest(latestDraft, path),
            })) } : {}),
          })
          draftExpectation = undefined
        }
        if (beforeCommit && !await beforeCommit()) throw contentScheduleCancelled()
        result = await land(draftExpectation)
      }
      catch (error) {
        if (expectations && isWorkspaceConflict(error) && conflictRef(error) === "draft") {
          const actualHead = await retained.head({ ref: "draft" })
          const actualDraft = actualHead ? await openRevision(actualHead) : undefined
          const moved = expectations.some(({ path, digest }) => visibleDigest(actualDraft, path) !== (digest ?? null))
          if (!moved) {
            if (beforeCommit && !await beforeCommit()) throw contentScheduleCancelled()
            result = await land(undefined)
          }
          else throw contentConflict("[vitehub] The draft Content changed before publish().", {
            ref: "draft", documents: expectations.map(({ collection, id, path, digest }) => ({
              collection: collection.name, id, expected: digest ?? null, actual: visibleDigest(actualDraft, path),
            })),
          })
        }
        else if (isWorkspaceConflict(error) && conflictRef(error) === "published" && publishOptions.ifHead === undefined && attempt < maxCommitAttempts) continue
        else throw error
      }
      finally { release() }
      if (options.publish === "pr") return result
      try {
        await events.published(result, ({ collection, id, locale }) => requireCollection(collection).pathFor(id, locale))
      }
      finally {
        const cache = await dropTags(options.invalidate, publishedTags(options.tenant ?? null, result.documents))
        if (cache) result = { ...result, cache }
      }
      return result
    }
  }

  /** The routes of one ref head: app path to document, the first collection winning. Built once per head. */
  const routeIndexes = new BoundedCache<Promise<ReadonlyMap<string, ContentResolved>>>(8)

  async function resolve(path: string, resolveOptions: ContentResolveOptions = {}): Promise<ContentResolved | null> {
    if (String(path) !== path) throw contentErrorDiagnostics.CONTENT_RESOLVE_PATH_INVALID()
    const target = normalizeRoute(path)
    const frame = resolveOptions.ref === undefined ? previewFrame() : undefined
    if (frame) {
      const match = await collections.get(frame.collection)?.resolveFrame(target)
      if (match) return match
    }
    const state = await refState(assertRef(resolveOptions.ref, defaultRef()))
    if (!state.opened) return null
    const opened = state.opened
    const index = await memoize(routeIndexes, opened.key, async () => {
      const routes = new Map<string, ContentResolved>()
      for (const collection of collections.values()) {
        if (!collection.routes) continue
        for (const [route, id, locale] of await collection.routes(opened)) {
          const key = normalizeRoute(route)
          if (!routes.has(key)) routes.set(key, { collection: collection.name, id, ...(locale === undefined ? {} : { locale }) })
        }
      }
      return routes
    })
    const found = index.get(target)
    return found ? { ...found } : null
  }


  const { historicalId, documentRevisions, draftRenames, contentHistory } = createCollectionRevisions(history, requireCollection, name => collections.has(name))

  const sessions = createContentSessions({
    workspace: workspaceName,
    ...(options.tenant === undefined ? {} : { tenant: options.tenant }),
    collection: name => requireCollection(name).sessionCollection,
  })
  /** The sessions of the tenants whose outside Workspace commits the plugin checks. */
  const partitionSessions = new BoundedCache<typeof sessions>(64)
  function sessionsOf(partition: string | undefined): typeof sessions {
    if (partition === undefined) return sessions
    const cached = partitionSessions.get(partition)
    if (cached) return cached
    const created = createContentSessions({ workspace: workspaceName, tenant: partition, collection: name => requireCollection(name).sessionCollection })
    partitionSessions.set(partition, created)
    return created
  }

  /** Every file of a revision on the `schedules` or `trash` ref, with a reader. */
  async function openAllFiles(revision: WorkspaceRevision) {
    const opened = await openRevision(revision, "all")
    return { files: opened.files, read: (path: string) => readText(opened, path) }
  }

  const schedules = createContentSchedules({
    history,
    open: openAllFiles,
    expectations: (method, expect) => expectationTargets(method, expect).map(({ collection, id, digest }) => ({ collection: collection.name, id, digest: digest ?? null })),
    digests: async (expect: readonly ContentScheduledDocument[]) => {
      const [draft, published] = await Promise.all([refState("draft"), refState("published")])
      return expect.map(({ collection, id }) => {
        const path = requireCollection(collection).pathFor(id)
        return { draft: draft.opened?.files.get(path) ?? null, published: published.opened?.files.get(path) ?? null }
      })
    },
    mismatch: mismatchError,
    validate: async (expect: readonly ContentScheduledDocument[]) => {
      const draft = await refState("draft")
      const invalid: ContentInvalidDocument[] = []
      for (const { collection: name, id } of expect) {
        const collection = requireCollection(name)
        const path = collection.pathFor(id)
        const digest = draft.opened?.files.get(path)
        if (!draft.opened || digest === undefined) continue
        const parsed = await collection.parseText(await readText(draft.opened, path))
        if (parsed.issues) invalid.push({ collection: name, id, path, issues: parsed.issues })
      }
      if (invalid.length) throw contentInvalidDocuments("schedule", invalid)
    },
    publish: async (scheduled, beforeCommit) => await publish({
      expect: scheduled.expect,
      ...(scheduled.message === undefined ? {} : { message: scheduled.message }),
      ...(scheduled.metadata === undefined ? {} : { metadata: scheduled.metadata }),
    }, scheduled.id, beforeCommit),
    metadata: writeMetadata,
  })

  const trash = createContentTrash({
    workspace: workspaceName,
    supported: supportsScheduling,
    history,
    open: openAllFiles,
    draftFiles: async () => (await refState("draft")).opened?.files ?? new Map(),
  })

  function comarkSource(name: string): ContentHistorySource {
    const collection = requireCollection(name)
    return createComarkHistorySource({
      assertRef,
      comarkSchema: collection.comarkSchema,
      idFor: collection.idFor,
      match: collection.compiled.match,
      name,
      preload,
      readText,
      ref: "published",
      refState,
    })
  }

  async function pathDigest(view: WorkspaceRevisionView, path: string): Promise<string | null> {
    const entry = await view.stat(path).catch((error: unknown) => {
      if (error instanceof ViteHubError && error.code === "WORKSPACE_NOT_FOUND") return undefined
      throw error
    })
    return entry?.type === "file" ? entry.digest ?? await sha256(await view.readFile(path)) : null
  }

  async function draftDigests(paths: readonly string[]): Promise<Array<string | null>> {
    if (options.base) {
      const files = (await refState("draft")).opened?.files
      return paths.map(path => files?.get(path) ?? null)
    }
    const retained = await history()
    const head = await retained.head({ ref: "draft" }) ?? await retained.head({ ref: "published" })
    const view = head && await revisionView(head.id)
    return await Promise.all(paths.map(async path => view ? await pathDigest(view, path) : null))
  }

  async function headId(ref: ContentRef): Promise<string | null> {
    const retained = await history()
    return (await retained.head({ ref }) ?? (ref === "draft" ? await retained.head({ ref: "published" }) : null))?.id ?? null
  }

  // SAFETY: Tenants live in the Content Workspace that this runtime already opens by name.
  const partitionsWorkspace = () => openWorkspaceFiles(workspaceName as never, { mode: "write" })
  return {
    partitions: {
      list: async options => await partitionsWorkspace().listPartitions(options),
      remove: async partition => await partitionsWorkspace().deletePartition(partition),
    },
    collections: new Map([...collections].map(([name, runtime]) => [name, runtime.collection])),
    collection: name => requireCollection(name).collection,
    async draftDigest(name, id, sourceState) {
      const collection = requireCollection(name)
      const paths = (collection.locales ?? [undefined]).map(locale => collection.pathFor(id, locale))
      if (options.markdownDependencies) return await sha256(JSON.stringify([name, id, await previewKey(), sourceState]))
      const digests = await draftDigests(paths)
      return digests.some(digest => digest !== null) ? digests.map(digest => digest ?? "none").join(".") : null
    },
    async documentDraftDigest(name, id) {
      const collection = requireCollection(name)
      const [digest] = await draftDigests([collection.pathFor(id, collection.locales?.[0])])
      return digest ?? null
    },
    async indexedDocuments(name, ref) {
      const collection = requireCollection(name)
      const state = await refState(ref)
      return { revision: state.revision?.id ?? null, items: state.opened ? await collection.index(state.opened) : [] }
    },
    publish,
    resolve,
    supportsScheduling,
    schedule: async (scheduleOptions) => {
      await requireScheduleStore()
      return await schedules.schedule(scheduleOptions)
    },
    schedules: schedules.schedules,
    unschedule: schedules.unschedule,
    publishDue: schedules.publishDue,
    trash: () => trash.list(),
    purgeTrash: trash.purgeOlder,
    revisions: documentRevisions,
    history: contentHistory,
    comarkSource,
    events: options.base ? withBasePublishes(events, options.base) : events,
    head: async ref => options.base ? (await refState(ref)).opened?.key ?? null : await headId(ref),
    published: async (name, id, locale) => isolated(await requireCollection(name).readShared(id, { ref: "published", ...(locale === undefined ? {} : { locale }) }, false)),
    base,
    overrides: name => collections.get(name)?.overridable === true,
    async checkDocuments(name, revision, canRead) {
      const collection = requireCollection(name)
      const opened = await openRead(revision, options.base, openRevision, overlays)
      const found = (collection.locales ?? [undefined]).flatMap(locale => [...collection.entries(opened.files, locale)].map(([id, entry]) => ({ id, entry, locale })))
      const allowed = canRead ? await mapWithLimit(found, 8, ({ id }) => canRead(id)) : undefined
      const readable = allowed ? found.filter((_document, index) => allowed[index]) : found
      await preload(opened, readable.map(({ entry }) => entry.path))
      return await mapWithLimit(readable, 8, async ({ id, entry, locale }) => {
        const { issues } = await collection.parseEntry(opened, entry)
        return { id, path: entry.path, ...(locale === undefined ? {} : { locale }), text: await readText(opened, entry.path), ...(issues ? { issues } : {}) }
      })
    },
    sessions: {
      report: sessions.report,
      acquire: sessions.acquire,
      release: sessions.release,
      list: sessions.list,
    },
    dispose() {
      events.clear()
      plugin()
    },
  }
}

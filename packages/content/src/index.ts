import { isPlainRecord } from "@vite-hub/internal/object"
import { readConsoleContentAccess } from "@vite-hub/internal/console"

import { warnDiagnostic } from "./diagnostic-log.ts"
import { dropTags, publishedTags } from "./tags.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { buildArtifact } from "comark-content"
import comarkUi from "comark-ui/html"
import json from "comark-content/plugins/json"
import yaml from "comark-content/plugins/yaml"

import type {
  Cache,
  CacheArtifactOptions,
  ContentFile,
  ComarkContent,
  ContentOptions,
  ContentPlugin,
  Source as ComarkContentSource,
} from "comark-content"
import type { ContentListFile, ContentRegistry, RegistryData, SourceData } from "comark-content"
import { contentHub } from "./content-hub.ts"
import type { ContentHub } from "./content-hub.ts"
import { checkContentDocuments, contentCheckResult, parseContentFiles } from "./check.ts"
import { checkContentCollections } from "./check-collections.ts"
import type { ContentCheckFinding, ContentCheckInput, ContentCheckOptions, ContentCheckResult } from "./check.ts"
import { contentSource, contentSourceKeys, contentSourceKind, contentSourceNeedsExposureChoice, contentSourceRoute, contentSourceUrl, createContentInstance, createContentMarkdownParser, tenantContentCache } from "./content-source.ts"
import { createContentRouteIndex } from "./route-index.ts"
import { withSourcePathRules } from "./source-paths.ts"
import { contentBlockMarks } from "./block-marks.ts"
import { setContentSnapshotTargets, takeContentSnapshots } from "./snapshots.ts"
import { createContentHistory } from "./history.ts"
import type { ContentHistoryOptions, ContentHistoryResult } from "./history.ts"
import { createContentSourceHeads } from "./source-heads.ts"
import { createContentReadScope } from "./read-scope.ts"
import type { ContentSourceHeads } from "./source-heads.ts"
import type { ContentSourceRef } from "./source-refs.ts"
import type { ContentSnapshotTarget } from "./snapshots.ts"
import { contentMarkdownPreset } from "./html.ts"
import { collectionPathsOverlap, contentDocumentUrl, documentsRuntimeOf, isContentCollectionDefinition, parseDocumentFile, registerContentCollectionsRuntime } from "./documents.ts"
import { assertContentReferenceTargets } from "./reference.ts"
import { contentExtendsRemovedError, contentStoreDefaults, contentStoreTypeOf } from "./store-options.ts"
import { contentDocumentOperations, contentPublishDueSweep, createContentTenants } from "./tenants.ts"
import type { ContentDocumentOperations, ContentTenants } from "./tenants.ts"
import { contentBoundRuntime, contentRequestOperations, contentRequestRuntime, contentTenantRoot, createContentTenantRequests, operationTenant, serveContentTenant, setContentTenantRequests } from "./tenant-request.ts"
import type { ContentHost, contentRequestRuntimeKey, contentRootKeys, ContentTenantsOptions } from "./tenant-request.ts"
import { createCollectionHubs } from "./collection-hubs.ts"
import type { CollectionHubs } from "./collection-hubs.ts"
import type { ContentStoreOptions } from "./store-options.ts"
import { contentPreviewTenant, createContentPreview, createRequestScope } from "./preview.ts"
import { contentRefTokenParameter } from "./preview-parameters.ts"
import { parseContentPreviewPath, previewLink, previewLinkQuery, previewResponse, requestWithUrl, rewriteContentLinks } from "./ref-routes.ts"
import type { ContentPreviewLink, ContentPreviewLinkAccess, ContentSourcePreview, ContentSourcePreviewRoutes } from "./ref-routes.ts"
import { contentLabel, contentMarkdownCopy, contentMarkdownCopyExists, contentMarkdownCopyPage, contentRoutedPages, contentSitemapEntries, markdownPrefix, normalizeSeoOptions, renderContentRobots, renderMarkdownCopy, siteOrigin } from "./sitemap.ts"
import { contentPageCharacters, contentPageKey, contentPagePath, contentPagesLimit, contentPageSummary, registerContentPageCatalog } from "./mcp.ts"
import { contentSearchSections } from "./search-sections.ts"
import { contentRssChannel, contentRssItems, contentRssLimit, renderContentRss } from "./rss.ts"
import { contentLlmsFile, createLlmsFullCache } from "./llms.ts"
import { contentReadDenied, contentReadGated, contentReadResponse } from "./read-gate.ts"
import { contentRouteLogger, withContentRouteErrors } from "./route-errors.ts"
import type { ContentHandlerOptions, ContentReadAccess } from "./read-gate.ts"
import type { ContentLlmsOptions } from "./llms.ts"
import type {
  AnyContentCollection,
  ContentCollection,
  ContentPublishPreview,
  ContentPublishOptions,
  ContentResolved,
  ContentResolveOptions,
  ContentPublishResult,
  ContentInvalidate,
  ContentRef,
  ContentRevisionsOptions,
  ContentRevisionsResult,
  ContentSingleton,
} from "./collections-types.ts"
import type { ContentSourceCommits, ContentSourceInput } from "./content-source.ts"
import type { ContentSearchSectionsOptions, ContentSourceSearchSection } from "./search-sections.ts"
import type { ContentCollectionDefinition, DocumentsDefinition, SingletonDefinition } from "./documents.ts"
import type { ContentPreview } from "./preview.ts"
import type { ContentPublishDueOptions, ContentPublishDueResult, ContentSchedule, ContentScheduleOptions, ContentSchedulesOptions, ContentUnscheduleOptions } from "./schedules.ts"
import type { ContentPurgeTrashOptions, ContentTrashEntry } from "./trash.ts"
import type { ContentPageMarkdown, ContentPageSummary, ContentPagesOptions } from "./mcp.ts"
import type { ContentDocumentCopyRenderer, ContentRoutedPage, ContentSitemapEntry, ContentSitemapOptions, DefineContentSeoOptions } from "./sitemap.ts"
import type { ContentCollectionsRuntime, ContentHistorySource } from "./collections-types.ts"
import type { ContentCollectionsOptions } from "./collections-runtime.ts"
import type { ContentMissingReference, ContentMissingReferencesOptions, ContentReference, ContentReferencesOptions, ContentReferrer, ReferenceReadPolicy } from "./reference.ts"
import type { ContentSessions } from "./sessions.ts"
export { contentSource } from "./content-source.ts"
export { contentCheckLimits, contentCheckRules } from "./check.ts"
export type { ContentCheckCode, ContentCheckFinding, ContentCheckOptions, ContentCheckResult, ContentCheckRule, ContentCheckSeverity } from "./check.ts"
export { defineContentTypesPlugin, generateContentTypes } from "./types.ts"
export type { ContentTypesHost, ContentTypesOptions } from "./types.ts"
/** Comark's registry interfaces. Generated Content types extend them through this module. */
export type { ContentListFile, ContentPathsRegistry, ContentRegistry, QueryRowBase } from "comark-content"
export { buildContentSnapshots, registerContentSnapshots } from "./snapshots.ts"
export type { BuiltContentCommit, BuiltContentSnapshot, ContentCommitSnapshotIndex, ContentSnapshot, ContentSnapshotIndex, ContentSnapshotLoader } from "./snapshots.ts"
export { renderContentHtml } from "./html.ts"
export type { ContentHtmlOptions } from "./html.ts"
export { defineContentChangesHandler } from "./changes.ts"
export type { ContentHandlerOptions, ContentReadAccess } from "./read-gate.ts"
export { contentKeyVariable, contentPreviewCookieName, contentPreviewFrameParameter, contentPreviewPublishedParameter, contentRefTokenParameter, defineContentPreviewPlugin } from "./preview.ts"
export type { ContentPreview, ContentPreviewCookie, ContentPreviewDocument, ContentPreviewEvent, ContentPreviewFrame, ContentPreviewFrameOptions, ContentPreviewHost, ContentPreviewHostLoader, ContentPreviewOptions, ContentPreviewPluginOptions, ContentPreviewToken } from "./preview.ts"
export { contentScheduleOverdueMs, contentSchedulesRef, contentTrashRef } from "./defaults.ts"
export type { ContentPurgeTrashOptions, ContentTrashEntry } from "./trash.ts"
export type { ContentDocumentSchedule, ContentPublishDueOptions, ContentPublishDueResult, ContentSchedule, ContentScheduledDocument, ContentScheduleFailure, ContentScheduleOptions, ContentSchedulesOptions, ContentScheduleStatus, ContentUnscheduleOptions } from "./schedules.ts"
export type { ContentSourceInput, ContentSourceMarkdown, ContentSourceMarkdownPage, ContentSourceOptions, ContentSourceReader, ContentSourceSeo } from "./content-source.ts"
export { registerContentKV } from "./kv.ts"
export type { ContentKV } from "./kv.ts"
export type { ContentHistoryEntry, ContentHistoryOptions, ContentHistoryResult } from "./history.ts"
export type { ContentSourceHead, ContentSourceHeadDiagnostic, ContentSourceHeads, ContentSourceView, ContentSourceWebhookDelivery, ContentPrewarmJob } from "./source-heads.ts"
export { contentGitHubWebhookRoute, contentPrewarmQueueName, defineContentGitHubWebhookHandler, prewarmContentPage } from "./github-webhook.ts"
export type { ContentGitHubWebhookOptions } from "./github-webhook.ts"
export { defineContentPreviewRoutesPlugin, parseContentPreviewPath, rewriteContentLinks } from "./ref-routes.ts"
export type { ContentPreviewAppConfig, ContentPreviewLink, ContentPreviewLinkAccess, ContentPreviewLinks, ContentPreviewLinksOptions, ContentPreviewPath, ContentPreviewRouteKind, ContentPreviewRoutesHost, ContentPreviewRoutesHostLoader, ContentPreviewRoutesPluginOptions, ContentSourcePreview, ContentSourcePreviewRoutes } from "./ref-routes.ts"
export type { ContentSourcePull, ContentSourceRef, ContentSourceRefKind } from "./source-refs.ts"
export type { ContentSourceAccess, ContentSourceAllowReason, ContentSourceDenyReason } from "./source-access.ts"
export type { ContentStoreOptions } from "./store-options.ts"
export type { ContentTenants } from "./tenants.ts"
export type { ContentHost, ContentTenantsOptions } from "./tenant-request.ts"
export { contentSessionTimeouts } from "./defaults.ts"
export type {
  ContentDocumentSessions,
  ContentSession,
  ContentSessionAcquireOptions,
  ContentSessionOptions,
  ContentSessionReleaseOptions,
  ContentSessionReportOptions,
  ContentSessions,
  ContentSessionUser,
} from "./sessions.ts"
export { optional } from "./documents.ts"
export { color } from "./color.ts"
export type { ContentColorField } from "./color.ts"
export { markdown } from "./markdown-field.ts"
export type { ContentMarkdownField } from "./markdown-field.ts"
export { contentSeoLengths, seo } from "./seo.ts"
export { reference } from "./reference.ts"
export type { ContentMissingReference, ContentMissingReferencesOptions, ContentReference, ContentReferenceField, ContentReferenceHint, ContentReferenceOptions, ContentReferencesOptions, ContentReferrer } from "./reference.ts"
export { file, image } from "@vite-hub/blob"
export type { BlobReference, BlobReferenceOptions } from "@vite-hub/blob/types"
export type { ContentSeo, ContentSeoField, ContentSeoHint, ContentSeoOptions } from "./seo.ts"
export { contentHead, defaultContentImageUrl } from "./head.ts"
export { contentSearchSections } from "./search-sections.ts"
export type { ContentSearchSection, ContentSearchSectionsOptions, ContentSourceSearchSection } from "./search-sections.ts"
export { contentField, contentFieldAttribute, formatContentField, parseContentField } from "./field.ts"
export type { ContentFieldAddress } from "./field.ts"
export type {
  ContentHead,
  ContentHeadCollection,
  ContentHeadDefaults,
  ContentHeadDocument,
  ContentHeadLink,
  ContentHeadMeta,
  ContentHeadOptions,
  ContentHeadScript,
  ContentHeadSite,
} from "./head.ts"
export { renderContentRobots, renderContentSitemap } from "./sitemap.ts"
export { defineContentLlmsHandler, defineContentRobotsHandler, defineContentRssHandler, defineContentSitemapHandler } from "./seo-handlers.ts"
export type { ContentMarkdownOptions, ContentRssOptions, ContentSitemapEntry, ContentSitemapOptions, DefineContentLlmsOptions, DefineContentSeoOptions } from "./sitemap.ts"
export { renderContentRss } from "./rss.ts"
export { defineContentMcpHandler } from "./mcp.ts"
export type { ContentMcpOptions, ContentPageMarkdown, ContentPageSummary, ContentPagesOptions } from "./mcp.ts"
export type { ContentRssChannel, ContentRssItem } from "./rss.ts"
export { renderContentLlms, renderContentLlmsFull, renderContentSitemapMarkdown } from "./llms.ts"
export type { ContentLlmsFile, ContentLlmsLink, ContentLlmsOptions, ContentLlmsPage, ContentLlmsSection, ContentLlmsSectionsContext, ContentSitemapMarkdownPage } from "./llms.ts"
export { acceptsMarkdown, defineContentMarkdownHandler, renderContentMarkdownNotFound } from "./markdown-negotiation.ts"
export type { ContentMarkdownErrorLink, ContentMarkdownHandlerOptions, ContentMarkdownRuntime, ContentMiddleware } from "./markdown-negotiation.ts"
export type {
  ContentCollectionDefinition,
  ContentDocumentMarkdownPage,
  ContentDocumentUrl,
  ContentEditingOptions,
  ContentField,
  ContentFieldIssue,
  ContentFields,
  ContentFieldsInput,
  ContentFieldsOutput,
  ContentFormat,
  ContentLabel,
  ContentMarkdownCopy,
  DocumentComponent,
  DocumentComponentMediaProp,
  DocumentComponentProp,
  SingletonDefinition,
  SingletonOptions,
  DocumentsDefinition,
  DocumentsOptions,
} from "./documents.ts"
export type {
  AnyContentCollection,
  ContentAlternate,
  ContentCollection,
  ContentDerivedFrom,
  ContentDocument,
  ContentDocumentState,
  ContentDocumentStatus,
  ContentDocumentSummary,
  ContentListOptions,
  ContentPage,
  ContentPublishedDocument,
  ContentPublishExpectation,
  ContentPublishMismatch,
  ContentPublishOptions,
  ContentResolved,
  ContentResolveOptions,
  ContentPublishPreview,
  ContentPublishResult,
  ContentInvalidate,
  ContentPublishCache,
  ContentPullRequest,
  ContentRawDocument,
  ContentReadOptions,
  ContentRebaseResult,
  ContentRef,
  ContentRenameOptions,
  ContentRevisionsOptions,
  ContentRevision,
  ContentRevisionsResult,
  ContentSaveInput,
  ContentSingleton,
  ContentStatusOptions,
  ContentTranslationState,
  ContentWriteOptions,
} from "./collections-types.ts"

/** A Fetchable route: mount it on a Nitro or H3 route, or call `fetch(request)` directly. */
export interface ContentHandler {
  fetch(request: Request): Promise<Response>
}


type PluginMethods<TPlugin> = TPlugin extends ContentPlugin<infer TMethods, any> ? TMethods : unknown
type UnionToIntersection<T> = (T extends unknown ? (value: T) => void : never) extends (value: infer TIntersection) => void
  ? TIntersection
  : never
type ContentMethods<TPlugins extends ReadonlyArray<ContentPlugin<any, any>>> =
  TPlugins["length"] extends 0 ? unknown : UnionToIntersection<PluginMethods<TPlugins[number]>>

/**
 * What a Content surface asks permission for. `read` is a request to a reader of published documents and Sources:
 * `/api/content/**`, the sitemap, RSS, `llms.txt`, Markdown copies, `/mcp`, and preview URLs. `read-draft` opens collections and their drafts, such as in the Console. `write`
 * saves or removes documents, and `publish` publishes them.
 */
export type ContentAction = "read" | "read-draft" | "write" | "publish"

/** The signed-in Auth user a surface passes to `authorize`, such as the Auth session user. */
export type ContentUser = Record<string, unknown>

/** The Actor of an Agent Invocation. It has the shape of an Agent Actor, so Content does not depend on the Agent package. */
export interface ContentActor {
  id: string
  kind?: "anonymous" | "chat" | (string & {})
  label?: string
  meta?: Record<string, unknown>
}

/**
 * The target of a Content action. `read` targets every published Source and collection at once, as a reader such as
 * `/api/content/**` or `/llms-full.txt` does, so it has no `collection`. The other actions target one collection.
 */
export type ContentActionTarget<TCollection extends string = string> =
  | { action: "read", collection?: undefined, id?: undefined }
  | {
    action: Exclude<ContentAction, "read">
    collection: TCollection
    /** The document, when the action targets one. */
    id?: string
  }

export type ContentAuthorizeContext<TCollection extends string = string> = ContentActionTarget<TCollection> & {
  /** The signed-in Auth user, or null. An Agent passes the Auth user its Actor stands for, when there is one. */
  user: ContentUser | null
  /** The invoking Actor when an Agent makes the call, otherwise undefined. */
  actor?: ContentActor
  /** The tenant of `content.tenant(id)`, or null for the base content. */
  tenant: string | null
}

/** What `content.can()` takes. `user` defaults to null, so an Agent without an Auth user passes only `actor`. */
export type ContentCanContext<TCollection extends string = string> = ContentActionTarget<TCollection> & {
  user?: ContentUser | null | undefined
  actor?: ContentActor
}

/**
 * Decide whether a user or an Agent Actor may take a Content action. Every reader of published Content asks it for
 * `read`: `/api/content/**`, the SEO routes except `robots.txt`, and preview URLs.
 * Surfaces such as the Console editor and the Content Agent Capability call it through `content.can()`. The runtime
 * methods themselves are trusted server API and do not.
 */
export type ContentAuthorize<TCollection extends string = string> =
  (context: ContentAuthorizeContext<TCollection>) => boolean | Promise<boolean>

export const authorizeConsoleContent: ContentAuthorize = ({ user, actor, action }) => {
  if (!user || actor) return false
  const access = readConsoleContentAccess(user)
  return access === "write" || (access === "edit" && action !== "publish") || (access === "read" && (action === "read" || action === "read-draft"))
}

type ContentCollections = Record<string, ContentCollectionDefinition<any>>
type CollectionName<TCollections> = Extract<keyof TCollections, string>
type CollectionOf<TDefinition> =
  TDefinition extends SingletonDefinition<infer TFields> ? ContentSingleton<TFields>
    : TDefinition extends DocumentsDefinition<infer TFields> ? ContentCollection<TFields>
      : AnyContentCollection

export type DefineContentOptions<
  TPlugins extends ReadonlyArray<ContentPlugin<any, any>> = ReadonlyArray<ContentPlugin<any, any>>,
  TCollections extends ContentCollections = ContentCollections,
> = Omit<ContentOptions, "basePath" | "plugins" | "source" | "sources" | "markdown"> & {
  plugins?: TPlugins
  /**
   * Comark parser options. `plugins` add to Content's Comark UI preset, and a plugin with a preset plugin's name
   * replaces it. `preset: false` parses with `plugins` alone, for an app that brings its own Comark UI configuration.
   */
  markdown?: NonNullable<ContentOptions["markdown"]> & { preset?: false }
  /**
   * The `/api/content/**` route. `true` (default) serves it. `false` serves no `/api/content/**`, and keeps server
   * methods, Console editing, and the other readers available.
   */
  route?: boolean
  /**
   * Who reads published Content through the generated readers: `/api/content/**`, the `seo` routes, Markdown copies,
   * `/mcp`, and preview URLs. Without it, each request to them except `robots.txt` asks `authorize` with
   * `action: "read"`; without a policy they serve everyone. `"public"` serves all of them to everyone without asking
   * `authorize`. It does not open writes or publishing: `authorize` still decides those. A `github()` Source can read
   * a private repository with a token, so with one, set `authorize` or `access: "public"`.
   */
  access?: "public"
  /** One read-only Source, served as the `default` instance. */
  source?: ContentSourceInput
  /** Named read-only Sources. Each name becomes a Content instance. */
  sources?: Record<string, ContentSourceInput>
  /**
   * Where `collections` live when the app sets no `workspace`: the Blob + Database store (default), or a GitHub
   * repository. Use literal values, so the build can read them without running the file. Do not pass both `store` and
   * `workspace`.
   */
  store?: ContentStoreOptions
  /**
   * The app's own Workspace for `collections`. It needs retained history, such as the Blob + Database Store. Without it,
   * `collections` use the default store of `@vite-hub/cms`.
   */
  workspace?: string
  /**
   * Editable collections, `documents()`, and singletons, `singleton()`. Each name becomes a Content instance that
   * serves the `published` ref.
   */
  collections?: TCollections
  /**
   * Drops cached entries by tag after a publish, such as `invalidateTag` from `vite-hub/cache`. Called with the
   * collection tag and one tag per published document, 100 at a time, and once more for a batch that throws. When this instance sees a new
   * published head it did not write, such as a merge with `publish: 'pr'`, it runs with the tags of the documents that
   * changed.
   */
  invalidate?: ContentInvalidate
  /** Initial published files by collection path. Applied once when neither draft nor published history exists. */
  seed?: Readonly<Record<string, string>>
  /**
   * Set "console" to use the Content permissions of a signed member or the local developer on a development server.
   * For app users or Agents, pass a function such as `cmsContentAuthorize` from `vite-hub/cms/access` for the CMS roles. Without
   * it, `content.can()` denies every action.
   */
  authorize?: "console" | ContentAuthorize<CollectionName<TCollections>>
  /** Opt in to `content.render` for callers allowed to see every draft, even those denied by document-level policy. */
  authorizeDraftRender?: (caller: Pick<ContentAuthorizeContext, "user" | "actor" | "tenant">) => boolean | Promise<boolean>
  /**
   * Separate content per tenant, in Workspace partitions of the Blob + Database store. `content.tenant(id)` opens one,
   * and `content` itself has no reads. With `resolve`, the generated routes serve the tenant of each request, and
   * `content.forRequest(request)` opens it.
   */
  tenants?: true | ContentTenantsOptions
  /**
   * Live co-editing of Markdown documents through Realtime. `auto` (default) turns it on when Realtime is enabled and
   * the host has a room authority, such as a Node server or Cloudflare Durable Objects; the room then holds the edit
   * lease for everyone in it. Other hosts, and `false`, keep one editor at a time.
   */
  live?: "auto" | false
  /**
   * Site-wide SEO routes. `sitemap: true` serves `/sitemap.xml` from the published documents of collections with a
   * `url` and the documents of Sources with a `url`; `robots: true` serves `/robots.txt`; `markdown: true` serves each
   * Markdown document of those collections at its URL plus `.md`, and at its URL for `Accept: text/markdown`;
   * `rss: true` serves `/rss.xml` with the newest Markdown pages; `mcp: true` serves a public read-only MCP server at
   * `/mcp` with `list-pages` and `get-page`; `llms: true` serves `/llms.txt`, `/llms-full.txt`, and `/sitemap.md`.
   * ViteHub generates the routes when this call sets them.
   */
  seo?: DefineContentSeoOptions
  /**
   * Options of `content.check()`. `advance()` runs its error rules before it moves the head of a `github()` Source.
   * `ignoreLinks` names link targets that other routes serve, such as `/docs/*\/diagnostics/**`. `site` defaults to
   * `seo.site`.
   */
  check?: ContentCheckOptions
  /**
   * Serve each allowed ref of the `github()` Source at a URL: `/tree/<branch>/-/<path>`, `/blob/<sha>/<path>`, and
   * `/pr/<number>/<path>`. ViteHub generates the routes when this call sets it. With more than one `github()` Source,
   * name the one to preview: `{ source: "docs" }`.
   */
  previews?: boolean | { source: string }
}

/** The members that `defineContent({ tenants })` keeps on `content`. Every other member reads one tenant. */
export type ContentRootKey = typeof contentRootKeys[number]

/**
 * The content of one tenant, or the base content: what `content.tenant(id)`, `content.base`, and
 * `content.forRequest(request)` return. It has the document operations and every read, such as `list()`, `get()`,
 * `sitemap()`, and `history()`. `tenant` is the tenant id, or null for the base content.
 */
export type ContentTenantRuntime<TCollections extends ContentCollections = ContentCollections, TMethods = unknown> = Omit<ContentRuntime & ContentDocumentsRuntime<TCollections>, Exclude<ContentRootKey, keyof ContentReadAccess | "publishDue">> & TMethods & { readonly tenant: string | null }

/** `content` without `defineContent({ tenants })`: the Sources, the document operations, and every read. */
export type ContentRequestRuntime<TPlugins extends ReadonlyArray<ContentPlugin<any, any>> = [], TCollections extends ContentCollections = ContentCollections> = ContentRuntime & Omit<ContentMethods<TPlugins>, "search"> & ContentDocumentsRuntime<TCollections, Omit<ContentMethods<TPlugins>, "search">>

/**
 * `content` with `defineContent({ tenants })`. It has no reads: open the content of one tenant with `tenant(id)`,
 * `base`, or `forRequest(request)`.
 */
export type ContentTenantRoot<TPlugins extends ReadonlyArray<ContentPlugin<any, any>> = [], TCollections extends ContentCollections = ContentCollections> = Pick<ContentRequestRuntime<TPlugins, TCollections>, ContentRootKey> & { readonly [contentRequestRuntimeKey]: ContentRequestRuntime<TPlugins, TCollections> }

/** Document operations added by `collections`. */
export interface ContentDocumentsRuntime<TCollections extends ContentCollections = ContentCollections, TMethods = unknown> extends Pick<ContentCollectionsRuntime, "checkDocuments"> {
  /** Whether the caller has the separate, unrestricted draft render grant. Defaults to false. */
  canRenderDraft(caller: Pick<ContentAuthorizeContext, "user" | "actor">): Promise<boolean>
  /**
   * Every collection and singleton in definition order, with its `name`, `kind`, `format`, `path`, `fields`, and
   * `schema`. Narrow an entry with `kind`. Empty without `collections`.
   */
  collections(): AnyContentCollection[]
  /** The revision id at the head of a ref, or null before the first revision. It changes with every save and publish. */
  head(ref: ContentRef): Promise<string | null>
  /** Watch new revisions on one ref in this runtime. Returns a function that stops the notifications. */
  onChange(ref: ContentRef, listener: (revision: string) => void): () => void
  /** Open one collection or singleton to list, read, save, remove, restore, and compare documents. */
  collection<TName extends CollectionName<TCollections>>(name: TName): CollectionOf<TCollections[TName]>
  /**
   * The cache tags of a collection, and of one document with `id`, for `defineCachedFunction({ tags })`. A tenant has its
   * own tags, `content@<tenant>:<collection>`.
   */
  tags(collection: CollectionName<TCollections>, id?: string): string[]
  /** Copy draft documents to the `published` ref in one revision. Pass `expect` to publish exactly what was reviewed. */
  publish(options?: ContentPublishOptions<CollectionName<TCollections>>): Promise<ContentPublishResult>
  /** Whether the Workspace store supports scheduled publishing. False for the GitHub store; does not check for a Schedule runner. */
  supportsScheduling(): Promise<boolean>
  /**
   * The document that an app path shows, such as `/blog/hello`, or null. Each `documents()` collection maps a document
   * to a path with its `url`, and a document whose `url` is null does not resolve. A collection without `url` maps the
   * id after a slash, without a trailing `/index`. A query string, a hash, and a trailing slash are ignored. Use it to
   * link a page to its document, for example to an Edit button.
   */
  resolve(path: string, options?: ContentResolveOptions): Promise<ContentResolved<CollectionName<TCollections>> | null>
  /**
   * Publish exactly these reviewed drafts at a later time. The draft digests must match now. At its time,
   * `publishDue()` calls `publish({ expect })`; a draft saved after scheduling makes the schedule `failed` instead.
   */
  schedule(options: ContentScheduleOptions): Promise<ContentSchedule>
  /** Pending, overdue, and failed schedules, earliest first. Schedules that ran are removed; their publish revisions name them. */
  schedules(options?: ContentSchedulesOptions): Promise<ContentSchedule[]>
  /** Cancel a pending schedule, or dismiss a failed one. Throws `CONTENT_NOT_FOUND` when it already ran or is gone. */
  unschedule(id: string, options?: ContentUnscheduleOptions): Promise<void>
  /**
   * Run every pending or overdue schedule whose time has come. Call it from a Schedule Definition, such as one that
   * runs every minute. Runs are safe to overlap: each publish checks the reviewed digests, and each schedule settles once.
   */
  publishDue(options?: ContentPublishDueOptions): Promise<ContentPublishDueResult>
  /**
   * Documents removed from the draft and not restored, in every collection, sorted by path. A record stays after the
   * deletion is published. Throws `CONTENT_TRASH_UNSUPPORTED` on the GitHub store.
   */
  trash(): Promise<ContentTrashEntry[]>
  /**
   * Drop the trash records of documents removed longer ago than `olderThan`, such as `"30d"`, and return them. Their
   * revisions keep the text. Call it from a Schedule Definition to empty the trash on a timer.
   */
  purgeTrash(options: ContentPurgeTrashOptions): Promise<ContentTrashEntry[]>
  /** Revisions that saved, removed, restored, or published one document, newest first. */
  revisions(collection: CollectionName<TCollections>, id: string, options?: ContentRevisionsOptions): Promise<ContentRevisionsResult>
  /** Revisions of a singleton defined with `singleton()`. */
  revisions(collection: CollectionName<TCollections>, options?: ContentRevisionsOptions): Promise<ContentRevisionsResult>
  /**
   * Revisions that changed documents of any collection on one ref, newest first: saves, removes, and restores on
   * `draft` (default), publishes on `published`. `metadata.content.documents` names the documents of each.
   */
  revisions(options?: ContentRevisionsOptions): Promise<ContentRevisionsResult>
  /** The targets of the `reference()` fields of one document. `missing` marks a target that does not exist on the ref. */
  references(collection: CollectionName<TCollections>, id: string, options?: ContentReferencesOptions): Promise<ContentReference[]>
  /** The documents whose `reference()` fields name one document. The first lookup indexes incoming references for the revision. */
  usedIn(collection: CollectionName<TCollections>, id: string, options?: ContentReferencesOptions): Promise<ContentReferrer[]>
  /** Every `reference()` value whose target does not exist, in one collection or in all. A missing target is a warning, not a field issue. */
  missingReferences(options?: ContentMissingReferencesOptions<CollectionName<TCollections>>): Promise<ContentMissingReference[]>
  /**
   * Presence and edit leases: who has a document open, and which session may edit it. Kept in the Database of the
   * Workspace history, which needs `contentSessionsSchema` from `vite-hub/content/database`.
   */
  readonly sessions: ContentSessions<CollectionName<TCollections>>
  /** Evaluate `defineContent({ authorize })`. Returns false when there is no policy. */
  can(context: ContentCanContext<CollectionName<TCollections>>): Promise<boolean>
  /** The content of one tenant, with its own files, history, schedules, and sessions. Throws `CONTENT_TENANT_ID_INVALID`. */
  tenant(id: string): ContentTenantRuntime<TCollections, TMethods>
  /** The content without a tenant. */
  readonly base: ContentTenantRuntime<TCollections, TMethods>
  /**
   * The content of the tenant that `defineContent({ tenants: { resolve } })` gives `request`, or `base` when it gives
   * null. Inside a request that ViteHub serves, it is the tenant of that request. Without `resolve`, it throws
   * `CONTENT_TENANT_REQUIRED`; without `tenants`, it is `base`.
   */
  forRequest(request: Request): Promise<ContentTenantRuntime<TCollections, TMethods>>
  /** The tenants that have content. */
  readonly tenants: ContentTenants
  /** Draft preview: a signed cookie that makes every Content read in its requests use the `draft` ref. */
  readonly preview: ContentPreview
  /**
   * `defineContent({ route })`: `true` when `/api/content/**` is served, `false` when it is not. Server methods and
   * Console editing remain available.
   */
  readonly route: boolean
  /** `defineContent({ access })`: `"public"` when every generated reader serves everyone without asking `authorize`. */
  readonly access?: "public"
  /** `defineContent({ live })`: `auto` edits Markdown documents live where the host can, `false` never does. */
  readonly live: "auto" | false
  /**
   * Whether `defineContent({ authorize })` defines a policy. Without one, `can()` denies every action, so
   * surfaces such as the Console show no collections.
   */
  readonly hasPolicy: boolean
  /** `defineContent({ seo })`, or undefined. */
  readonly seo: DefineContentSeoOptions | undefined
  /**
   * The sitemap entries: published documents of collections with a `url`, without `noindex` ones or ones whose
   * canonical URL points elsewhere, then the documents of Sources with a `url`. `loc` is absolute when `site` is known.
   */
  sitemap(options?: ContentSitemapOptions): Promise<ContentSitemapEntry[]>
  /** The robots.txt text for `defineContent({ seo: { robots } })`. */
  robots(options?: ContentSitemapOptions): string
  /**
   * The RSS 2.0 feed of `defineContent({ seo: { rss } })`: the published Markdown pages that the sitemap lists, newest
   * first by the date of their latest `content.history()` entry. `site` defaults to `seo.site`, else
   * `http://localhost`.
   */
  rss(options?: ContentSitemapOptions): Promise<string>
  /**
   * The Markdown copy that a path such as `/blog/hello.md` names: the published document at `/blog/hello`, under its
   * title and description, with root-relative links made absolute when `site` is known. Null when no published
   * Markdown document has that URL.
   */
  markdown(path: string, options?: ContentSitemapOptions): Promise<string | null>
  /** Whether `markdown(path)` has a copy, without rendering it. The Markdown middleware links the copies it finds. */
  hasMarkdown(path: string): Promise<boolean>
  /**
   * The published Markdown pages that the sitemap lists, as `{ title, path, description, url }`: collection documents
   * and the pages of Sources with a `url`, read at the head commit of a `github()` Source. At most 1,000 per call; pass
   * `offset` for more. The `list-pages` tool of `seo.mcp` returns them.
   */
  pages(options?: ContentPagesOptions): Promise<ContentPageSummary[]>
  /**
   * One page of `pages()` with its Markdown copy in `content`, or null when no listed page has that path. The path may
   * end in `.md` or be an absolute URL. The `get-page` tool of `seo.mcp` returns it.
   */
  page(path: string, options?: ContentSitemapOptions): Promise<ContentPageMarkdown | null>
  /**
   * A file for agents from the published Markdown documents with a URL, as `defineContent({ seo: { llms } })` serves
   * it: `llms.txt` (default), `llms-full.txt` with every page, or `sitemap.md`. Links point at the `.md` copies.
   */
  llms(options?: ContentLlmsOptions): Promise<string>
}

/**
 * `content.list()` with one name or a list of names. Generated Content types in `.vitehub/types/content.d.ts` type the
 * `data` of a named source or collection.
 */
export interface ContentRuntimeList {
  <TName extends keyof ContentRegistry & string>(names: TName | readonly TName[]): Promise<ContentListFile<SourceData<TName>>[]>
  (names?: string | readonly string[]): Promise<ContentListFile<RegistryData>[]>
}

/** Named-source operations retained across the Comark instance API migration. */
export type ContentRuntime = Omit<ContentHub<ComarkContent[]>, "list" | "search" | "media"> & {
  list: ContentRuntimeList
  /**
   * The head commit of each `github()` Source. With a GitHub token, Content serves one validated commit per Source, keeps
   * it in ViteHub KV, and moves it with `advance()`. Reads follow a moved head within 5 seconds.
   */
  sources: ContentSourceHeads & ContentSourcePreviewRoutes
  /**
   * The published history of the page at an app path, such as `/docs/guide`, newest first: `{ entries, cursor }`, with
   * entries of `{ id, at, author, message, url }`. Null when no page has that path. A collection document lists its
   * `published` revisions, never drafts. A `github()` Source page lists the commits that changed its file, up to the
   * commit that readers get. It is safe to show on a public page, for "last updated", RSS, or a history panel.
   */
  history(path: string, options?: ContentHistoryOptions): Promise<ContentHistoryResult | null>
  /**
   * Check the documents of the Sources, with no built HTML and no network: frontmatter against the Source `schema`,
   * links to pages that do not exist, links to missing headings, and the search rules of `@vite-hub/docs` (title and
   * description length, duplicates, heading order). A `github()` Source is checked at `sha`, or at the latest commit of
   * its branch, and its head does not move. Without `source`, it also validates each document of each collection on
   * `ref` (default `published`) against its `fields`, and warns about `reference()` values with no target. When the
   * app has no `github()` Source, `sha` names the revision of the collections, such as a commit on the GitHub store.
   * `vitehub content check` prints the same result.
   */
  check(options?: { source?: string, sha?: string, ref?: ContentRef }): Promise<ContentCheckResult>
  search(names: string[], query: string, options?: Parameters<ContentHub["search"]>[1]): ReturnType<ContentHub["search"]>
  /**
   * Every document of the Sources split by heading, for a search that ranks in the browser or in another index. Each
   * part has its document's Source name and Content key, such as `docs/guide.md`. Works on every host, with no database.
   */
  searchSections(names?: string | readonly string[], options?: ContentSearchSectionsOptions): Promise<ContentSourceSearchSection[]>
  getSource(name?: string): ComarkContentSource | undefined
  cache: Omit<Cache, "keys" | "clear"> & {
    clear(name?: string): Promise<void>
    keys(name?: string): Promise<string[]>
    refresh(name: string): ReturnType<ComarkContent["refresh"]>
    snapshot(name: string, options?: CacheArtifactOptions): ReturnType<typeof buildArtifact>
  }
}

/**
 * Define the Comark Content runtime served by ViteHub from `server/content.ts`. With `tenants`, the result has no
 * reads: `content.tenant(id)`, `content.base`, and `content.forRequest(request)` open the content of one tenant.
 */
export function defineContent<
  const TPlugins extends ReadonlyArray<ContentPlugin<any, any>> = [],
  const TCollections extends ContentCollections = {},
>(options: DefineContentOptions<TPlugins, TCollections> & { tenants: true | ContentTenantsOptions }): ContentTenantRoot<TPlugins, TCollections>
export function defineContent<
  const TPlugins extends ReadonlyArray<ContentPlugin<any, any>> = [],
  const TCollections extends ContentCollections = {},
>(options?: DefineContentOptions<TPlugins, TCollections> & { tenants?: undefined }): ContentRequestRuntime<TPlugins, TCollections>
export function defineContent<
  const TPlugins extends ReadonlyArray<ContentPlugin<any, any>> = [],
  const TCollections extends ContentCollections = {},
>(options?: DefineContentOptions<TPlugins, TCollections>): ContentRequestRuntime<TPlugins, TCollections> | ContentTenantRoot<TPlugins, TCollections>
export function defineContent<
  const TPlugins extends ReadonlyArray<ContentPlugin<any, any>> = [],
  const TCollections extends ContentCollections = {},
>(options: DefineContentOptions<TPlugins, TCollections> = {}): ContentRequestRuntime<TPlugins, TCollections> | ContentTenantRoot<TPlugins, TCollections> {
  if (options.source && options.sources) throw contentErrorDiagnostics.CONTENT_SOURCE_CONFLICT()
  if (Reflect.has(options, "extends")) throw contentExtendsRemovedError()
  if (options.store !== undefined && options.workspace !== undefined) {
    throw contentErrorDiagnostics.CONTENT_STORE_WORKSPACE_CONFLICT()
  }
  const { source, sources, collections, seed, store, authorize, authorizeDraftRender, tenants, seo: seoOptions, check: checkOptions = {}, live = "auto", route = true, access, previews = false, invalidate, ...sharedOptions } = options
  if (previews !== true && previews !== false && (Object(previews) !== previews || typeof previews.source !== "string")) {
    throw contentErrorDiagnostics.CONTENT_R0045({ message: "[vitehub] defineContent({ previews }) must be true, false, or { source: \"<github() Source name>\" }." })
  }
  if (live !== "auto" && live !== false) {
    throw contentErrorDiagnostics.CONTENT_LIVE_INVALID()
  }
  const { preset, ...markdownOptions } = sharedOptions.markdown ?? {}
  const customPlugins = markdownOptions.plugins ?? []
  const replaced = new Set(customPlugins.filter(Boolean).map(plugin => plugin.name))
  const presetPlugins = preset === false ? [] : comarkUi(contentMarkdownPreset).plugins.filter(plugin => !replaced.has(plugin.name))
  const typeset = presetPlugins.filter(plugin => plugin.name === "comark-ui-typeset")
  sharedOptions.markdown = { ...markdownOptions, plugins: [...presetPlugins.filter(plugin => !typeset.includes(plugin)), ...customPlugins, ...typeset] }
  sharedOptions.logger = contentRouteLogger(sharedOptions.logger)
  const seo = normalizeSeoOptions(seoOptions)
  const hasCollections = Object.keys(collections ?? {}).length > 0
  if (seed !== undefined) {
    if (!hasCollections) throw contentErrorDiagnostics.CONTENT_COLLECTIONS_UNDEFINED({})
    if (!isPlainRecord(seed)) throw contentErrorDiagnostics.CONTENT_SEED_INVALID({ problem: "Expected an object of collection paths and file text." })
  }
  const defaultStore = options.workspace === undefined && (hasCollections || store !== undefined) ? contentStoreDefaults(store) : undefined
  const workspace = options.workspace ?? defaultStore?.workspace
  if (tenants !== undefined && store !== undefined && contentStoreTypeOf(store) === "github") throw contentErrorDiagnostics.CONTENT_TENANTS_STORE_UNSUPPORTED()
  if (authorize !== undefined && authorize !== "console" && typeof authorize !== "function") {
    throw contentErrorDiagnostics.CONTENT_AUTHORIZE_INVALID()
  }
  const policy = authorize === "console" ? authorizeConsoleContent : authorize
  for (const plugin of options.plugins ?? []) {
    if (isComarkParsePlugin(plugin)) {
      throw contentErrorDiagnostics.CONTENT_PLUGINS_PARSE_PLUGIN({ name: plugin.name })
    }
  }
  const collectionEntries = Object.entries(collections ?? {})
  for (const [name, definition] of collectionEntries) {
    if (!isContentCollectionDefinition(definition) || !documentsRuntimeOf(definition)) {
      throw contentErrorDiagnostics.CONTENT_COLLECTION_DEFINITION_INVALID({ name })
    }
    if (tenants === undefined && definition.kind === "documents" && definition.tenants === "override") throw contentErrorDiagnostics.CONTENT_OVERRIDES_TENANTS_REQUIRED({ name })
  }
  for (let index = 0; index < collectionEntries.length; index++) {
    const [name, definition] = collectionEntries[index]!
    if (!isContentCollectionDefinition(definition)) continue
    for (const [otherName, otherDefinition] of collectionEntries.slice(index + 1)) {
      if (isContentCollectionDefinition(otherDefinition) && collectionPathsOverlap(definition, otherDefinition)) {
        throw contentErrorDiagnostics.CONTENT_COLLECTION_PATHS_OVERLAP({ name, path: definition.path, other: otherName, otherPath: otherDefinition.path })
      }
    }
  }
  assertContentReferenceTargets(collectionEntries)
  const inputs: Record<string, ContentSourceInput | undefined> = sources ?? (source || !collectionEntries.length ? { default: source } : {})
  if ((route as unknown) === "public") {
    throw contentErrorDiagnostics.CONTENT_ROUTE_INVALID({ route })
  }
  if (route !== true && route !== false) {
    throw contentErrorDiagnostics.CONTENT_ROUTE_INVALID({ route })
  }
  if (access !== undefined && access !== "public") {
    throw contentErrorDiagnostics.CONTENT_ACCESS_INVALID({ access })
  }
  const tokenSources = Object.entries(inputs).flatMap(([name, input]) => input !== undefined && contentSourceNeedsExposureChoice(input) ? [name] : [])
  if (access !== "public" && !policy && tokenSources.length) {
    const readers = [
      ...route ? ["/api/content/**"] : [],
      ...seo?.sitemap ? ["/sitemap.xml"] : [],
      ...seo?.rss ? ["/rss.xml"] : [],
      ...seo?.llms ? ["/llms.txt"] : [],
      ...seo?.markdown ? [".md copies"] : [],
      ...seo?.mcp ? ["/mcp"] : [],
      ...previews === false ? [] : ["preview URLs"],
    ]
    if (readers.length) {
      throw contentErrorDiagnostics.CONTENT_PUBLIC_SOURCE_UNDECIDED({ readers: readers.join(", "), names: tokenSources.map(name => JSON.stringify(name)).join(", "), route })
    }
  }
  const snapshots = takeContentSnapshots()
  const snapshotTargets: ContentSnapshotTarget[] = []
  const check: ContentCheckOptions = { ...checkOptions, ...(checkOptions.site ?? seo?.site ? { site: checkOptions.site ?? seo?.site } : {}) }
  const reuseParsed = !customPlugins.some(Boolean) && !options.plugins?.some(Boolean)
  const sourceOptions = withSourcePathRules({ ...sharedOptions, basePath: "/api/content" })
  const tenantRequests = createContentTenantRequests(tenants, tenants !== undefined || collectionEntries.length > 0)
  const heads = createContentSourceHeads(sourceOptions, {
    tenant: tenantRequests.require,
    privateBranches: defaultStore?.privateBranches ?? [],
    check,
    targets: source => loadCheckTargets([source]),
  }, reuseParsed)
  /** How each `github()` Source reads its head commit, for the raw files of `content.page()`. */
  const sourceCommits = new Map<string, ContentSourceCommits>()

  async function loadCheckTargets(checked: readonly string[]): Promise<NonNullable<ContentCheckInput["targets"]>> {
    const names = Object.keys(inputs).filter(name => !checked.includes(name))
    const loaded = await Promise.allSettled(names.map(async name => (await loadCheckInput(name, undefined, true)).input))
    return loaded.map((result, index) => {
      const name = names[index]!
      if (result.status === "fulfilled") return { ...result.value, ...(result.value.failures?.length ? { unavailable: name } : {}) }
      const url = contentSourceUrl(inputs[name])
      return { items: [], unavailable: name, ...(url === undefined ? {} : { url }) }
    })
  }

  async function loadCheckInput(name: string, sha?: string, published = false): Promise<{ sha: string | null, input: ContentCheckInput }> {
    if (heads.github(name)) return await heads.inspect(name, sha, published)
    const input = inputs[name]!
    const adapted = contentSource(input)
    const files = await Promise.all((await adapted.keys()).map(async key => ({ key, path: key, content: await adapted.getItem(key) })))
    const parsed = await parseContentFiles(name, files, { prefix: adapted.prefix, schema: adapted.schema }, sourceOptions, true)
    const url = contentSourceUrl(input)
    return { sha: null, input: {
      source: name,
      files,
      items: parsed.commit?.items ?? [],
      failures: parsed.failures,
      ...(adapted.schema ? { schema: adapted.schema } : {}),
      ...(url === undefined ? {} : { url }),
      options: check,
    } }
  }
  const sourceInstances = Object.entries(inputs).map(([name, input]) => {
    if (!input) throw contentErrorDiagnostics.CONTENT_SOURCE_MISSING({ name })
    const kind = contentSourceKind(input)
    const commits = heads.commits(name, input, snapshots?.[name])
    if (commits) sourceCommits.set(name, commits)
    const instance = createContentInstance(name, input, sourceOptions, kind === "files" ? snapshots?.[name] : undefined, commits)
    heads.attach(name, instance)
    if (kind === "glob" || kind === "files") snapshotTargets.push({ name, instance, keys: () => contentSourceKeys(input) })
    else if (heads.github(name)) snapshotTargets.push({ name, instance, keys: async () => [], commit: () => heads.snapshot(name) })
    return instance
  })
  /** Whether the request previews the content of `tenant`. A read that binds another tenant gets published content. */
  const previewing = (tenant: string | null) => contentPreviewTenant(preview) === tenant
  const markdownDependencies = customPlugins.some(Boolean) || sharedOptions.plugins?.some(Boolean) || (sharedOptions.hooks && Object.values(sharedOptions.hooks).some(Boolean))
    ? sourceInstances.length ? "sources" : "collections"
    : false
  const preview = createContentPreview({
    tenant: tenantRequests.require,
    enabled: collectionEntries.length > 0,
    draftDigest: async (collection, id) => await scoped().documents?.draftDigest(collection, id, markdownDependencies === "sources" ? await routeIndex.sourceStamp(activeRef()?.target) : undefined) ?? null,
  })
  /**
   * The ref of a preview request, its commit view, held open for the whole request, and the query that internal links
   * keep, such as a signed-link token.
   */
  const refScope = createRequestScope<{ tenant: string | null, target: ContentSourceRef, preview: ContentSourcePreview, view: ComarkContent, query?: string }>(previews !== false)
  function activeRef() {
    const active = refScope.getStore()
    return active && active.tenant === tenantRequests.current() ? active : undefined
  }
  let disposed = false
  const documentMarkdownParser = createContentMarkdownParser(sharedOptions, contentBlockMarks)
  const createCollections = collectionEntries[0] && documentsRuntimeOf(collectionEntries[0][1])
  const collectionsOptions: ContentCollectionsOptions = {
    workspace: workspace!,
    collections: Object.fromEntries(collectionEntries),
    live,
    ...(defaultStore ? { defaultStore: true } : {}),
    ...(defaultStore?.publish ? { publish: defaultStore.publish } : {}),
    ...(invalidate ? { invalidate } : {}),
    markdownDependencies,
    assertMarkdownOpen() {
      if (disposed) throw contentErrorDiagnostics.CONTENT_PARSER_DISPOSED()
    },
    parseMarkdown: (name, path, text, schema, marked) => documentMarkdownParser.parse(name, path, text, schema, marked),
  }
  const documentsRuntime: ContentCollectionsRuntime | undefined = createCollections?.({ ...collectionsOptions, seed, defaultRef: () => previewing(null) && preview.active() ? "draft" : "published", previewFrame: () => previewing(null) ? preview.frame() : undefined })
  function openCollection(name: string, historySource: ContentHistorySource, tenant: string | null = null) {
    const definition = collectionsOptions.collections[name]!
    const format = definition.format === "json" ? json() : definition.format === "yaml" ? yaml() : undefined
    const configuredPlugins = sharedOptions.plugins ?? []
    const plugins = format && !configuredPlugins.some(plugin => plugin.name === format.name)
      ? [format, ...configuredPlugins]
      : configuredPlugins
    return createContentInstance(name, historySource, { ...sharedOptions, ...tenant === null ? {} : { cache: tenantContentCache(sharedOptions.cache, tenant) }, plugins, basePath: "/api/content" })
  }
  const hubOptions = { basePath: "/api/content", logger: sharedOptions.logger }
  const refreshed = (tenant: string | null) => async (ref: ContentRef, instance: ComarkContent, ids: string[]) => { if (ref === "published") await dropTags(invalidate, publishedTags(tenant, ids.map(id => ({ collection: instance.name, id })))) }
  const baseHubs = createCollectionHubs(sourceInstances, documentsRuntime, openCollection, hubOptions, refreshed(null))
  const { hub } = baseHubs
  const instances = hub.instances
  const readScope = createContentReadScope(hub.names, hub.basePath)
  const baseScope = { documents: documentsRuntime, hubs: () => baseHubs }
  /** The documents runtime and hubs of the tenant in scope: the bound tenant of a read, or the tenant of the request. With `tenants.resolve`, a call outside both throws `CONTENT_TENANT_REQUIRED`. */
  const scoped = (): { documents: ContentCollectionsRuntime | undefined, hubs(): CollectionHubs } => {
    const tenant = tenantRequests.require()
    return tenant === null ? baseScope : tenantRuntimes.tenant(tenant)
  }
  const hubs = () => scoped().hubs()
  /** The hubs of preview requests: the hub of the request's ref with the Source instance replaced by its commit view. */
  const viewHubs = new WeakMap<ComarkContent, WeakMap<ContentHub<ComarkContent[]>, ContentHub<ComarkContent[]>>>()
  function viewHub(base: ContentHub<ComarkContent[]>, view: ComarkContent): ContentHub<ComarkContent[]> {
    let byBase = viewHubs.get(view)
    if (!byBase) viewHubs.set(view, byBase = new WeakMap())
    let composed = byBase.get(base)
    if (!composed) {
      composed = contentHub(base.instances.map(instance => instance.name === view.name ? view : instance), { basePath: "/api/content", logger: sharedOptions.logger })
      byBase.set(base, composed)
    }
    return composed
  }
  /**
   * Run a read on the hub of the current request's ref after refreshing stale instances. In a preview request, the
   * `github()` Source reads the commit of the ref, and `rewrite` puts internal links of the result under the prefix.
   */
  function fresh<TArgs extends unknown[], TResult>(method: (target: ContentHub<ComarkContent[]>, ...args: TArgs) => Promise<TResult>, select: (...args: TArgs) => readonly string[] | undefined, rewrite?: (result: TResult, prefix: string, query: string | undefined) => TResult | Promise<TResult>): (...args: TArgs) => Promise<TResult> {
    return async (...args) => {
      await heads.sync(select(...args))
      const current = hubs()
      const draft = documentsRuntime !== undefined && preview.active() && previewing(tenantRequests.require())
      await current.sync(draft ? "draft" : "published")
      const base = draft ? current.draft() : current.hub
      const active = activeRef()
      if (!active) return await method(base, ...args)
      const result = await heads.read(active.target, view => method(viewHub(base, view), ...args))
      return rewrite ? await rewrite(result, active.preview.prefix, active.query) : result
    }
  }
  /** The hub of a synchronous read: the commit view of a preview request, else the published hub. */
  function previewHub(): ContentHub<ComarkContent[]> {
    const view = activeRef()?.view
    return view ? viewHub(hubs().hub, view) : hubs().hub
  }
  function requireDocuments(): ContentCollectionsRuntime {
    if (!documentsRuntime) {
      throw contentErrorDiagnostics.CONTENT_COLLECTIONS_UNDEFINED({})
    }
    return documentsRuntime
  }
  const byName = new Map(instances.map(instance => [instance.name, instance]))
  /** A Source instance, which every tenant shares, or with `among`, an instance of the current request's tenant. */
  function from(name: string, among?: readonly ComarkContent[]) {
    const instance = among ? among.find(candidate => candidate.name === name) : byName.get(name)
    if (!instance) throw contentErrorDiagnostics.CONTENT_SOURCE_UNKNOWN({ name })
    return instance
  }
  function cacheForKey(key: string) {
    const instance = hubs().hub.instances.find(candidate => key.startsWith(`${candidate.name}:`))
    if (!instance) throw contentErrorDiagnostics.CONTENT_CACHE_KEY_UNKNOWN({ key })
    return instance.cache
  }
  const routedSources = Object.entries(inputs).flatMap(([name, input]) => {
    const route = contentSourceRoute(input)
    return route === undefined ? [] : [{ name, ...route, list: () => from(name).list() }]
  })
  /**
   * The routed pages, and the latest history date of each Source page. Content keeps the dates per head commit of each
   * `github()` Source. Shared atomic date leases can coordinate refreshes across server instances.
   */
  async function routedPages(site: string | undefined, waitUntil: ContentSitemapOptions["waitUntil"]): Promise<{ pages: ContentRoutedPage[], dates: Map<ContentRoutedPage, string> }> {
    const documents = scoped().documents
    const pages = await contentRoutedPages(documents ? [...documents.collections.values()] : [], site, routedSources)
    const dates = new Map<ContentRoutedPage, string>()
    await Promise.all([...new Set(routedSources.map(source => source.name))].map(async (name) => {
      const dated = pages.filter(page => page.collection === name && page.key !== undefined)
      const found = await historyApi.dates(name, dated.map(page => page.key!), waitUntil ? { waitUntil } : {})
      for (const page of dated) {
        const date = found.get(page.key!)
        if (date) dates.set(page, date)
      }
    }))
    return { pages, dates }
  }
  /** The text of one Source file: from the head commit of a `github()` Source, else from the Source as it is. */
  async function sourceText(name: string, key: string): Promise<string | null> {
    const commits = sourceCommits.get(name)
    const revision = await commits?.revision()
    let content: unknown
    if (commits && revision) content = (await commits.files(revision)).find(file => file.key === key || file.path === key)?.content
    else {
      const source = from(name).getSource(name)
      if (source && "getItem" in source) content = await source.getItem(key)
    }
    if (content instanceof Uint8Array) return new TextDecoder().decode(content)
    return String(content) === content ? content : null
  }
  /**
   * The Markdown copy of a collection page: from the `markdown` option of its definition, else the default copy.
   * `footer` adds the end that only the `.md` copy has.
   */
  const documentCopy: ContentDocumentCopyRenderer = async (page, footer) => {
    const render = collectionEntries.find(([name]) => name === page.collection)?.[1].markdown
    if (!render) return await renderMarkdownCopy(page, page.site)
    const { collection: _collection, ...input } = page
    const copy = await render(input)
    if (copy === null || typeof copy === "string") return copy
    return footer && copy.footer ? `${copy.markdown}${copy.footer}` : copy.markdown
  }
  /**
   * The Markdown copy of a routed page, from its published collection document or its Source file. A Source with
   * `contentSource(input, { markdown })` renders its own copy. `footer` adds the end that only the `.md` copy has.
   */
  async function pageMarkdown(page: ContentRoutedPage, site: string | undefined, footer = false): Promise<string | null> {
    if (page.key !== undefined) {
      const text = await sourceText(page.collection, page.key)
      if (text === null) return null
      const render = routedSources.find(source => source.name === page.collection)?.markdown
      if (render) {
        const copy = await render({ id: page.id, key: page.key, path: contentPagePath(page.loc, site), text, ...page.title ? { title: page.title } : {}, ...page.description ? { description: page.description } : {}, ...site ? { site } : {} })
        if (copy === null || typeof copy === "string") return copy
        return footer && copy.footer ? `${copy.markdown}${copy.footer}` : copy.markdown
      }
      const parsed = parseDocumentFile(text)
      if ("issues" in parsed) return null
      return await renderMarkdownCopy({ title: page.title, description: page.description, body: parsed.body }, site)
    }
    const documents = scoped().documents
    if (!documents) return null
    const document = await documents.published(page.collection, page.id, page.locale)
    if (!document) return null
    return await documentCopy({
      collection: page.collection,
      id: document.id,
      path: contentPagePath(page.loc, site),
      ...document.locale === undefined ? {} : { locale: document.locale },
      data: document.data,
      body: document.body,
      ...page.title ? { title: page.title } : {},
      ...page.description ? { description: page.description } : {},
      ...site ? { site } : {},
    }, footer)
  }
  /**
   * The routed Markdown pages that `content.pages()` lists. `all` adds the pages that indexes leave out, `noindex` ones
   * and ones whose canonical URL points elsewhere: they still have a Markdown copy.
   */
  async function markdownPages(site: string | undefined, all = false): Promise<ContentRoutedPage[]> {
    const documents = scoped().documents
    return (await contentRoutedPages(documents ? [...documents.collections.values()] : [], site, routedSources, { all })).filter(page => page.markdown)
  }
  const sourceNames = Object.keys(inputs)
  const routeIndex = createContentRouteIndex({
    from,
    sourceCommits,
    routedSources,
    sourceNames,
    listSources: names => ambient.list(names),
    tenant: tenantRequests.require,
  })
  for (const instance of sourceInstances) routeIndex.attach(instance)
  /** The Source page whose Markdown copy is at `path`, such as `/docs/kv.md`, or with the `seo.markdown` prefix. */
  async function sourceCopyPage(path: string, site: string | undefined): Promise<ContentRoutedPage | undefined> {
    const page = contentMarkdownCopyPage(path, markdownPrefix(seo))
    if (page === undefined || !routedSources.length) return
    return await routeIndex.sourceMarkdownPage(contentPageKey(page), site)
  }
  const llmsFull = createLlmsFullCache()
  /**
   * What the text of `llms-full.txt` is made from: the tenant, the site, the locale, the published revision of the
   * collections, and the head commit of each routed Source. Undefined when the text has no such name: a Source without
   * commits is read as it is, and a `markdown` function of the app can render anything, such as text for one reader.
   */
  async function llmsFullState(site: string | undefined, locale: string | undefined): Promise<string | undefined> {
    if (collectionEntries.some(([, definition]) => definition.markdown) || routedSources.some(source => source.markdown || !sourceCommits.has(source.name))) return
    const documents = scoped().documents
    const commits = await Promise.all(routedSources.map(async source => (await sourceCommits.get(source.name)?.revision())?.id))
    if (commits.includes(undefined)) return
    const translated = locale !== undefined && documents !== undefined && [...documents.collections.values()].some(collection => (collection.locales?.indexOf(locale) ?? 0) > 0)
    return JSON.stringify([tenantRequests.require(), site ?? null, translated ? locale : null, await documents?.head("published") ?? null, ...commits])
  }
  /** Compute the page dates of a `github()` Source at its new head, so no feed or sitemap request waits for them. */
  async function warmDates(name: string): Promise<void> {
    if (!seo?.sitemap && !seo?.rss) return
    const source = routedSources.filter(routed => routed.name === name)
    if (!source.length) return
    const pages = await contentRoutedPages([], undefined, source)
    await historyApi.refresh(name, pages.flatMap(page => page.key === undefined ? [] : [page.key]))
  }
  heads.onMove(async (name) => {
    routeIndex.bump(name)
    await warmDates(name)
  })
  const configuredSite = seo?.site === undefined ? undefined : siteOrigin(seo.site)
  const siteFor = (sitemapOptions: ContentSitemapOptions = {}) => sitemapOptions.site === undefined ? configuredSite : siteOrigin(sitemapOptions.site)
  const base: ContentDocumentOperations = {
    ...contentDocumentOperations(requireDocuments, null, policy, authorizeDraftRender),
    collections: () => documentsRuntime ? [...documentsRuntime.collections.values()] : [],
    head: async (ref: ContentRef) => documentsRuntime ? await documentsRuntime.head(ref) : null,
    publish: async (publishOptions?: ContentPublishOptions) => await withPublishPreviews(await requireDocuments().publish(publishOptions)),
  }
  const tenantRuntimes = createContentTenants(() => requireDocuments().partitions, (tenant) => {
    if (tenants === undefined) throw contentErrorDiagnostics.CONTENT_TENANTS_UNDEFINED()
    if (!createCollections) throw contentErrorDiagnostics.CONTENT_COLLECTIONS_UNDEFINED({})
    const parser = createContentMarkdownParser(sharedOptions, contentBlockMarks)
    let closed = false
    function activeParser(): typeof parser {
      return closed ? tenantRuntimes.tenant(tenant).parser : parser
    }
    const runtime = createCollections({
      ...collectionsOptions,
      parseMarkdown: (...args: Parameters<typeof parser.parse>) => activeParser().parse(...args),
      tenant,
      base: requireDocuments().base,
      defaultRef: () => previewing(tenant) && preview.active() ? "draft" : "published",
      previewFrame: () => previewing(tenant) ? preview.frame() : undefined,
    })
    let tenantHubs: CollectionHubs | undefined
    const api = contentDocumentOperations(() => runtime, tenant, policy, authorizeDraftRender)
    let bound: ContentDocumentOperations | undefined
    return {
      documents: runtime,
      api,
      bound() {
        if (!bound) {
          bound = contentBoundRuntime(tenantRequests, ambient, api)
          registerContentCollectionsRuntime(bound, runtime)
        }
        return bound
      },
      hubs: () => tenantHubs ??= createCollectionHubs(sourceInstances, runtime, (name, source) => openCollection(name, source, tenant), hubOptions, refreshed(tenant)),
      parser,
      async close() {
        closed = true
        await Promise.all([parser.dispose(), tenantHubs?.dispose()])
      },
    }
  }, async opened => await opened.close())
  // SAFETY: collection() returns the runtime built from TCollections[TName], whose fields type its documents.
  const documentsApi = {
    preview,
    seo,
    live,
    route,
    ...access ? { access } : {},
    hasPolicy: policy !== undefined,
    sitemap: async (sitemapOptions?: ContentSitemapOptions) => {
      const { pages, dates } = await routedPages(siteFor(sitemapOptions), sitemapOptions?.waitUntil)
      return contentSitemapEntries(pages, dates)
    },
    rss: async (rssOptions?: ContentSitemapOptions) => {
      const site = siteFor(rssOptions) ?? "http://localhost"
      const options = seo?.rss !== null && typeof seo?.rss === "object" ? seo.rss : {}
      const { pages, dates } = await routedPages(site, rssOptions?.waitUntil)
      return renderContentRss(contentRssChannel(options, site), contentRssItems(pages, dates, options.limit ?? contentRssLimit))
    },
    pages: async (pagesOptions: ContentPagesOptions = {}) => {
      const site = siteFor(pagesOptions) ?? "http://localhost"
      const offset = pagesOptions.offset ?? 0
      const limit = Math.min(pagesOptions.limit ?? contentPagesLimit, contentPagesLimit)
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) {
        throw contentErrorDiagnostics.CONTENT_R0070({ message: `[vitehub] content.pages() takes a whole offset of 0 or more and a limit from 1 to ${contentPagesLimit}.` })
      }
      return (await markdownPages(site)).slice(offset, offset + limit).map(page => contentPageSummary(page, site))
    },
    page: async (path: string, pageOptions?: ContentSitemapOptions) => {
      if (String(path) !== path) throw contentErrorDiagnostics.CONTENT_R0070({ message: "[vitehub] content.page() takes a page path such as /blog/hello." })
      const site = siteFor(pageOptions) ?? "http://localhost"
      const key = contentPageKey(path, site)
      const documents = scoped().documents
      let page: ContentRoutedPage | undefined
      let collectionLocs: ReadonlySet<string> | undefined
      if (documents) {
        const indexed = await routeIndex.collectionMarkdownPages(documents, site)
        page = indexed.byKey.get(key)
        collectionLocs = indexed.locs
      }
      if (!page && routedSources.length) {
        const candidate = await routeIndex.sourceMarkdownPage(key, site)
        if (candidate) {
          page = collectionLocs?.has(candidate.loc)
            ? (await markdownPages(site, true)).find(entry => contentPageKey(contentPagePath(entry.loc, site)) === key)
            : candidate
        }
      }
      if (!page) return null
      let markdown = await pageMarkdown(page, site)
      if (markdown === null) return null
      if (markdown.length > contentPageCharacters) markdown = `${markdown.slice(0, contentPageCharacters)}\n\n[The page is longer than ${contentPageCharacters} characters and ends here. Open ${contentPageSummary(page, site).url} for the rest.]\n`
      return { ...contentPageSummary(page, site), content: markdown }
    },
    markdown: async (path: string, markdownOptions?: ContentSitemapOptions) => {
      const site = siteFor(markdownOptions)
      const prefix = markdownPrefix(seo)
      const documents = scoped().documents
      const copy = documents ? await contentMarkdownCopy(documents, prefix && path.startsWith(`${prefix}/`) ? path.slice(prefix.length) : path, site, documentCopy) : null
      if (copy !== null) return copy
      const page = await sourceCopyPage(path, site)
      return page ? await pageMarkdown(page, site, true) : null
    },
    hasMarkdown: async (path: string) => {
      const prefix = markdownPrefix(seo)
      const copyPath = prefix && path.startsWith(`${prefix}/`) ? path.slice(prefix.length) : path
      const documents = scoped().documents
      if (documents && await contentMarkdownCopyExists(documents, copyPath, async (collection) => {
        if (!collectionEntries.find(([name]) => name === collection)?.[1].markdown) return true
        return await contentMarkdownCopy(documents, copyPath, configuredSite, documentCopy) !== null
      })) return true
      return await sourceCopyPage(path, configuredSite) !== undefined
    },
    llms: async (llmsOptions: ContentLlmsOptions = {}) => await llmsFull(llmsOptions.file !== "llms-full.txt" ? undefined : () => llmsFullState(siteFor(llmsOptions), llmsOptions.locale), async () => {
      const llms = seo?.llms
      const site = siteFor(llmsOptions)
      const documents = scoped().documents
      const label = (page: ContentRoutedPage) => page.key === undefined && documents
        ? documents.collection(page.collection).label
        : routedSources.find(source => source.name === page.collection)?.label ?? contentLabel(page.collection)
      const translation = (page: ContentRoutedPage) => page.locale !== undefined && page.key === undefined && documents && page.locale !== documents.collection(page.collection).locales?.[0] ? page.locale : undefined
      const pages = (await markdownPages(site)).map((page) => {
        const locale = translation(page)
        return { ...page, path: contentPagePath(page.loc, site), section: label(page), ...locale === undefined ? {} : { translation: locale } }
      })
      return await contentLlmsFile(pages, page => pageMarkdown(page, site), typeof llms === "object" ? llms : {}, site, llmsOptions.file ?? "llms.txt", markdownPrefix(seo), llmsOptions.locale)
    }),
    robots: (sitemapOptions?: ContentSitemapOptions) => {
      const robots = seo?.robots
      return renderContentRobots({
        site: siteFor(sitemapOptions),
        sitemap: seo?.sitemap === true,
        disallow: robots !== null && Object(robots) === robots ? (robots as { disallow?: readonly string[] }).disallow : undefined,
      })
    },
    [operationTenant]: tenantRequests.bind,
    ...tenants !== undefined ? contentRequestOperations(tenantRequests, base, id => tenantRuntimes.tenant(id).api) : base,
    ...tenants === undefined ? {} : { publishDue: contentPublishDueSweep(base, id => tenantRuntimes.tenant(id).bound(), () => requireDocuments().partitions) },
    tenants: tenantRuntimes.tenants,
  } as unknown as ContentDocumentsRuntime<TCollections>
  /**
   * The published document that readers get at an app path: a routed collection document, or a singleton with a `url`.
   * A locale without a translation serves the source locale version, so its history is the history of that version.
   */
  async function publishedPage(documents: ContentCollectionsRuntime, path: string): Promise<ContentResolved | null> {
    let found = await documents.resolve(path, { ref: "published" })
    if (!found) {
      const target = pagePath(path)
      for (const collection of documents.collections.values()) {
        if (collection.kind !== "singleton" || !collection.routable) continue
        const document = await collection.get({ ref: "published" })
        if (document && String(document.url) === document.url && pagePath(document.url) === target) {
          found = { collection: collection.name, id: document.id }
          break
        }
      }
    }
    if (!found || found.locale === undefined) return found
    const served = await documents.collection(found.collection).get(found.id, { ref: "published", locale: found.locale })
    return served?.locale === undefined ? found : { ...found, locale: served.locale }
  }
  const historyApi = createContentHistory({
    ...(seo?.dateLeases ? { dateLeases: seo.dateLeases } : {}),
    ...(documentsRuntime ? { resolve: (path: string) => publishedPage(scoped().documents!, path) } : {}),
    revisions: (collection, id, revisionOptions) => (scoped().documents ?? requireDocuments()).revisions(collection, id, revisionOptions),
    page: async (path) => {
      if (!sourceNames.length) return null
      if (!activeRef()) return await routeIndex.historySourcePage(path, pagePath)
      const target = pagePath(path)
      const found = (await ambient.list(sourceNames)).find(file => pagePath(file.path) === target)
      if (!found) return null
      const { source, key } = found.meta
      return { source, key: key.startsWith(`${source}/`) ? key.slice(source.length + 1) : key }
    },
    github: name => heads.github(name),
    published: name => heads.published(name),
  })
  /** The `github()` Source that preview URLs read: the one that `previews` names, or the only one. */
  function previewSource(): string {
    const names = heads.names()
    if (typeof previews === "object") {
      if (names.includes(previews.source)) return previews.source
      throw contentErrorDiagnostics.CONTENT_R0045({ message: `[vitehub] defineContent({ previews: { source: ${JSON.stringify(previews.source)} } }) names no github() Source. github() Sources: ${names.join(", ") || "none"}.` })
    }
    if (names.length === 1) return names[0]!
    throw contentErrorDiagnostics.CONTENT_R0045({ message: names.length
      ? `[vitehub] defineContent({ previews: true }) found more than one github() Source: ${names.join(", ")}. Name one with previews: { source }.`
      : "[vitehub] defineContent({ previews: true }) needs a github() Source in sources." })
  }
  /** A preview URL of an app path under `prefix`, absolute when a site is known, with the signed link token if any. */
  function previewUrl(prefix: string, path: string, site: string | undefined, token: string | undefined): string {
    const query = token === undefined ? undefined : `${contentRefTokenParameter}=${encodeURIComponent(token)}`
    const link = previewLink(path, prefix, query)
    return site === undefined ? link : new URL(link, site).href
  }
  /**
   * Add signed `/pr/<number>/<path>` links to a publish that opened a pull request, for each document with a `url`.
   * The pull request is already open, so a failure here only logs `CONTENT_R0076` and returns the result as it is.
   */
  async function withPublishPreviews(result: ContentPublishResult): Promise<ContentPublishResult> {
    const pull = result.pullRequest
    if (!pull || !result.revision || previews === false || !heads.names().length) return result
    try {
      const name = previewSource()
      const signed = await heads.api.sign(`pr/${pull.number}`, name)
      const documents = requireDocuments()
      const links: ContentPublishPreview[] = []
      for (const { collection, id, locale, change } of result.documents) {
        if (change === "delete") continue
        const definition = documents.collection(collection)
        const read = { revision: result.revision.id, ...(locale === undefined ? {} : { locale }) }
        const document = definition.kind === "singleton" ? await definition.get(read) : await definition.get(id, read)
        if (!document || String(document.url) !== document.url) continue
        links.push({ collection, id, ...(locale === undefined ? {} : { locale }), url: previewUrl(`/pr/${pull.number}`, document.url, configuredSite, signed.token), expiresAt: signed.expiresAt })
      }
      return links.length ? { ...result, previews: links } : result
    }
    catch (error) {
      warnDiagnostic(contentErrorDiagnostics.CONTENT_R0076({ pull: pull.number, reason: error instanceof Error ? error.message : String(error), cause: error }))
      return result
    }
  }
  const reportedDenials = new Set<string>()
  const readAccess: ContentReadAccess = { route, access, hasPolicy: policy !== undefined, can: async ({ user }) => policy !== undefined && await policy({ user, action: "read", tenant: tenantRequests.require() }) === true }
  const previewRoutes: ContentSourcePreviewRoutes = {
    async previewLinks(pull, linkOptions = {}) {
      if (previews === false) throw contentErrorDiagnostics.CONTENT_R0079()
      if (!Number.isSafeInteger(pull) || pull < 1) {
        throw contentErrorDiagnostics.CONTENT_PREVIEW_PULL_INVALID({ pull })
      }
      const name = previewSource()
      const definition = heads.github(name)!
      const missing = (reason: string) => contentErrorDiagnostics.CONTENT_R0075({ source: name, pull, reason })
      if (!definition.pullChanges) throw missing("the github() Source cannot list the files of a pull request. Update @vite-hub/source")
      let view: Awaited<ReturnType<ContentSourceHeads["at"]>>
      try {
        view = await heads.api.at(`pr/${pull}`, name)
      }
      catch (error) {
        if (contentErrorDiagnostics.CONTENT_R0028.is(error)) throw missing("GitHub has no such pull request")
        throw error
      }
      const decision = await heads.api.allow(view, new Request("https://vitehub.invalid/"), name)
      let access: ContentPreviewLinkAccess
      let signed: { token: string, expiresAt: Date } | undefined
      if (decision.allowed) access = decision.reason === "console" ? "token" : decision.reason
      else if (decision.reason === "private") {
        signed = await heads.api.sign(view.ref, name, linkOptions.maxAge === undefined ? undefined : { maxAge: linkOptions.maxAge })
        access = "token"
      }
      else if (decision.reason === "missing") throw missing("GitHub has no such pull request")
      else access = decision.reason
      const changed = await definition.pullChanges(pull)
      if (!changed) throw missing("GitHub has no such pull request")
      const keys = new Set(changed)
      const site = linkOptions.site === undefined ? configuredSite : siteOrigin(linkOptions.site)
      const pages: ContentPreviewLink[] = []
      const url = contentSourceUrl(inputs[name])
      for (const file of await view.list([name])) {
        const key = file.meta.key.startsWith(`${name}/`) ? file.meta.key.slice(name.length + 1) : file.meta.key
        if (!keys.has(key)) continue
        const path = url === undefined ? file.path : contentDocumentUrl(url, { id: file.path.replace(/^\/+/, ""), data: file.data, key })
        if (path !== null) pages.push({ key, path, url: previewUrl(`/pr/${pull}`, path, site, signed?.token) })
      }
      pages.sort((left, right) => left.path.localeCompare(right.path))
      const fingerprint: unknown = definition.fingerprint
      const repo: unknown = typeof fingerprint === "object" && fingerprint !== null ? Reflect.get(fingerprint, "repo") : undefined
      return { source: name, repo: String(repo), sha: view.sha, pull: view.pull!, access, expiresAt: signed?.expiresAt ?? null, pages }
    },
    current: () => activeRef()?.preview ?? null,
    async route(request, next, options = {}) {
      const url = new URL(request.url)
      const parsed = previews === false ? null : parseContentPreviewPath(url.pathname)
      if (!parsed) return await next(request)
      const name = previewSource()
      const access = await heads.api.allow(parsed.ref, request, name)
      if (!access.allowed) {
        const key = `${name}:${parsed.ref}`
        if (!reportedDenials.has(key) && reportedDenials.size < 100) {
          reportedDenials.add(key)
          warnDiagnostic(access.error)
        }
        return await next(request)
      }
      const gated = access.reason !== "console" && access.reason !== "token" && contentReadGated(readAccess)
      if (gated) {
        const denied = await contentReadDenied(readAccess, request, options)
        if (denied) return denied
      }
      const site = configuredSite ?? url.origin
      const { target } = access
      const current: ContentSourcePreview = {
        source: target.source,
        ref: target.ref,
        kind: target.kind,
        sha: target.sha,
        pull: target.pull,
        route: parsed.route,
        prefix: parsed.prefix,
        path: parsed.path,
        url: new URL(parsed.path, site).href,
      }
      const page = new URL(url)
      page.pathname = parsed.path
      const query = previewLinkQuery(request.url, access.reason)
      const response = await heads.read(target, async view => await refScope.run({ tenant: tenantRequests.require(), target, preview: current, view, ...(query ? { query } : {}) }, async () => await next(requestWithUrl(request, page.href))))
      return previewResponse(response, current, access.reason, request.url, gated)
    },
  }
  // SAFETY: Each hub method, also one that a plugin adds, forwards to the same method of the hub in scope.
  const scopedHub = Object.fromEntries(Object.entries(hub).map(([key, value]: [string, unknown]) => [key, value instanceof Function ? (...args: unknown[]) => Reflect.apply(Reflect.get(previewHub(), key), previewHub(), args) : value])) as unknown as typeof hub
  const ambient: ContentRuntime & ContentDocumentsRuntime<TCollections> = {
    ...scopedHub,
    ...documentsApi,
    get instances() { return previewHub().instances },
    sources: Object.assign(heads.api, previewRoutes),
    history: historyApi.history,
    async check(checkInput = {}, canRead?: ReferenceReadPolicy) {
      const { source: only, sha, ref } = checkInput
      if (only !== undefined && !Object.hasOwn(inputs, only)) throw contentErrorDiagnostics.CONTENT_R0069({ message: `[vitehub] content.check() found no Content source ${JSON.stringify(only)}. Sources: ${Object.keys(inputs).join(", ") || "none"}.` })
      if (sha !== undefined && ref !== undefined) throw contentErrorDiagnostics.CONTENT_READ_REF_CONFLICT({ method: "check" })
      const names = only === undefined ? Object.keys(inputs) : [only]
      const documents = scoped().documents
      const collections = only === undefined && documents ? [...documents.collections.values()] : []
      if (sha !== undefined) {
        const github = names.filter(name => heads.github(name))
        if (github.length > 1 || (!github.length && !collections.length)) throw contentErrorDiagnostics.CONTENT_R0069({ message: `[vitehub] content.check({ sha }) needs one github() Source, or collections on the GitHub store. Name the Source with content.check({ source, sha }).` })
        names.splice(0, names.length, ...github)
      }
      const sources: ContentCheckResult["sources"] = []
      const findings: ContentCheckFinding[] = []
      const loaded = new Map(await Promise.all(names.map(async name => [name, await loadCheckInput(name, sha)] as const)))
      const targets = await loadCheckTargets(names)
      for (const name of names) {
        const inspected = loaded.get(name)!
        const checked = checkContentDocuments({
          ...inspected.input,
          targets: [...targets, ...[...loaded].filter(([source]) => source !== name).map(([, value]) => value.input)],
        })
        sources.push({ source: name, sha: inspected.sha, pages: checked.pages })
        findings.push(...checked.findings)
      }
      if (!collections.length || (sha !== undefined && names.length)) return contentCheckResult(sources, findings)
      const checked = await checkContentCollections(documents!, collections, sha === undefined ? { ref: ref ?? "published" } : { revision: sha }, canRead)
      return contentCheckResult(sources, [...findings, ...checked.findings], checked.collections)
    },
    // SAFETY: The wrapper forwards the path and options without changing the generic document result.
    get: fresh((target, key: string, opts?: Parameters<ContentHub["get"]>[1]) => target.get(key, opts), readScope.key, rewriteContentLinks) as ContentHub["get"],
    navigation: fresh((target, names?: Parameters<ContentHub["navigation"]>[0]) => target.navigation(names), readScope.names),
    handler: fresh((target, request: Request) => withContentRouteErrors(() => target.handler(request)), readScope.request, rewriteJsonLinks),
    // SAFETY: The wrapper forwards the names unchanged, so Comark's registry types of the result hold.
    list: fresh((target, names?: string | readonly string[]) => target.list(names === undefined ? undefined : [names].flat()), readScope.names) as ContentRuntimeList,
    searchSections: fresh(async (target, names?: string | readonly string[], opts?: ContentSearchSectionsOptions) => {
      const sections: ContentSourceSearchSection[] = []
      const picked = names === undefined ? target.instances : [names].flat().map(name => target.from(name))
      for (const instance of picked) {
        for (const file of (await instance.snapshot()).items) {
          if (file.meta.kind !== "document" || !file.nodes) continue
          const title = typeof file.data.title === "string" ? file.data.title : ""
          for (const section of contentSearchSections({ path: file.path, title, nodes: file.nodes }, opts))
            sections.push({ ...section, source: instance.name, key: file.meta.key })
        }
      }
      return sections
    }, readScope.names),
    search: fresh((target, names: string[], query: string, opts?: Parameters<ContentHub["search"]>[1]) => target.search(query, { ...opts, instances: names }), names => readScope.names(names)),
    manifest: fresh(target => target.manifest(), () => undefined),
    stat: (key: string) => previewHub().stat(key),
    // SAFETY: Each wrapper forwards the name unchanged, so the generic builder and instance types of the hub hold.
    query: ((name: string) => previewHub().query(name)) as ContentRuntime["query"],
    from: ((name: string) => previewHub().from(name)) as ContentRuntime["from"],
    async dispose() {
      disposed = true
      documentsRuntime?.dispose()
      await Promise.all([documentMarkdownParser.dispose(), heads.dispose(), ...sourceInstances.map(instance => instance.dispose()), baseHubs.dispose(), ...[...tenantRuntimes.opened()].map((opened) => {
        opened.documents.dispose()
        return opened.close()
      })])
    },
    getSource: (name = "default") => {
      const view = activeRef()?.view
      return (view?.name === name ? view : hubs().hub.instances.find(instance => instance.name === name))?.getSource(name)
    },
    cache: {
      get: <T = ContentFile>(key: string) => cacheForKey(key).get<T>(key),
      async set<T = ContentFile>(key: string, value: T) {
        await cacheForKey(key).set(key, value)
        routeIndex.bump(key.slice(0, key.indexOf(":")))
      },
      async invalidate(key: string) {
        await cacheForKey(key).invalidate(key)
        routeIndex.bump(key.slice(0, key.indexOf(":")))
      },
      async expire(key: string) {
        await cacheForKey(key).expire(key)
        routeIndex.bump(key.slice(0, key.indexOf(":")))
      },
      async clear(name?: string) {
        const current = hubs().hub.instances
        await Promise.all((name ? [from(name, current)] : current).map(instance => instance.cache.clear()))
        routeIndex.bump(name)
      },
      async keys(name?: string) {
        const current = hubs().hub.instances
        const selected = name ? [from(name, current)] : current
        return (await Promise.all(selected.map(instance => instance.cache.keys()))).flat()
      },
      async refresh(name: string) {
        const items = await from(name, hubs().hub.instances).refresh()
        routeIndex.bump(name)
        return items
      },
      async snapshot(name: string, opts?: CacheArtifactOptions) {
        const instance = from(name, hubs().hub.instances)
        const items = await instance.refresh()
        routeIndex.bump(name)
        return buildArtifact(name, JSON.stringify({ items, time: Date.now() }), opts)
      },
    },
  }
  if (hub.media) Object.defineProperty(ambient, "media", { enumerable: true, get: () => previewHub().media })
  setContentSnapshotTargets(ambient, snapshotTargets)
  for (const instance of instances) {
    for (const key of Object.keys(instance)) {
      if (!Object.hasOwn(ambient, key)) Object.defineProperty(ambient, key, { enumerable: true, get: () => Reflect.get(from(instance.name, previewHub().instances), key) })
    }
  }
  if (documentsRuntime) registerContentCollectionsRuntime(ambient, documentsRuntime)
  registerContentPageCatalog(ambient, async site => (await markdownPages(site)).map(page => contentPageSummary(page, site)))
  setContentTenantRequests(ambient, tenantRequests)
  const boundBase = contentBoundRuntime(tenantRequests, ambient, base)
  const tenant = (id: string) => tenantRuntimes.tenant(id).bound()
  Object.assign(ambient, {
    base: boundBase,
    tenant,
    forRequest: async (request: Request) => {
      const id = await tenantRequests.forRequest(request)
      return id === null ? boundBase : tenant(id)
    },
  })
  // SAFETY: The instances install the declared plugin methods, the hub composes built-in methods, and with `tenants` the root has the members of ContentRootKey.
  return (tenants === undefined ? ambient : contentTenantRoot(ambient)) as ContentRequestRuntime<TPlugins, TCollections> | ContentTenantRoot<TPlugins, TCollections>
}

function pagePath(path: string): string {
  const bare = path.split(/[?#]/, 1)[0]!.replace(/\/+$/, "")
  return (bare.startsWith("/") ? bare : `/${bare}`).toLowerCase()
}

/**
 * Serve the Comark Content Web handler as a Fetchable route. With a Content runtime, each request first asks
 * `authorize` with `action: "read"`, unless `defineContent({ access: "public" })` or there is no policy. A denied
 * request gets 401 without a user and 403 with one. An answer that `authorize` decided, and a request with a valid
 * preview cookie, which reads the `draft` ref, get `Cache-Control: private, no-store`.
 */
export function defineContentHandler(
  host: ContentHost<Pick<ComarkContent, "handler"> & ContentReadAccess & { preview?: ContentPreview }>,
  options: ContentHandlerOptions = {},
): ContentHandler {
  const content = contentRequestRuntime(host)
  return {
    async fetch(request) {
      if (content.route === false) return new Response("Not Found", { status: 404 })
      return await serveContentTenant(content, request, async () => {
        const denied = await contentReadDenied(content, request, options)
        if (denied) return denied
        const dispatch = () => content.handler(request)
        return contentReadResponse(content, await (content.preview ? content.preview.run(request, dispatch) : dispatch()))
      })
    },
  }
}

function isComarkParsePlugin(plugin: unknown): plugin is { name?: unknown } {
  if (typeof plugin !== "object" || plugin === null) return false
  return "pre" in plugin || "post" in plugin || "markdownItPlugins" in plugin
}

async function rewriteJsonLinks(response: Response, prefix: string, query: string | undefined): Promise<Response> {
  if (!response.headers.get("content-type")?.includes("json")) return response
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("etag")
  return new Response(JSON.stringify(rewriteContentLinks(await response.json(), prefix, query)), { status: response.status, statusText: response.statusText, headers })
}

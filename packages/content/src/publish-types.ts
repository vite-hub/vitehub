/** One document `publish({ expect })` must find on the draft before it publishes it. */
export interface ContentPublishExpectation {
  /** Collection name. An unknown name throws `CONTENT_COLLECTION_UNKNOWN`. */
  collection: string
  /** Document id. Omit it for a singleton defined with `singleton()`. */
  id?: string
  /** The locale of the document in a collection with `locales`. Defaults to the source locale. */
  locale?: string
  /** The draft digest that was reviewed, from `status()` or `get({ ref: 'draft' })`. `null` expects the document deleted on the draft. */
  digest: string | null
}

export interface ContentPublishOptions<TCollection extends string = string> {
  /** Publish one collection. Omit to publish every collection. Cannot be combined with `expect`. */
  collection?: TCollection
  /** Publish only these documents of `collection`. Requires `collection`. Cannot be combined with `expect`. */
  ids?: readonly string[]
  /**
   * Publish exactly these documents, and only if each draft digest still matches. A draft saved after review throws
   * `WORKSPACE_CONFLICT` instead of being published. Confirm and approve flows must publish this way.
   */
  expect?: readonly ContentPublishExpectation[]
  /** Refuse to publish either side of a pending rename without the other in the same locale. */
  requireRenamePairs?: boolean
  /** The value of `head('published')` the caller reviewed, or null before the first publish. A different head throws `WORKSPACE_CONFLICT`. */
  ifHead?: string | null
  message?: string
  /** JSON-safe revision metadata, such as the author. The `content` key is reserved. */
  metadata?: Record<string, unknown>
}

/** A document whose draft no longer matches `publish({ expect })`. */
export interface ContentPublishMismatch {
  collection: string
  id: string
  /** The locale of the document, in a collection with `locales`. */
  locale?: string
  /** The digest the caller expected. */
  expected: string | null
  /** The current draft digest, or null when the draft has no such document. */
  actual: string | null
}

export interface ContentPublishedDocument {
  collection: string
  id: string
  /** The locale of the document, in a collection with `locales`. */
  locale?: string
  change: "add" | "update" | "delete"
  /** The old id of a document that `rename()` moved. That id is in the same publish with `change: "delete"`. */
  renamedFrom?: string
}

/**
 * A Workspace revision as Content returns it. It has the shape of `WorkspaceRevision` from `@vite-hub/workspace`, and
 * Content declares it so its public types do not require the optional Workspace peer.
 */
export interface ContentRevision {
  id: string
  /** The history ref this revision was committed to. */
  ref: string
  parentId: string | null
  createdAt: Date
  message?: string
  metadata?: Record<string, unknown>
  /** How many files the revision has, and their size. The GitHub store leaves them out of lists. */
  files?: number
  bytes?: number
}

/** A pull request that a publish opened. */
export interface ContentPullRequest {
  number: number
  url: string
}

/** The preview link of one page that a pull request publishes. */
export interface ContentPublishPreview {
  collection: string
  id: string
  /** The locale of the document, in a collection with `locales`. */
  locale?: string
  /** The `/pr/<number>/<path>` URL of the document `url`, with a signed `?vitehub-content-token`. Absolute with `seo.site`. */
  url: string
  /** When the signed link stops working: one hour after the publish, as for `content.preview`. */
  expiresAt: Date
}

export interface ContentPublishResult {
  /** The new `published` revision, or null when nothing differed from the draft. With a pull request: the commit on its branch. */
  revision: ContentRevision | null
  documents: ContentPublishedDocument[]
  /** Set when the GitHub store publishes with `publish: 'pr'`: the documents reach `published` when this pull request merges. */
  pullRequest?: ContentPullRequest
  /** `true` while `pullRequest` is open. `onPublish()` listeners run when `published` changes, not now. */
  pending?: true
  /**
   * With `pullRequest` and `defineContent({ previews: true })`: a signed `/pr/<number>/<path>` link for each published
   * document with a `url`. The pull request is private, as every CMS publish branch is, so the link carries a token.
   */
  previews?: ContentPublishPreview[]
  /** With `invalidate`: the cache tags that this publish dropped, and the ones it could not. */
  cache?: ContentPublishCache
}

/** A function that drops the cached entries with these tags, such as `invalidateTag` from `vite-hub/cache`. */
export type ContentInvalidate = (tags: string[]) => unknown

export interface ContentPublishCache {
  dropped: string[]
  failed: string[]
  /** Set when `invalidate` failed twice. The publish itself succeeded. */
  warning?: { code: "CONTENT_INVALIDATE_FAILED", message: string }
}

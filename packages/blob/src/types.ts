import type { HostRequestEvent, ViteHubContext } from "@vite-hub/runtime/internal/h3"
import type { H3Event } from "h3"
import type { AccessAuthorize, AnonymousAccessAuthorize, Duration, Result } from "@vite-hub/runtime"

import type { BlobImagesOptions, BlobImageVariant, MediaCrop, MediaFocalPoint, MediaRecord, MediaUpdate, MediaVariantEntry } from "./media/types.ts"
import type { BlobCapabilities } from "./capabilities.ts"

export type BlobDriver =
  | "azure"
  | "cloudflare"
  | "fs"
  | "gcs"
  | "minio"
  | "netlify-blobs"
  | "s3"
  | "vercel"
export type BlobType = "audio" | "blob" | "image" | "pdf" | "text" | "video" | `${string}/${string}`
export type SizeUnit = "B" | "GB" | "KB" | "MB"
type PowOf2 = 1 | 2 | 4 | 8 | 16 | 32 | 64 | 128 | 256 | 512 | 1024
export type BlobSize = `${PowOf2}${SizeUnit}`

/** Options of `blob.get()`. */
export interface BlobGetOptions {
  /** The most bytes to read. A larger object returns `BLOB_READ_TOO_LARGE`. */
  maxBytes?: number
}

export interface BlobObject {
  pathname: string
  contentType: string | undefined
  /**
   * The size in bytes. Every driver sets it, except Netlify Blobs for an object that something other than ViteHub wrote:
   * the host keeps no size for it, so `size` is missing, not 0.
   */
  size?: number
  etag: string | undefined
  uploadedAt: Date
  metadata: Record<string, string>
  cacheControl?: string
  url?: string
}

export interface BlobListOptions {
  /** The `cursor` of the last page. `null` and `undefined` start at the first page. */
  cursor?: string | null
  folded?: boolean
  limit?: number
  prefix?: string
}

export interface BlobListResult {
  /** `null` on the last page. */
  cursor: string | null
  folders: string[]
  items: BlobObject[]
}

/**
 * Options of one write. Access is not one of them: who can read an object depends on the store and on `blob.serve`.
 */
export interface BlobPutOptions {
  addRandomSuffix?: boolean
  contentLength?: string
  cacheControl?: string
  contentType?: string
  metadata?: Record<string, string>
  prefix?: string
  /** @internal Workspace history writes pass `false`, so internal objects emit no `blob.upload` event. */
  events?: false
}

/**
 * A condition of one `put()`. The store checks it and writes in one step, so a write from another process between your
 * read and your write makes the `put()` fail with `BLOB_CONFLICT` and keeps the other write.
 */
export type BlobPutCondition =
  | {
    /** Write only when the stored object still has this `etag`, from `head()`, `put()`, or `list()` of the same store. */
    ifMatch?: string
    overwrite?: true
  }
  | {
    ifMatch?: never
    /** `false` writes only when no object exists at the pathname. Defaults to `true`. */
    overwrite: false
  }

/** The condition of `put()` as a driver gets it. */
export type BlobDriverPutCondition = { type: "create" } | { type: "replace", etag: string }

export type BlobPutBody = string | ReadableStream<unknown> | ArrayBuffer | ArrayBufferView | Blob

export type BlobOperation = "copy" | "delete" | "get" | "head" | "list" | "media" | "multipart" | "put" | "serve" | "sign" | "upload"
/**
 * `BLOB_CONFLICT` reports a copy or a media move onto an existing object, the removal of a non-empty folder, or a
 * `put()` whose `ifMatch` or `overwrite: false` condition does not hold.
 * `BLOB_INVALID_CURSOR` reports a list `cursor` that no `list()` result of the store returned.
 * `BLOB_PATHNAME_TOO_LONG` reports a pathname above the host limit, such as 1024 bytes on Cloudflare R2.
 * `BLOB_OPERATION_UNSUPPORTED` reports a call that the driver cannot run. `blob.capabilities` lists what it can run.
 * The `_INVALID` codes and `BLOB_DELETE_PREFIX_EMPTY` report an option that the call refused before it reached the provider.
 */
export type BlobErrorCode =
  | "BLOB_CONFLICT"
  | "BLOB_DELETE_PREFIX_EMPTY"
  | "BLOB_INVALID_CURSOR"
  | "BLOB_LIST_LIMIT_INVALID"
  | "BLOB_MULTIPART_PART_NUMBER_INVALID"
  | "BLOB_NOT_FOUND"
  | "BLOB_OPERATION_FAILED"
  | "BLOB_OPERATION_UNSUPPORTED"
  | "BLOB_PATHNAME_INVALID"
  | "BLOB_READ_LIMIT_INVALID"
  | "BLOB_READ_TOO_LARGE"
  | "BLOB_PATHNAME_TOO_LONG"
  | "BLOB_PUT_ACCESS_INVALID"
  | "BLOB_RESERVED_PATH"
  | "BLOB_SIGN_CONTENT_LENGTH_INVALID"
  | "BLOB_SIGN_EXPIRES_IN_INVALID"
  | "BLOB_SIGN_MAX_SIZE_INVALID"
  | "BLOB_STORE_ACCESS_MISMATCH"
  | "BLOB_STORE_READ_ONLY"

/**
 * Options of `blob.sign()`. `expiresIn` is how long the link works: a whole number of seconds, or a duration such as
 * `"15m"`.
 */
export type BlobSignOptions =
  | {
    /**
     * Send `Content-Disposition: attachment`, so a browser saves the file and does not open it. `true` uses the last
     * segment of the pathname as the file name. A string sets the file name. A driver that cannot bind it to the link
     * returns `BLOB_OPERATION_UNSUPPORTED`.
     */
    download?: boolean | string
    expiresIn: number | Duration
    method: "GET"
  }
  | {
    /**
     * The exact size of the body in bytes. The provider rejects a body of another size. `capabilities.signContentLength`
     * tells if the driver binds it.
     */
    contentLength?: number
    contentType?: string
    /** Accept the upload only when no object exists at the pathname. `capabilities.signCreateOnly` tells if the driver binds it. */
    createOnly?: boolean
    expiresIn: number | Duration
    /** The largest body that the upload accepts, such as `"8MB"`. `capabilities.signMaxSize` tells if the driver binds it. */
    maxSize?: BlobSize
    method: "PUT"
  }

/** What a driver's `sign()` gets: `expiresIn` is always whole seconds. */
export type BlobDriverSignOptions = BlobSignOptions & { expiresIn: number }

export interface BlobSignedRequest {
  headers: Record<string, string>
  method: "GET" | "PUT"
  url: string
}

/** One uploaded part. Pass every part to `complete()` in any order. */
export interface BlobMultipartPart {
  etag: string
  partNumber: number
}

/** Options for a new multipart upload. Size and type checks belong to the route that accepts the upload. */
export type BlobMultipartOptions = Omit<BlobPutOptions, "contentLength">

/** A multipart upload as a driver implements it. Methods throw on failure. */
export interface BlobDriverMultipartUpload {
  pathname: string
  uploadId: string
  abort(): Promise<void>
  complete(parts: BlobMultipartPart[]): Promise<BlobObject>
  uploadPart(partNumber: number, body: BlobPutBody): Promise<BlobMultipartPart>
}

/** A multipart upload. Each method returns `[error, value]`. */
export interface BlobMultipartUpload {
  /** Final object pathname, after `prefix` and `addRandomSuffix`. Use it to resume the upload. */
  pathname: string
  uploadId: string
  abort(): Promise<Result<void, BlobErrorCode>>
  complete(parts: BlobMultipartPart[], options?: { events?: false }): Promise<Result<BlobObject, BlobErrorCode>>
  uploadPart(partNumber: number, body: BlobPutBody): Promise<Result<BlobMultipartPart, BlobErrorCode>>
}

/** Bytes of an object: `length` bytes from `offset` (to the end without `length`), or the last `suffix` bytes. */
export type BlobDriverByteRange = { offset: number, length?: number } | { suffix: number }

/** Bytes of an object that `blob.stream()` reads: `length` bytes from `offset` (to the end without `length`), or the last `suffix` bytes. */
export type BlobByteRange = BlobDriverByteRange

/** Options of `blob.stream()`. */
export interface BlobStreamOptions {
  /** Read only these bytes. A zero length, a zero suffix or an offset at or past the end gives an empty `body`. */
  range?: BlobByteRange
}

/** An object and a stream of its bytes. `object.size` is the size of the whole object, not of the range. */
export type BlobStream = BlobDriverStream

export interface BlobDriverStreamOptions {
  etag?: string
  range?: BlobDriverByteRange
}

/** An object and a stream of its bytes, or of the requested range of them, read in one storage call. */
export interface BlobDriverStream {
  object: BlobObject & { size: number }
  /** Empty when the range selects no bytes. */
  body: ReadableStream
}

export interface BlobDriverReadOptions {
  /** Bypass stale reads when the provider supports it. */
  fresh?: boolean
}

export interface BlobDriverAdapter<TOptions> {
  /** What the driver can do. Without it, ViteHub infers flags from methods, but `nativeRange` defaults to `false`. */
  readonly capabilities?: BlobCapabilities
  checkHealth?(): Promise<void>
  /** Canonical identity for drivers that resolve pathname aliases. */
  canonicalPathname?(pathname: string): string
  name: string
  options: TOptions
  /**
   * Copy an object with its content type and custom metadata, in the provider when it can. Returns `null` when `from`
   * does not exist. Without it, `copy()` reads the object and writes it again.
   */
  copy?(from: string, to: string): Promise<BlobObject | null>
  createMultipartUpload?(pathname: string, options: BlobMultipartOptions): Promise<BlobDriverMultipartUpload>
  delete(pathnames: string | string[]): Promise<void>
  get(pathname: string, options?: BlobDriverReadOptions): Promise<Blob | null>
  getArrayBuffer(pathname: string, options?: BlobDriverReadOptions): Promise<ArrayBuffer | null>
  /** Read with a byte limit without buffering the whole source before checking it. */
  getBounded?(pathname: string, maxBytes: number): Promise<Blob | null>
  /**
   * Stream an object, or a range of it, with its metadata, without reading it into memory. `serve()` uses it when the
   * driver has it. With `etag` (an `etag` the driver returned), returns `false` once the object has changed.
   */
  getStream?(pathname: string, options?: BlobDriverStreamOptions): Promise<BlobDriverStream | false | null>
  head(pathname: string, options?: BlobDriverReadOptions): Promise<BlobObject | null>
  list(options?: BlobListOptions): Promise<BlobListResult>
  put(pathname: string, body: BlobPutBody, options?: BlobPutOptions): Promise<BlobObject>
  /**
   * Write only when `condition` holds, checked and written in one step. Returns `null` when it does not hold. Without
   * it, a conditional `put()` returns `BLOB_OPERATION_UNSUPPORTED`.
   */
  putIf?(pathname: string, body: BlobPutBody, options: BlobPutOptions, condition: BlobDriverPutCondition): Promise<BlobObject | null>
  resumeMultipartUpload?(pathname: string, uploadId: string): Promise<BlobDriverMultipartUpload>
  /** `store` names the Blob Store, for a driver that signs links to the app itself. */
  sign?(pathname: string, options: BlobDriverSignOptions, context: { store: string }): Promise<BlobSignedRequest>
  /** The public URL of an object, or `undefined` when the store has none. */
  url?(pathname: string): Promise<string | undefined>
}

/**
 * What `handleUpload()` reads: a web Request, or a request event such as the event of a Nitro 3, H3, or `nuxt/server`
 * handler.
 */
export type BlobUploadEvent = Request | ViteHubContext | HostRequestEvent

/**
 * A request event that `handleMultipartUpload()` reads: its request, and the `action` and `pathname` route params in
 * `context.params`. The event of a Nitro 3, H3, or `nuxt/server` handler has both.
 */
export type BlobMultipartEvent = (ViteHubContext | HostRequestEvent) & { context: { params?: Record<string, string | undefined> } }

export interface BlobUploadOptions {
  /** Form field that holds the files. Defaults to `"files"`. */
  formKey?: string
  /** Accept more than one file. Defaults to `true`. `false` is the same as `maxFiles: 1`. */
  multiple?: boolean
  /**
   * The most files that `formKey` accepts. A request with more files gets an H3 400 error before the extra files are
   * read. Defaults to no limit.
   */
  maxFiles?: number
  /** Validate each file with `ensureBlob()` before it is stored. */
  ensure?: BlobEnsureOptions
  /** Options for each `put()`. The file name is the pathname. */
  put?: BlobPutOptions
  /**
   * Also accept direct uploads. The client asks this route for a signed `PUT`, sends the file straight to storage, and
   * then asks this route to complete the upload. The file skips the request body limit of the host. Needs
   * `VITEHUB_SECRET`. The route still accepts a form.
   */
  direct?: boolean
  /**
   * Runs for each file before it is stored or signed. Throw to reject the file, for example with an H3 error. Return
   * `{ pathname }` to store the file under another pathname. `put.prefix` and `put.addRandomSuffix` still apply.
   */
  onBeforeUpload?: (file: BlobBeforeUploadFile) => BlobBeforeUploadResult | Promise<BlobBeforeUploadResult>
  /**
   * Runs for each stored file. In direct mode, it runs in the `complete` step, which the client sends. A client that
   * stops after the `PUT`, such as a closed tab, skips it.
   */
  onCompleted?: (object: BlobObject, request: Request) => void | Promise<void>
}

/** A file that `handleUpload()` is about to store or sign. */
export interface BlobBeforeUploadFile {
  /** The pathname before `put.prefix` and `put.addRandomSuffix`: the file name, without folders. */
  pathname: string
  /** The content type that the client sent. `ensure.types` already checked it. */
  contentType: string
  /** The size in bytes. In direct mode it is the size that the client declares, and `complete` checks it again. */
  size: number
  request: Request
}

export type BlobBeforeUploadResult = void | { pathname?: string }

/**
 * A step of a direct upload that `handleUpload({ direct: true })` returns. `sign` gives the `PUT` to send and the
 * ticket for `complete`. `form` means that the store cannot sign uploads, so the client sends the file as a form.
 */
export type BlobDirectUploadStep =
  | { action: "sign", pathname: string, request: BlobSignedRequest, ticket: string }
  | { action: "form" }

export interface BlobMultipartHandlerOptions {
  /** Options for `createMultipartUpload()`. The client sends only the content type. */
  create?: BlobMultipartOptions
  /**
   * Limit the upload. `create` checks `types` against the content type, and `maxSize` against the size that the client
   * declares. `upload` rejects a larger part, and `complete` deletes an object whose size or stored content type
   * fails the policy.
   */
  ensure?: BlobEnsureOptions
}

/** What `handleMultipartUpload()` returns for each action. */
export type BlobMultipartHandlerResult =
  | { action: "abort" }
  | { action: "complete", object: BlobObject }
  | { action: "create", pathname: string, uploadId: string }
  | { action: "upload", part: BlobMultipartPart }

export interface BlobEnsureOptions {
  maxSize?: BlobSize
  types?: BlobType[]
}

export interface BlobServeResponseOptions {
  /** Defaults to the `Cache-Control` of `headers`, or `private, no-cache`. */
  cacheControl?: string
  /**
   * Send `Content-Disposition: attachment`, so a browser saves the file and does not open it. `true` uses the last
   * segment of the pathname as the file name. A string sets the file name.
   */
  download?: boolean | string
  /**
   * On Cloudflare, keep the object or image variant in the cache of the location that runs the Worker for `maxAge`
   * seconds, and answer the next `GET` requests there from that cache, without reading storage. A later write to the
   * pathname is not seen until the entry expires, so give a long `maxAge` only to pathnames that are never written
   * again. Call `serve()` after your own authorization: a cached object is served to whoever reaches the call. Other
   * hosts, `HEAD` requests, and `transform` read storage each time.
   */
  edgeCache?: { maxAge: number }
  /** More headers for a response that serves the object, including `206`, `304`, and `416`. Error responses do not get them. */
  headers?: Record<string, string>
  /**
   * Serve a resized, cropped, or re-encoded image. The generated serve route reads it from `?w=&h=&fit=&fmt=&q=&crop=`.
   * Non-image objects, GIF and SVG serve the original. Manual replacements also work without a transformer.
   */
  variant?: BlobImageVariant
  /** Serve and cache a derived object without exposing the original. Takes precedence over `variant`. */
  transform?: {
    /** Change this key when the transformation or its parameters change. */
    key: string
    run: (original: Blob) => Blob | Promise<Blob>
  }
}

export interface BlobMediaPutOptions extends Omit<BlobPutOptions, "contentLength"> {
  alt?: string
  caption?: string
  crops?: Record<string, Pick<MediaCrop, "aspect" | "focal">>
  /** Return the existing record when the store already holds the same bytes, instead of writing a copy. Defaults to `false`. */
  dedupe?: boolean
  focal?: MediaFocalPoint
}

export interface BlobMediaUploadOptions {
  /** Return existing records for files whose bytes the store already holds. Defaults to `true`. */
  dedupe?: boolean
  /** Validate each file with `ensureBlob()` before it is stored. */
  ensure?: BlobEnsureOptions
  /** Folder for the uploaded files, such as `"posts/2026"`. */
  folder?: string
  /** Form field that holds the files. Defaults to `"files"`. */
  formKey?: string
  /** Accept more than one file. Defaults to `true`. */
  multiple?: boolean
  /** Options for each stored file. The file name is the pathname inside `folder`. */
  put?: Omit<BlobMediaPutOptions, "dedupe">
}

export interface BlobMediaListOptions {
  cursor?: string
  /** List one folder level. Defaults to `true`. */
  folded?: boolean
  /** From 1 to 1000. Defaults to 100. */
  limit?: number
  /** Folder or pathname prefix, such as `"posts/"`. */
  prefix?: string
}

export interface BlobMediaListResult {
  /** `null` on the last page. */
  cursor: string | null
  /** Child folders, each ending in `/`. ViteHub's reserved folders are hidden. */
  folders: string[]
  /**
   * Records of the listed objects. An object without a current record lists with its object fields and any stored
   * alt text, caption, focal point, and crops. `media.get()` reads it and stores a full record.
   */
  items: MediaRecord[]
}

/**
 * Media records, folders, and image variants of one Blob Store. Records are JSON objects in the same store, so
 * they work on every driver. Writes are last-writer-wins: a record, its object, and its crops change in separate
 * provider calls, so concurrent editors of one item can overwrite each other.
 */
export interface BlobMedia {
  /** Create an empty folder. It holds a `.keep` object, which `media.list()` hides. */
  createFolder(path: string): Promise<Result<void, BlobErrorCode>>
  /** Read the record of an object. Builds and stores it when it is missing or the object changed. `null` when the object does not exist. */
  get(pathname: string | { pathname: string }): Promise<Result<MediaRecord | null, BlobErrorCode>>
  /** Store the files of a `multipart/form-data` request as media. */
  handleUpload(event: BlobUploadEvent, options?: BlobMediaUploadOptions): Promise<Result<MediaRecord[], BlobErrorCode>>
  /** List records and folders. */
  list(options?: BlobMediaListOptions): Promise<Result<BlobMediaListResult, BlobErrorCode>>
  /** Copy an object, its record, and its crop replacements to `to`, then delete the source and its variants. */
  move(from: string, to: string, options?: { overwrite?: boolean }): Promise<Result<MediaRecord, BlobErrorCode>>
  /** Move every object of a folder. Fails with `BLOB_CONFLICT` when the destination folder is not empty. */
  moveFolder(from: string, to: string): Promise<Result<{ moved: number }, BlobErrorCode>>
  /** Store an object, probe its dimensions, hash it, and write its record. */
  put(pathname: string, body: BlobPutBody, options?: BlobMediaPutOptions): Promise<Result<MediaRecord, BlobErrorCode>>
  /** Delete an object, its record, its crop replacements, and its variants. */
  remove(pathname: string): Promise<Result<void, BlobErrorCode>>
  /** Delete an empty folder. Fails with `BLOB_CONFLICT` when it holds objects, unless `force` is set. */
  removeFolder(path: string, options?: { force?: boolean }): Promise<Result<{ removed: number }, BlobErrorCode>>
  /**
   * Upload an image that replaces one crop, or pass `null` to go back to cropping the original. A new crop takes the
   * aspect of the replacement.
   */
  replaceCrop(pathname: string, crop: string, body: BlobPutBody | null): Promise<Result<MediaRecord, BlobErrorCode>>
  /** Change alt text, caption, focal point, or crops. Focal point and crop changes clear cached variants. */
  update(pathname: string, patch: MediaUpdate): Promise<Result<MediaRecord, BlobErrorCode>>
  /** List cached variants of an object and its crop replacements. */
  variants(pathname: string): Promise<Result<MediaVariantEntry[], BlobErrorCode>>
}

/** Options of `blob.copy()`. */
export interface BlobCopyOptions {
  /** Replace an object at `to`. Defaults to `false`: the copy fails with `BLOB_CONFLICT`, as `media.move()` does. */
  overwrite?: boolean
}

/** Options of `delete({ prefix })`. */
export interface BlobDeletePrefixOptions {
  /** Delete every object whose pathname starts with this prefix, such as `"runs/42/"`. It must not be empty. */
  prefix: string
}

/** Result of `delete({ prefix })`. */
export interface BlobDeletePrefixResult {
  /** Number of objects that the delete found and removed. */
  deleted: number
}

/**
 * The request that `serve()` answers: the web `Request` of the host. It names only what every `Request` type has, so
 * the `Request` of other declarations is accepted, such as `event.req` of H3 in an app with the Cloudflare Workers types.
 */
export type BlobServeRequest = Pick<Request, "headers" | "method" | "signal" | "url">

export interface BlobStorage {
  /** What the driver of this store can do. A call that needs a `false` flag returns `BLOB_OPERATION_UNSUPPORTED`. */
  readonly capabilities: BlobCapabilities
  /** Media records, folders, and image variants. */
  readonly media: BlobMedia
  /**
   * Copy an object to `to` in the same store, with its content type and custom metadata. Returns the new object.
   * `from` must exist (`BLOB_NOT_FOUND`), and `to` must be empty unless `overwrite` is set (`BLOB_CONFLICT`).
   * `to` follows the rules of `put()`. The provider copies the bytes when it can: S3 and Vercel Blob copy on the server,
   * the `fs` driver copies the file. R2 streams the object from the binding. Netlify Blobs reads and writes it.
   */
  copy(from: string, to: string, options?: BlobCopyOptions): Promise<Result<BlobObject, BlobErrorCode>>
  /** Start a multipart upload, when `capabilities.multipart` is `true`. */
  createMultipartUpload(pathname: string, options?: BlobMultipartOptions): Promise<Result<BlobMultipartUpload, BlobErrorCode>>
  /**
   * Delete one or more objects. A missing object is not an error. Deletes are unconditional and can remove a concurrent
   * rewrite. A batch is not atomic. If one request fails, other requests can still delete objects after the call returns.
   */
  delete(pathnames: string | string[]): Promise<Result<void, BlobErrorCode>>
  /**
   * Delete every object under `prefix`, page by page, on every driver. Returns how many objects it deleted. Objects under
   * the reserved `.vitehub/` and `_vitehub/derived|media/` paths stay unless the prefix itself is in one of them. An
   * empty prefix returns `BLOB_DELETE_PREFIX_EMPTY`, so a missing value never empties a store.
   */
  delete(options: BlobDeletePrefixOptions): Promise<Result<BlobDeletePrefixResult, BlobErrorCode>>
  /**
   * Read an object into a `Blob`, or `null` when it does not exist. With `maxBytes`, an object over the limit returns
   * `BLOB_READ_TOO_LARGE`. Built-in drivers reject known oversized objects without buffering the payload, and stop
   * reading when the bytes received exceed the limit.
   */
  get(pathname: string, options?: BlobGetOptions): Promise<Result<Blob | null, BlobErrorCode>>
  /** Serve the `create`, `upload`, `complete`, and `abort` requests that the multipart client sends. */
  handleMultipartUpload(event: BlobMultipartEvent, options?: BlobMultipartHandlerOptions): Promise<Result<BlobMultipartHandlerResult, BlobErrorCode>>
  /** Store the files of a `multipart/form-data` request. */
  handleUpload(event: BlobUploadEvent, options?: BlobUploadOptions & { direct?: false }): Promise<Result<BlobObject[], BlobErrorCode>>
  /**
   * Store the files of a form, or answer a step of a direct upload: `sign` returns a `BlobDirectUploadStep`, and
   * `complete` checks the stored object and returns it in an array.
   */
  handleUpload(event: BlobUploadEvent, options: BlobUploadOptions & { direct: true }): Promise<Result<BlobObject[] | BlobDirectUploadStep, BlobErrorCode>>
  handleUpload(event: BlobUploadEvent, options: BlobUploadOptions): Promise<Result<BlobObject[] | BlobDirectUploadStep, BlobErrorCode>>
  head(pathname: string): Promise<Result<BlobObject | null, BlobErrorCode>>
  list(options?: BlobListOptions): Promise<Result<BlobListResult, BlobErrorCode>>
  /**
   * Write an object. With `ifMatch` or `overwrite: false`, the write happens only when the condition holds, and
   * otherwise returns `BLOB_CONFLICT`. Every driver checks the condition in the provider, except `fs`, which checks it
   * in the process: two processes that write one `fs` store can still overwrite each other.
   */
  put(pathname: string, body: BlobPutBody, options?: BlobPutOptions & BlobPutCondition): Promise<Result<BlobObject, BlobErrorCode>>
  /** Continue a multipart upload in a later request. */
  resumeMultipartUpload(pathname: string, uploadId: string): Promise<Result<BlobMultipartUpload, BlobErrorCode>>
  sign(pathname: string, options: BlobSignOptions): Promise<Result<BlobSignedRequest, BlobErrorCode>>
  /**
   * The URL of an object, or `null` when it has none. A store with a public URL returns it. Another store that
   * `blob.serve` serves, such as `fs`, Netlify Blobs, an R2 binding, or a private Vercel Blob store, returns its served
   * URL: absolute with `serve.publicBaseUrl`, and otherwise the route path including the Nitro `baseURL`. A store that
   * is not served returns `null`: use `sign()` for it. It does not check that the object exists.
   */
  url(pathname: string): Promise<Result<string | null, BlobErrorCode>>
  /**
   * Answer a `GET` or `HEAD` request for one object. The `Response` has the final status and headers: `200`, `206` or
   * `416` for a `Range`, `304` for `If-None-Match`, `400` for an unsafe pathname, `404` for a missing object or a
   * reserved ViteHub path, and `405` with `Allow: GET, HEAD` for another method. A storage failure throws its `ViteHubError`. Return the `Response` from a route as it is. In
   * an H3 handler, pass `event.req`.
   */
  serve(request: BlobServeRequest, pathname: string, options?: BlobServeResponseOptions): Promise<Response>
  /**
   * Read an object as a stream, or only a byte `range` of it, without reading the whole object into memory. Returns
   * `null` when the object does not exist. R2, S3 and the other files-sdk providers, and `fs` read only the range.
   * Vercel Blob and Netlify Blobs read the object and cut the range from it.
   */
  stream(pathname: string, options?: BlobStreamOptions): Promise<Result<BlobStream | null, BlobErrorCode>>
  /** Selects a named Blob Store. `{ mode: "read" }` returns a handle without write methods. */
  store(name: BlobStoreName, options?: { mode?: "write" }): BlobStorage
  store(name: BlobStoreName, options: { mode: "read" }): ReadonlyBlobStorage
  store(name: BlobStoreName, options?: BlobStoreOptions): BlobStorage | ReadonlyBlobStorage
}

/** Options of `blob.store()`. */
export interface BlobStoreOptions {
  /** `"read"` returns a handle without write methods. Defaults to `"write"`. */
  mode?: "read" | "write"
}

/**
 * Blob handle from `blob.store(name, { mode: "read" })`. It has only read methods, and `sign()` signs `GET` requests only.
 * It limits this API, not the host: the R2 binding or provider token keeps full access, so it is not a security boundary
 * against code that reads the binding directly. `media.get()` and `serve()` with a transform or variant can still store
 * derived records and variants under the reserved `_vitehub/` prefix. They never change your objects.
 */
export interface ReadonlyBlobStorage {
  readonly capabilities: BlobCapabilities
  /** Media records and image variants, without write methods. */
  readonly media: Pick<BlobMedia, "get" | "list" | "variants">
  get: BlobStorage["get"]
  head: BlobStorage["head"]
  list: BlobStorage["list"]
  serve: BlobStorage["serve"]
  /** Signs a short-lived `GET` request. */
  sign(pathname: string, options: Extract<BlobSignOptions, { method: "GET" }>): Promise<Result<BlobSignedRequest, BlobErrorCode>>
  stream: BlobStorage["stream"]
  url: BlobStorage["url"]
}

/**
 * Cloudflare R2 jurisdiction that keeps bucket data in one region.
 * @see https://developers.cloudflare.com/r2/reference/data-location/#jurisdictional-restrictions
 */
export type CloudflareR2Jurisdiction = "eu" | "fedramp" | "us"

interface HostedBlobStoreConfig {
  remote?: boolean
}

export interface CloudflareR2BlobStoreConfig extends HostedBlobStoreConfig {
  accountId?: string
  accessKeyId?: string
  binding?: string
  bucketName?: string
  defaultUrlExpiresIn?: number
  driver: "cloudflare"
  /** Jurisdiction of the bucket. Sets the wrangler binding, the provisioning request, and the S3 API host. */
  jurisdiction?: CloudflareR2Jurisdiction
  publicBaseUrl?: string
  secretAccessKey?: string
}

export interface FsBlobStoreConfig {
  base?: string
  driver: "fs"
  /** A local store cannot be remote: `remote: true` fails with `BLOB_C0018`. */
  remote?: boolean
  /**
   * Origin of the links that `sign()` returns, such as `https://app.example`. Add the base URL of the app when it has
   * one, such as `https://app.example/app`. Without it, the links start with `/_vitehub/blob-signed/`.
   */
  urlBaseUrl?: string
}

export interface VercelBlobStoreConfig extends HostedBlobStoreConfig {
  access?: "private" | "public"
  allowOverwrite?: boolean
  downloadTimeout?: Duration
  driver: "vercel"
  token?: string
}

/** Supabase Storage via its S3 API. Uses the project's server-side S3 credentials, which bypass RLS. */
export interface SupabaseBlobStoreConfig extends HostedBlobStoreConfig {
  bucket: string
  defaultUrlExpiresIn?: number
  driver: "supabase"
  /** Supabase S3 endpoint. Defaults to SUPABASE_S3_ENDPOINT or the hosted project in SUPABASE_URL. */
  endpoint?: string
  publicBaseUrl?: string
  /** Project region from Storage settings. Defaults to SUPABASE_S3_REGION. */
  region?: string
}

export interface S3BlobStoreConfig extends HostedBlobStoreConfig {
  /**
   * On Cloudflare, the name of a `federated_credentials` binding with `provider: "aws"`. The binding signs each request
   * outside the Worker, so the store cannot sign URLs. Needs `region`.
   */
  binding?: string
  bucket: string
  credentials?: { accessKeyId: string, secretAccessKey: string, sessionToken?: string }
  defaultUrlExpiresIn?: number
  driver: "s3"
  endpoint?: string
  forcePathStyle?: boolean
  publicBaseUrl?: string
  region?: string
  /**
   * On Vercel, the ARN of an IAM role that trusts the Vercel OIDC issuer. ViteHub exchanges the OIDC token of the
   * Function for temporary credentials. A signed URL stops working when they expire. Needs `region`.
   */
  roleArn?: string
}

export interface GcsBlobStoreConfig extends HostedBlobStoreConfig {
  /**
   * On Cloudflare, the name of a `federated_credentials` binding with `provider: "gcp"`. The binding adds the access
   * token outside the Worker, so the store cannot sign URLs.
   */
  binding?: string
  bucket: string
  credentials?: { client_email: string, private_key: string }
  defaultUrlExpiresIn?: number
  driver: "gcs"
  keyFilename?: string
  projectId?: string
  publicBaseUrl?: string
  /** With `workloadIdentityProvider`, the service account to impersonate, such as `blob@app.iam.gserviceaccount.com`. */
  serviceAccount?: string
  /**
   * On Vercel, the Workload Identity provider that trusts the Vercel OIDC issuer:
   * `projects/<NUMBER>/locations/global/workloadIdentityPools/<POOL>/providers/<PROVIDER>`. The store cannot sign URLs.
   */
  workloadIdentityProvider?: string
}

export interface AzureBlobStoreConfig extends HostedBlobStoreConfig {
  accountKey?: string
  accountName?: string
  /**
   * With `managedIdentity`, the client ID of a user-assigned identity. With `tenantId`, the client ID of the app
   * registration that trusts the Vercel OIDC issuer.
   */
  clientId?: string
  connectionString?: string
  container: string
  defaultUrlExpiresIn?: number
  driver: "azure"
  endpoint?: string
  /**
   * On an Azure host, use its managed identity instead of a stored key. The identity needs the Storage Blob Data
   * Contributor role. Without `clientId`, the store uses the system-assigned identity.
   */
  managedIdentity?: boolean
  publicBaseUrl?: string
  sasToken?: string
  /**
   * On Vercel, the Microsoft Entra tenant of the app registration in `clientId`. ViteHub exchanges the OIDC token of
   * the Function for an access token.
   */
  tenantId?: string
}

export interface NetlifyBlobsStoreConfig extends HostedBlobStoreConfig {
  consistency?: "eventual" | "strong"
  deployScoped?: boolean
  driver: "netlify-blobs"
  name: string
  siteID?: string
  token?: string
}

export type BlobStoreConfig =
  | AzureBlobStoreConfig
  | CloudflareR2BlobStoreConfig
  | FsBlobStoreConfig
  | GcsBlobStoreConfig
  | MinioBlobStoreConfig
  | NetlifyBlobsStoreConfig
  | S3BlobStoreConfig
  | SupabaseBlobStoreConfig
  | VercelBlobStoreConfig

export interface MinioBlobStoreConfig extends HostedBlobStoreConfig {
  accessKeyId?: string
  bucket?: string
  defaultUrlExpiresIn?: number
  driver: "minio"
  endpoint?: string
  forcePathStyle?: boolean
  publicBaseUrl?: string
  region?: string
  secretAccessKey?: string
}

export interface ResolvedCloudflareR2BlobStoreConfig extends CloudflareR2BlobStoreConfig, ResolvedBlobStoreSecrets {
  binding: string
  /** Set only in `vite dev` for a store that the Cloudflare preset picks: without the R2 binding, the store uses this local store. */
  localFallback?: ResolvedFsBlobStoreConfig
}

export interface ResolvedFsBlobStoreConfig extends FsBlobStoreConfig {
  base: string
}

export interface ResolvedVercelBlobStoreConfig extends VercelBlobStoreConfig {
  access: "private" | "public"
  /** Absent at runtime when the store uses Vercel OIDC with `BLOB_STORE_ID`. */
  token?: string
  /** Preserves explicit token precedence when build-time masking hides its value. */
  tokenFromConfig?: boolean
}

export interface ResolvedMinioBlobStoreConfig extends MinioBlobStoreConfig {
  bucket: string
  endpoint: string
  forcePathStyle: boolean
  region: string
}

export interface ResolvedBlobStoreSecrets {
  /** The env variable that holds each credential option, by option path. The resolved config has the mask in place of the value. */
  secretEnv?: Record<string, string>
}

export type ResolvedBlobStoreConfig = ResolvedBlobStoreSecrets & (
  | Exclude<BlobStoreConfig, CloudflareR2BlobStoreConfig | FsBlobStoreConfig | MinioBlobStoreConfig | SupabaseBlobStoreConfig | VercelBlobStoreConfig>
  | ResolvedCloudflareR2BlobStoreConfig
  | ResolvedFsBlobStoreConfig
  | ResolvedMinioBlobStoreConfig
  | ResolvedVercelBlobStoreConfig
)

/**
 * The configured Blob stores, by name. ViteHub writes it to `.vitehub/types/blob.d.ts` from `blob.stores`, so
 * `blob.store()` rejects an unknown name before the app runs.
 */
export interface BlobStoreRegistry {}

/** A key of `blob.stores`. Before ViteHub writes the generated types, any name type checks. */
export type BlobStoreName = [keyof BlobStoreRegistry] extends [never] ? "default" | (string & {}) : Extract<keyof BlobStoreRegistry, string>

interface BlobServeRouteOptions {
  headers?: Record<string, string>
  publicBaseUrl?: string
  route?: string
  store?: string
}

/** Serves every object of the store to anyone who has its URL, without sign-in. */
export interface BlobPublicServeOptions extends BlobServeRouteOptions {
  access: "public"
  anonymous?: never
  authorize?: never
}

/** Serves an object only when the request passes Auth, and the `authorize` export of `server/blob.ts` when it exists. */
export interface BlobAuthorizedServeOptions extends BlobServeRouteOptions {
  /** Requires a signed-in Auth session. Export `authorize` from `server/blob.ts` to also decide each request. */
  authorize: true
  /**
   * Also runs the `authorize` export for signed-out callers, with `session` and `user` set to `null`.
   * Requires an `authorize` export (type `BlobServeAnonymousAuthorize`).
   */
  anonymous?: boolean
  access?: never
}

/** The serve route. Choose `access: "public"` or `authorize: true`: ViteHub does not pick public access for you. */
export type BlobServeOptions = BlobPublicServeOptions | BlobAuthorizedServeOptions

/** Decides whether a signed-in user can read one object from the Blob serve route. */
export type BlobServeAuthorize = AccessAuthorize<H3Event>

/** Decides whether a signed-in or signed-out caller can read one object. Used with `blob.serve.anonymous: true`. */
export type BlobServeAnonymousAuthorize = AnonymousAccessAuthorize<H3Event>

export interface BlobServeConfig {
  access?: "public"
  anonymous?: true
  authorize?: true
  headers?: Record<string, string>
  publicBaseUrl?: string
  route: string
  store: string
}

interface BlobModuleBaseOptions {
  images?: false | BlobImagesOptions
  serve?: false | BlobServeOptions
}

export interface BlobStoresConfig extends BlobModuleBaseOptions {
  stores: Record<string, BlobStoreConfig>
}

export type BlobOptions =
  | false
  | BlobStoresConfig
  | (BlobModuleBaseOptions & HostedBlobStoreConfig & { driver?: undefined } & Partial<Pick<ResolvedCloudflareR2BlobStoreConfig, "binding" | "bucketName" | "jurisdiction">>)
  | (BlobModuleBaseOptions & HostedBlobStoreConfig & { driver?: undefined } & Partial<Pick<NetlifyBlobsStoreConfig, "name">>)
  | (BlobModuleBaseOptions & BlobStoreConfig)

export interface ResolvedBlobModuleOptions {
  /** Present when `blob.images` is set. Without it, variants use the `auto` transformer. */
  images?: false | BlobImagesOptions
  serve?: BlobServeConfig
  store: ResolvedBlobStoreConfig
  stores?: Record<string, ResolvedBlobStoreConfig>
}

export type {
  BlobReference,
  BlobReferenceHint,
  BlobReferenceInput,
  BlobReferenceIssue,
  BlobReferenceJsonSchemaOptions,
  BlobReferenceJsonSchemaTarget,
  BlobReferenceKind,
  BlobReferenceOptions,
  BlobReferenceResult,
  BlobReferenceSchema,
} from "./reference.ts"

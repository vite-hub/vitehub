import * as v from "valibot"

import { apiKeyOrigin } from "./api-key.ts"
import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"

import type { ConnectionApiCatalog, ConnectionBlueskyProvider, ConnectionDefinition, ConnectionRequestPolicy, ConnectionValue } from "./types.ts"

/** A reference to a blob that `atproto.repo.uploadBlob` returned. Put it in a record, for example an image embed. */
export interface BlueskyBlobRef {
  $type: "blob"
  ref: { $link: string }
  mimeType: string
  size: number
}

/** A strong reference to a record, for example the root and parent of a reply. */
export interface BlueskyStrongRef {
  uri: string
  cid: string
}

export interface BlueskyFacet {
  index: { byteStart: number, byteEnd: number }
  features: Array<
    | { $type: "app.bsky.richtext.facet#link", uri: string }
    | { $type: "app.bsky.richtext.facet#mention", did: string }
    | { $type: "app.bsky.richtext.facet#tag", tag: string }
  >
}

/** An `app.bsky.feed.post` record. */
export interface BlueskyPostRecord {
  $type: "app.bsky.feed.post"
  text: string
  createdAt: string
  facets?: BlueskyFacet[]
  langs?: string[]
  reply?: { root: BlueskyStrongRef, parent: BlueskyStrongRef }
  embed?:
    | { $type: "app.bsky.embed.external", external: { uri: string, title: string, description: string, thumb?: BlueskyBlobRef } }
    | { $type: "app.bsky.embed.images", images: Array<{ image: BlueskyBlobRef, alt: string, aspectRatio?: { width: number, height: number } }> }
    | { $type: "app.bsky.embed.record", record: BlueskyStrongRef }
  labels?: { $type: "com.atproto.label.defs#selfLabels", values: Array<{ val: string }> }
  [field: string]: unknown
}

export interface BlueskyProfileView {
  did: string
  handle: string
  displayName?: string
  avatar?: string
  [field: string]: unknown
}

export interface BlueskyNotification {
  uri: string
  cid: string
  author: BlueskyProfileView
  reason: "like" | "repost" | "follow" | "mention" | "reply" | "quote" | (string & {})
  reasonSubject?: string
  record: unknown
  isRead: boolean
  indexedAt: string
  [field: string]: unknown
}

export interface BlueskyPostView {
  uri: string
  cid: string
  author: BlueskyProfileView
  record: unknown
  indexedAt: string
  [field: string]: unknown
}

/** The `com.atproto.*` methods. Call them as `useConnection(name).atproto.repo.createRecord(...)`. */
export interface BlueskyAtprotoApi {
  "repo.createRecord": {
    method: "POST"
    body: { repo: string, collection: string, record: BlueskyPostRecord | Record<string, unknown>, rkey?: string, validate?: boolean, swapCommit?: string }
    params: object
    response: { uri: string, cid: string, validationStatus?: string }
  }
  "repo.deleteRecord": {
    method: "POST"
    body: { repo: string, collection: string, rkey: string, swapRecord?: string, swapCommit?: string }
    params: object
    response: object
  }
  /** Upload bytes, for example an image. A `Blob` sends its `type` as the content type. */
  "repo.uploadBlob": {
    method: "POST"
    body: Blob | ArrayBuffer | Uint8Array
    params: object
    response: { blob: BlueskyBlobRef }
  }
  "identity.resolveHandle": {
    method: "GET"
    body: never
    params: { handle: string }
    response: { did: string }
  }
}

/** The `app.bsky.*` methods. Call them as `useConnection(name).bsky.feed.getPosts(...)`. */
export interface BlueskyAppApi {
  "feed.getPosts": {
    method: "GET"
    body: never
    params: { uris: string[] }
    response: { posts: BlueskyPostView[] }
  }
  "notification.listNotifications": {
    method: "GET"
    body: never
    params: { limit?: number, cursor?: string, seenAt?: string, reasons?: string[], priority?: boolean }
    response: { notifications: BlueskyNotification[], cursor?: string, seenAt?: string, priority?: boolean }
  }
  "notification.updateSeen": {
    method: "POST"
    body: { seenAt: string }
    params: object
    response: object
  }
}

export interface BlueskyApis {
  atproto: BlueskyAtprotoApi
  bsky: BlueskyAppApi
}

export interface BlueskyProviderOptions {
  /**
   * The account handle, for example `alice.bsky.social`, or a function that reads it, such as from Server Env.
   * ViteHub signs in with it, and `set-key` accepts only an app password whose session has this handle.
   */
  handle: ConnectionValue
  /** The PDS or entryway origin that receives the app password and the session tokens. Default: `https://bsky.social`. */
  service?: string
  /** Pacing, retries, and a timeout for XRPC calls. */
  requests?: ConnectionRequestPolicy
}

function catalogs(service: string): { [TApi in keyof BlueskyApis]: ConnectionApiCatalog } {
  const rootUrl = `${service}/xrpc/`
  return {
    atproto: {
      rootUrl,
      methods: {
        "repo.createRecord": ["POST", "com.atproto.repo.createRecord", true],
        "repo.deleteRecord": ["POST", "com.atproto.repo.deleteRecord", true],
        "repo.uploadBlob": ["POST", "com.atproto.repo.uploadBlob", "binary"],
        "identity.resolveHandle": ["GET", "com.atproto.identity.resolveHandle", false],
      },
    },
    bsky: {
      rootUrl,
      methods: {
        "feed.getPosts": ["GET", "app.bsky.feed.getPosts", false],
        "notification.listNotifications": ["GET", "app.bsky.notification.listNotifications", false],
        "notification.updateSeen": ["POST", "app.bsky.notification.updateSeen", true],
      },
    },
  }
}

/**
 * A Bluesky account that signs in with an app password. Set the password with
 * `vitehub connections set-key <name>`. ViteHub creates a session, keeps the session tokens sealed,
 * and refreshes them under the Connection mutation lease. The password and tokens go only to `service`.
 */
export function bluesky(options: BlueskyProviderOptions): ConnectionBlueskyProvider<BlueskyApis> {
  const service = apiKeyOrigin(options.service ?? "https://bsky.social")
  if (!service || (typeof options.handle !== "string" && typeof options.handle !== "function") || options.handle === "") {
    throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_PROVIDER({ problem: "bluesky" })
  }
  return {
    kind: "bluesky",
    id: "bluesky",
    handle: options.handle,
    service,
    apis: catalogs(service),
    ...(options.requests ? { requests: options.requests } : {}),
  }
}

export function isBlueskyProvider(provider: ConnectionDefinition["provider"]): provider is ConnectionBlueskyProvider {
  return Object.hasOwn(provider, "kind") && "kind" in provider && provider.kind === "bluesky"
}

/** Lowercase, without a leading `@`. Handles compare without case. */
export function normalizeHandle(handle: string): string {
  return handle.trim().replace(/^@/, "").toLowerCase()
}

export interface BlueskySession {
  accessJwt: string
  refreshJwt: string
  did: string
  handle: string
}

export const blueskySessionSchema: v.GenericSchema<unknown, BlueskySession> = v.object({
  accessJwt: v.pipe(v.string(), v.minLength(1), v.maxLength(16_384)),
  refreshJwt: v.pipe(v.string(), v.minLength(1), v.maxLength(16_384)),
  did: v.pipe(v.string(), v.startsWith("did:"), v.maxLength(2048)),
  handle: v.pipe(v.string(), v.minLength(1), v.maxLength(253)),
})

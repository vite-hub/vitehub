import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { AnyExtension, JSONContent } from "@tiptap/core"
import type { AuthAuthorization } from "@vite-hub/auth"
import type { WorkspaceAuthor, WorkspaceDefinitionInput, WorkspaceSnapshot } from "@vite-hub/workspace"
import type { ResultError, ViteHubContext } from "@vite-hub/runtime"
import type { H3Event } from "h3"

import type { RealtimeRequestFailure } from "./error-diagnostics.ts"

/** JSON value stored in one field of a structured Realtime document. */
export type RealtimeFieldValue = null | boolean | number | string | RealtimeFieldValue[] | { [key: string]: RealtimeFieldValue }

/** Plain document state that crosses the document adapter boundary. */
export interface RealtimeDocumentSnapshot {
  /** Structured fields. Each key is one last-write-wins entry in the `fields` Y.Map. */
  fields?: Record<string, RealtimeFieldValue>
  /** Markdown body, encoded and decoded by the definition's editor codec. */
  body: string
}

export interface RealtimeLoadedDocument extends RealtimeDocumentSnapshot {
  /** Version of the stored document, or `null` when it does not exist yet. */
  digest: string | null
}

/** A validation problem reported by a document adapter. Saving still succeeded. */
export interface RealtimeIssue {
  field?: string
  message: string
  path?: Array<string | number>
}

/** Identity resolved on the server. Presence shows `name` and `image`; `id` keys awareness colours. */
export interface RealtimeUser {
  email?: string
  id: string
  image?: string
  name?: string
}

export interface RealtimeDocumentContext {
  /**
   * Room authority holding the live document: one process (`memory`), a Durable Object (`cloudflare`), or rooms that
   * several Node instances share through Postgres (`postgres`) or Redis (`redis`).
   */
  authority: "cloudflare" | "memory" | "postgres" | "redis"
  definition: string
  documentId: string
}

export interface RealtimeSaveOptions {
  /** Users who changed the room since the previous save, in order of their latest edit. */
  editors: RealtimeUser[]
  /** Compare-and-set guard: the digest the room was seeded from or last saved as. `null` means create. */
  ifDigest: string | null
  /** Why Realtime saves: debounced edits, the last client leaving, or an explicit client request. */
  reason: "idle" | "leave" | "request"
  /** The most recent editor, when identified. */
  user?: RealtimeUser
}

export interface RealtimeSaveResult {
  digest: string
  issues?: RealtimeIssue[]
  /**
   * The stored form when the adapter normalized what it received. Realtime merges the
   * difference into the live room without resetting clients.
   */
  stored?: RealtimeDocumentSnapshot
}

export interface RealtimeHistoryOptions {
  /** Digest of the save that the history entry must contain. */
  digest: string
  message?: string
  /** The checkpoint requester, when identified. */
  user?: RealtimeUser
}

/**
 * Loads and stores one kind of Realtime document. The live room keeps the Yjs state as
 * its source of truth; the adapter receives plain snapshots and owns the stored copy.
 */
export interface RealtimeDocumentAdapter {
  /** Short label shown by `vitehub inspect`, for example `workspace` or `content`. */
  kind?: string
  load(context: RealtimeDocumentContext): Promise<RealtimeLoadedDocument>
  /**
   * Store a snapshot only when the stored digest still equals `ifDigest`. Throw
   * `RealtimeDocumentConflict` when it does not; Realtime then reloads and re-seeds the room.
   */
  save(context: RealtimeDocumentContext, document: RealtimeDocumentSnapshot, options: RealtimeSaveOptions): Promise<RealtimeSaveResult>
  /** Optional durable history entry, used by `history.checkpoint()`. */
  checkpoint?(context: RealtimeDocumentContext, options: RealtimeHistoryOptions): Promise<WorkspaceSnapshot>
  /**
   * Optional. Called while a writable room has clients: when a client joins or leaves, and every 60 seconds. `users`
   * are the identified users connected now. Use it to keep a lease, such as the live edit lease of a Content document.
   * A thrown error shows in the room `status` until the next successful call.
   */
  hold?(context: RealtimeDocumentContext, options: RealtimeHoldOptions): Promise<void> | void
  /** Optional. Called once after the last client left a room that `hold()` kept, after the room saved its edits. */
  release?(context: RealtimeDocumentContext): Promise<void> | void
}

export interface RealtimeHoldOptions {
  /** Identified users connected to the room now, in the order they joined. */
  users: RealtimeUser[]
}

export interface RealtimeWorkspaceDocumentOptions {
  /**
   * Workspace whose working tree stores the Markdown file at the document path. A name uses the Workspace of
   * `server/workspaces/<name>`, which several Realtime Definitions can share. A Workspace Definition object, written
   * inline as an object literal, creates the Workspace with the name of this Realtime Definition.
   */
  workspace: string | WorkspaceDefinitionInput
  /** Resolve an author's name and email approved for Git history. Return undefined to keep the Store's author. */
  checkpointAuthor?: (user: RealtimeUser) => WorkspaceAuthor | undefined | Promise<WorkspaceAuthor | undefined>
}

/**
 * Editor schema and Markdown codec shared by the server and the browser. The server never
 * creates an editor view: it builds the schema from `extensions()` and calls the codec.
 */
export interface RealtimeEditor {
  extensions(): AnyExtension[]
  /**
   * Version of the schema and codec. Change it when a new `extensions()` or codec cannot read the Yjs state of the
   * previous one, such as a node type that was removed or renamed. A room persisted under another version opens fresh
   * from the stored Markdown, and a browser that connects with another version is read-only until it reloads.
   */
  version?: string
  fromMarkdown(markdown: string): Promise<JSONContent> | JSONContent
  /**
   * Writes the document. On a save, `previous` is the stored body: a codec can use it to write the blocks an edit
   * left alone as they were stored, so the save changes only the lines that were edited.
   */
  toMarkdown(document: JSONContent, previous?: string): Promise<string> | string
  /**
   * Checks a stored document when a room opens. Return `writable: false` when the codec
   * cannot edit it without loss: the room then opens read-only and never saves.
   */
  verify?(markdown: string, options: { fields?: Record<string, RealtimeFieldValue> }): Promise<RealtimeVerifyResult> | RealtimeVerifyResult
}

/** Result of `RealtimeEditor.verify()` for one stored document. */
export interface RealtimeVerifyResult {
  /**
   * The body this codec writes for the unchanged document, when it differs from the stored
   * body only in form. A save whose body equals it, with unchanged fields, writes nothing.
   */
  canonical?: string
  /** Problems shown in the room `status` until the first save. */
  issues?: RealtimeIssue[]
  /** `false` opens the room read-only: no saves, and clients cannot change the body or fields. */
  writable: boolean
}

/**
 * Why a connection is read-only: `access` (authorization denied write), `document` (the codec cannot edit it
 * losslessly), or `version` (the browser runs another editor version than the server, so it must reload to edit).
 */
export type RealtimeReadOnlyReason = "access" | "document" | "version"

/**
 * The H3 event of a WebSocket upgrade or HTTP request, so helpers that take an `H3Event` accept it. Read the request,
 * its cookies, and the platform bindings from `event["~standard"]`. `context` holds what a middleware set, such as the
 * session.
 */
export type RealtimeRequestEvent = H3Event & ViteHubContext

export interface RealtimeRequestContext {
  definition: string
  /** The request event of the WebSocket upgrade or HTTP request. */
  event: RealtimeRequestEvent
  request: Request
}

export interface RealtimeOriginContext extends RealtimeRequestContext {
  /** The `Origin` header of a request from another origin than the app's. */
  origin: string
}

/**
 * The Auth session user that `authorize()` checks when there is no `identify()`. It has the same fields as the
 * `user` of `requireAuth(event)`. Rooms, presence, and checkpoints get only the `RealtimeUser` fields.
 */
export type RealtimeAuthorizeUser = AuthAuthorization["user"]

export interface RealtimeAuthorizeContext<User = RealtimeAuthorizeUser | RealtimeUser> extends RealtimeRequestContext {
  /** Requested document, or `null` for the definition's Workspace event channel. */
  documentId: string | null
  mode: "read" | "write"
  user: User | null
}

export interface RealtimePersistenceOptions {
  /** Quiet period after the last edit before saving. Default 2000 ms. */
  debounce?: number
  /** Longest time edits wait while editing continues. Default 10000 ms. */
  maxWait?: number
}

type RealtimeIdentify = (context: RealtimeRequestContext) => RealtimeUser | null | undefined | Promise<RealtimeUser | null | undefined>

type RealtimeAuthorize<User> = (context: RealtimeAuthorizeContext<User>) => boolean | Promise<boolean>

/**
 * Who can use the rooms. Set one: `authorize: true` requires an identified user, `authorize()` decides each request,
 * and `access: "public"` lets anyone read and write.
 */
export type RealtimeDefinitionAccess = {
  origins?: (context: RealtimeOriginContext) => boolean | Promise<boolean>
} & (
  | { access?: never, identify?: undefined, authorize: true | RealtimeAuthorize<RealtimeAuthorizeUser> }
  | { access?: never, identify: RealtimeIdentify, authorize: true | RealtimeAuthorize<RealtimeUser> }
  | {
    /** Let anyone who can reach the app read and write every room of this definition. */
    access: "public"
    authorize?: never
    identify?: RealtimeIdentify
  }
)

/**
 * Standard Schemas, such as Zod or Valibot schemas, that type the bodies of a room. `notice` types `room.notify()` on
 * the server and `room.onNotice()` in the browser. `request` types `room.request()` and the body of
 * `room.onRequest()`. `answer` types what `room.onRequest()` returns and what `room.request()` resolves. They type the
 * bodies only: ViteHub does not run them.
 */
export interface RealtimeSchema {
  notice?: StandardSchemaV1
  request?: StandardSchemaV1
  answer?: StandardSchemaV1
}

interface RealtimeDocumentFields {
  document: RealtimeWorkspaceDocumentOptions | RealtimeDocumentAdapter
  editor?: RealtimeEditor | ((context: RealtimeDocumentContext) => RealtimeEditor | Promise<RealtimeEditor>)
  history?: {
    checkpoint: true | { message?: string }
  }
  persistence?: RealtimePersistenceOptions | false
  room?: (context: RealtimeRequestContext & { documentId: string }) => string | Promise<string>
  schema?: RealtimeSchema
}

/** A definition whose rooms edit one stored document each. */
export type RealtimeDocumentDefinition = RealtimeDocumentFields & RealtimeDefinitionAccess

interface RealtimePresenceFields {
  document: false
  awareness?: false
  editor?: never
  history?: never
  persistence?: never
  requests?: boolean
  schema?: RealtimeSchema
  scope?: "user"
}

/**
 * A definition whose rooms hold no document, only presence: who is in the room and the awareness fields each client
 * sets, such as a cursor. Nothing loads or saves, and `authorize()` is asked only for `read`. Join its rooms with
 * `connectRealtimeRoom()` from `@vite-hub/realtime/client`.
 */
export type RealtimePresenceDefinition = RealtimePresenceFields & RealtimeDefinitionAccess

export type RealtimeDefinition = RealtimeDocumentDefinition | RealtimePresenceDefinition

/** Server-written save state, mirrored in the read-only `status` Y.Map. */
export interface RealtimeDocumentStatus {
  digest: string | null
  /** Message of the latest failed save, cleared by the next successful save. */
  error: string | null
  issues: RealtimeIssue[]
  savedAt: Date | null
  savedBy: RealtimeUser | null
}

export interface RealtimeSaved extends RealtimeDocumentStatus {
  document: RealtimeDocumentSnapshot
}

export interface RealtimeCheckpoint extends RealtimeSaved {
  digest: string
  snapshot: WorkspaceSnapshot
}

export interface DiscoveredRealtimeDefinition {
  handler: string
  name: string
  /** `server-realtime` for a file in `server/realtime/`; `contributed` for one another package adds, such as Content. */
  source: "contributed" | "server-realtime"
}

export interface RealtimeOptions {
  /**
   * The driver that runs the rooms. `auto` (default) picks Durable Objects on Cloudflare and memory on the dev server. A
   * Node build picks when the server starts: Redis with `REDIS_URL`, else Postgres on the connection of the Default
   * Database when it is on Postgres (`REALTIME_POSTGRES_URL` overrides it), else memory. `postgres` and `redis` require
   * their connection. `memory` keeps rooms in one process.
   */
  driver?: "auto" | "cloudflare" | "memory" | "postgres" | "redis"
  /**
   * Keeps the rooms of this app apart from other apps on the same Redis or Postgres. Defaults to the `name` of
   * `vitehub()`, else the `name` in the root `package.json`, else the root folder name. `REALTIME_NAMESPACE` replaces
   * it when the server starts.
   */
  namespace?: string
  projectRoot?: string
}

export interface RealtimePerson {
  clientId: number
  color: string
  id: string
  image?: string
  name: string
}

export type RealtimeWorkspaceChange =
  | { operation: "create" | "delete" | "update", path: string }
  | { operation: "move", from: string, to: string }

export type RealtimeResetReason = "source-changed" | "stale"

/** Discovered Realtime Definitions by name. Generated declarations extend this interface. */
export interface RealtimeDefinitions {}

export type RealtimeName = Extract<keyof RealtimeDefinitions, string>

/** The `schema` of the Realtime Definition `TName`, or the untyped schema for a name the app does not declare. */
export type RealtimeSchemaOf<TName extends string> = TName extends RealtimeName
  ? RealtimeDefinitions[TName] extends { schema?: infer TSchema } ? NonNullable<TSchema> : RealtimeSchema
  : RealtimeSchema

/** The body type that the `key` schema of `TSchema` accepts, or `unknown` without one. */
export type RealtimeBody<TSchema, TKey extends keyof RealtimeSchema> = TSchema extends { [K in TKey]: StandardSchemaV1<infer TInput, unknown> } ? TInput : unknown

export type RealtimeRegistry = Record<string, () => Promise<{ default: RealtimeDefinition }>>

/** The codes that `room.notify()`, `room.refresh()`, and `room.people()` return in `[error, undefined]`. */
export type RealtimeRoomErrorCode = "REALTIME_ROOM_UNREACHABLE" | "REALTIME_UNAVAILABLE"

/** The codes that `room.request()` returns in `[error, undefined]`. */
export type RealtimeRoomRequestErrorCode =
  | "REALTIME_ROOM_ABORTED"
  | "REALTIME_ROOM_CROWDED"
  | "REALTIME_ROOM_ELSEWHERE"
  | "REALTIME_ROOM_EMPTY"
  | "REALTIME_ROOM_REFUSED"
  | "REALTIME_ROOM_REQUESTS_OFF"
  | "REALTIME_ROOM_TIMEOUT"
  | "RUNTIME_DURATION_INVALID"

/**
 * Codes that `save()`, `history.checkpoint()`, and `refresh()` of `useRealtimeTiptap()` return in the `[error, data]` tuple.
 * When the server names why it refused the request, the code is that name, such as `REALTIME_SOURCE_CHANGED`. Other
 * server and network errors are `REALTIME_REQUEST_FAILED`.
 */
export type RealtimeRequestErrorCode =
  | "REALTIME_DISABLED"
  | "REALTIME_DISCONNECTED"
  | "REALTIME_INVALID_DOCUMENT"
  | "REALTIME_INVALID_RESPONSE"
  | "REALTIME_MISSING_DOCUMENT"
  | "REALTIME_READ_ONLY"
  | "REALTIME_REQUEST_FAILED"
  | "REALTIME_SOURCE_CHANGED"
  | "REALTIME_SYNC_PENDING"

export type { RealtimeRequestFailure }

/** The error of `save()`, `history.checkpoint()`, and `refresh()`. Check `code` to read the typed `data`. */
export type RealtimeRequestError =
  | ResultError<Exclude<RealtimeRequestErrorCode, "REALTIME_REQUEST_FAILED">, undefined>
  | ResultError<"REALTIME_REQUEST_FAILED", RealtimeRequestFailure>

/** The `[error, data]` tuple of `save()`, `history.checkpoint()`, and `refresh()`. */
export type RealtimeRequestResult<TData> =
  | [error: RealtimeRequestError, data: undefined]
  | [error: undefined, data: TData]

/**
 * Whether this build has a Realtime room driver. ViteHub generates it for each build; an unavailable build says why
 * and how to enable Realtime.
 */
export type RealtimeAvailability =
  | { available: true, driver?: "cloudflare" | "memory" | "postgres" | "redis", durableObjects?: () => unknown }
  | { available: false, host?: string, reason: string, fix: string }

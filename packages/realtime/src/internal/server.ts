import { isObject, isRecord } from "@vite-hub/internal/object"
import { isWorkspaceConflict, normalizeSafeWorkspacePath } from "@vite-hub/workspace/internal/files"
import { HTTPError, defineEventHandler, defineWebSocketHandler } from "nitro/h3"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { equalityDeep } from "lib0/function"
import * as awarenessProtocol from "y-protocols/awareness"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"

import type { H3Event, WebSocketHooks, WebSocketMessage, WebSocketPeer } from "h3"
import type { RealtimeRequestFrame } from "../protocol.ts"
import type { RealtimeBus, RealtimeBusMessage, RealtimeBusMessageType, RealtimeRoomRecord } from "../bus-protocol.ts"
import type {} from "@vite-hub/runtime/internal/h3"
import type { RealtimeRoomSql } from "../cloudflare-sql.ts"
import type { RealtimeIdentity } from "../presence.ts"
import type {
  RealtimeAuthorizeContext,
  RealtimeCheckpoint,
  RealtimeDefinition,
  RealtimeDocumentAdapter,
  RealtimeDocumentContext,
  RealtimeDocumentDefinition,
  RealtimeEditor,
  RealtimeFieldValue,
  RealtimeIssue,
  RealtimeLoadedDocument,
  RealtimePerson,
  RealtimeReadOnlyReason,
  RealtimeRegistry,
  RealtimeResetReason,
  RealtimeSaveOptions,
  RealtimeSaved,
  RealtimeUser,
} from "../types.ts"
import { createRealtimeIdentity, getRealtimePeople } from "../presence.ts"
import { AwarenessOwnershipConflict, compactRealtimeAwareness, createRealtimeAwarenessOwners } from "../awareness.ts"
import { isRealtimeDocumentConflict } from "../conflict.ts"
import {
  containsRealtimeState,
  createRealtimeYDoc,
  diffRealtimeYDoc,
  keepRealtimeFinalNewline,
  parseCheckedRealtimeYDoc,
  readRealtimeStatus,
  readRealtimeYDoc,
  realtimeDocumentLayout,
  realtimeJsonEqual,
  realtimeStatusFingerprint,
  writeRealtimeFields,
  writeRealtimeStatus,
} from "../document.ts"
import { assertRealtimeAccess, assertRealtimeCheckpoint } from "../definition.ts"
import {
  decodeRealtimeRequestFramePayload,
  decodeWorkspaceChangePayload,
  encodeRealtimeControl,
  encodeRealtimeRequestFrame,
  encodeWorkspaceChange,
  messageAwareness,
  messageQueryAwareness,
  messageRealtimeRequest,
  messageWorkspaceChange,
  realtimeForbiddenWriteCloseCode,
  realtimeInvalidDocumentCode,
  realtimeKeepalivePing,
  realtimeKeepalivePong,
  realtimeReadOnlyCode,
  realtimeResetCloseCode,
  realtimeRoomClosedCode,
  realtimeSourceChangedCode,
  realtimeSyncPendingCode,
  workspaceChangeLimit,
  workspaceChangeWindowMs,
} from "../protocol.ts"
import { readRealtimeRequestState } from "../transport.ts"
import { workspaceDocument } from "../workspace-document.ts"
import { realtimeErrorDiagnostics } from "../error-diagnostics.ts"
import { planRealtimeSyncUpdate, realtimeStateBytes } from "../sync-update.ts"
import {
  defaultRequestTimeout,
  defaultRequestWait,
  durableRoomsInstance,
  internalRequestHeader,
  isInternalRoomCall,
  isDurableSockets,
  isRealtimeDurableObjectNamespace,
  localNotifiers,
  localRequesters,
  roomRequestError,
  routePrefix,
  toDurableRequestReply,
} from "../request.ts"
import { createRoomTargets, durableDocumentTag, durableTagsForRoom, liveSocketMs, pendingDurableSocketTags } from "./room-targets.ts"
import type { DurableSockets, LocalNotify, LocalRequestOptions, RealtimeRoomRequestResult } from "../request.ts"
import { hasNativeCloudflareSql } from "../cloudflare-sql.ts"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { applicationRequestOrigin } from "@vite-hub/internal/runtime/request-origin"
import { requestLog } from "@vite-hub/internal/runtime/request-log"
import { logRealtime, realtimeRoomFields, realtimeRoomLabel } from "../log.ts"
import type { RealtimeLogFields } from "../log.ts"
import { internalRefreshHeader, localClosers, localConnectionCounters, localPeopleReaders, localRefreshers, refreshLogFields } from "../room-calls.ts"

export { isRealtimeAvailable } from "../availability.ts"
export { blobDocument } from "../blob-document.ts"
export type { RealtimeBlobDocumentOptions, RealtimeBlobStore } from "../blob-document.ts"
export { applyRealtimeAwarenessUpdate, bindAwarenessIdentity, claimAwarenessClientIds, compactRealtimeAwareness } from "../awareness.ts"
export { RealtimeDocumentConflict, isRealtimeDocumentConflict } from "../conflict.ts"
export { containsRealtimeState, createRealtimeYDoc, diffRealtimeYDoc, readRealtimeStatus, readRealtimeYDoc, realtimeDocumentLayout } from "../document.ts"
export { readRealtimeRequestState } from "../transport.ts"
export { isRealtimeWorkspaceDocument, readRealtimeWorkspaceDocument, workspaceDocument } from "../workspace-document.ts"
export type { RealtimeWorkspaceDocumentAdapter } from "../workspace-document.ts"

export type { RealtimeBus, RealtimeBusMessage, RealtimeRoomRecord } from "../bus-protocol.ts"
export type { RealtimeDurableObjectNamespace, RealtimeRoomRequestResult } from "../request.ts"

export interface RealtimeHandler {
  (event: unknown): Promise<unknown>
  fetch(input: Request | URL | string): Promise<Response>
}

export interface RealtimeHandlerOptions {
  /**
   * Shares the rooms of this server with other instances. ViteHub passes `useRealtimeBus()` from
   * `@vite-hub/realtime/bus` in Node builds. It runs once, when the first room opens. `undefined` keeps the rooms in
   * this process.
   */
  bus?: () => Promise<RealtimeBus | undefined> | RealtimeBus | undefined
}

const maxMessageBytes = 1024 * 1024
const maxRoomStateBytes = 8 * 1024 * 1024
const maxMemoryRooms = 128
const awarenessQueryIntervalMs = 10_000
const awarenessUpdateIntervalMs = 50
const syncUpdateBurst = 40
const syncUpdatesPerSecond = 20
const durableUpdateCompactionInterval = 128
const maxSaveRetryMs = 60_000
const holdIntervalMs = 60_000
const messageSync = 0
const keepalivePing = new TextEncoder().encode(realtimeKeepalivePing)

export const realtimePersistenceDefaults = Object.freeze({ debounce: 2_000, maxWait: 10_000 })

const serverOrigin = Symbol("vitehub.realtime.server")
const busOrigin = Symbol("vitehub.realtime.bus")
const emptyUpdateBytes = 2
const eventsEpoch = "events"

function loadedFields(loaded: RealtimeLoadedDocument): Record<string, RealtimeFieldValue> {
  return Object.fromEntries(Object.entries(loaded.fields ?? {}).filter(([, value]) => value !== undefined))
}

function holdsFields(map: Y.Map<unknown>, fields: Record<string, RealtimeFieldValue>): boolean {
  const keys = Object.keys(fields)
  return map.size === keys.length && keys.every(key => map.has(key) && realtimeJsonEqual(map.get(key), fields[key]))
}

const readOnlyDocumentMessage = "The editor cannot save this document without loss. The room is read-only."
const readOnlyDocumentRejection = "This realtime document is read-only: the editor cannot save it without loss."
const invalidDocumentMessage = "The room document does not fit the editor schema, so Realtime did not save it. Undo the last change or reload."
const codecReadBackIssue: RealtimeIssue = {
  message: "The editor cannot read back the Markdown that it saved. Some content can change when the document opens again.",
}

function encodeSync(write: (encoder: encoding.Encoder) => void): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageSync)
  write(encoder)
  return encoding.toUint8Array(encoder)
}

export function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  return encodeSync(encoder => syncProtocol.writeUpdate(encoder, update))
}

export function encodeSyncStep1(document: Y.Doc): Uint8Array {
  return encodeSync(encoder => syncProtocol.writeSyncStep1(encoder, document))
}

export function encodeAwarenessState(awareness: awarenessProtocol.Awareness, clients: number[]): Uint8Array {
  return encodeAwareness(awarenessProtocol.encodeAwarenessUpdate(awareness, clients))
}

function encodeAwareness(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageAwareness)
  encoding.writeVarUint8Array(encoder, update)
  return encoding.toUint8Array(encoder)
}

function knownAwarenessClients(awareness: awarenessProtocol.Awareness, clients: readonly number[]): number[] {
  return clients.filter(client => awareness.meta.has(client))
}

function changesOnlyStatus(document: Y.Doc, transaction: Y.Transaction): boolean {
  const status: object = document.getMap(realtimeDocumentLayout.status)
  for (const type of transaction.changed.keys()) {
    if (type !== status) return false
  }
  return true
}

function isWriteRejected(error: unknown): error is Error {
  return error instanceof Error && Reflect.get(error, "code") === "REALTIME_WRITE_REJECTED"
}

export interface RealtimeSyncOptions {
  maxStateBytes?: number
  /** Reject any update that changes the document. A string replaces the rejection message. */
  readOnly?: boolean | string
  /** Reject updates that change the server-written `status` map. Default `true`. */
  protectStatus?: boolean
}

function pendingStructRanges(update: Uint8Array) {
  const ranges = Y.createDeleteSet()
  for (const struct of Y.decodeUpdateV2(update).structs) {
    if (struct instanceof Y.Skip) continue
    const { client, clock } = struct.id
    const range = { clock, len: struct.length }
    const clientRanges = ranges.clients.get(client)
    if (clientRanges) clientRanges.push(range)
    else ranges.clients.set(client, [range])
  }
  return Y.mergeDeleteSets([ranges]).clients
}

function hasNewPendingRanges(
  before: Uint8Array | undefined | null,
  after: Uint8Array | undefined | null,
  rangesOf: typeof pendingStructRanges,
): boolean {
  if (!after || equalityDeep(before, after)) return false
  if (!before) return true
  const existing = rangesOf(before)
  for (const [client, ranges] of rangesOf(after)) {
    const known = existing.get(client) ?? []
    let index = 0
    for (const { clock, len } of ranges) {
      let range = known[index]
      while (range && range.clock + range.len <= clock) range = known[++index]
      if (!range || range.clock > clock || range.clock + range.len < clock + len) return true
    }
  }
  return false
}

function readOnlyRejection(readOnly: true | string) {
  return realtimeErrorDiagnostics.REALTIME_WRITE_REJECTED({ problem: "read-only", ...(typeof readOnly === "string" ? { readOnly } : {}) })
}

export function applyRealtimeSyncMessage(data: Uint8Array, document: Y.Doc, origin: unknown, options: RealtimeSyncOptions = {}): Uint8Array | undefined {
  const messageDecoder = decoding.createDecoder(data)
  decoding.readVarUint(messageDecoder)
  const syncType = decoding.readVarUint(messageDecoder)
  if (syncType === syncProtocol.messageYjsSyncStep1) return applySyncMessage(data, document, origin)
  if (syncType !== syncProtocol.messageYjsSyncStep2 && syncType !== syncProtocol.messageYjsUpdate) return applySyncMessageToCopy(data, document, origin, options)
  const plan = planRealtimeSyncUpdate(decoding.readVarUint8Array(messageDecoder), document, options.protectStatus === false ? undefined : realtimeDocumentLayout.status)
  if (!plan) return applySyncMessageToCopy(data, document, origin, options)
  if (options.readOnly && plan.changes) throw readOnlyRejection(options.readOnly)
  const ledger = realtimeStateBytes(document)
  if (ledger.bytes + plan.bound <= (options.maxStateBytes ?? maxRoomStateBytes)) return applySyncMessage(data, document, origin)
  try {
    return applySyncMessageToCopy(data, document, origin, options)
  }
  finally {
    ledger.bytes = Y.encodeStateAsUpdate(document).byteLength
  }
}

function applySyncMessage(data: Uint8Array, target: Y.Doc, origin: unknown): Uint8Array | undefined {
  const decoder = decoding.createDecoder(data)
  decoding.readVarUint(decoder)
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageSync)
  syncProtocol.readSyncMessage(decoder, encoder, target, origin)
  return encoding.length(encoder) > 1 ? encoding.toUint8Array(encoder) : undefined
}

function withTempDoc<T>(state: Uint8Array, run: (doc: Y.Doc) => T): T {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, state)
    return run(doc)
  }
  finally {
    doc.destroy()
  }
}

async function withTempDocAsync<T>(state: Uint8Array, run: (doc: Y.Doc) => Promise<T>): Promise<T> {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, state)
    return await run(doc)
  }
  finally {
    doc.destroy()
  }
}

function applySyncMessageToCopy(data: Uint8Array, document: Y.Doc, origin: unknown, options: RealtimeSyncOptions): Uint8Array | undefined {
  const apply = (target: Y.Doc) => applySyncMessage(data, target, origin)
  const applied = withTempDoc(Y.encodeStateAsUpdate(document), (candidate) => {
    const before = Y.snapshot(candidate)
    const pendingDeletes = candidate.store.pendingDs
    const pendingStructs = candidate.store.pendingStructs?.update
    const integratedUpdates: Uint8Array[] = []
    if (pendingStructs || pendingDeletes) {
      candidate.on("update", (update: Uint8Array) => integratedUpdates.push(update))
    }
    apply(candidate)
    if (
      hasNewPendingRanges(pendingStructs, candidate.store.pendingStructs?.update, pendingStructRanges)
      || hasNewPendingRanges(pendingDeletes, candidate.store.pendingDs, update => Y.decodeUpdateV2(update).ds.clients)
    ) {
      throw realtimeErrorDiagnostics.REALTIME_WRITE_REJECTED({ problem: "missing-state" })
    }
    if (options.readOnly && !Y.equalSnapshots(before, Y.snapshot(candidate))) {
      throw readOnlyRejection(options.readOnly)
    }
    if (options.protectStatus !== false && realtimeStatusFingerprint(candidate) !== realtimeStatusFingerprint(document)) {
      throw realtimeErrorDiagnostics.REALTIME_WRITE_REJECTED({ problem: "status" })
    }
    if (Y.encodeStateAsUpdate(candidate).byteLength > (options.maxStateBytes ?? maxRoomStateBytes)) {
      throw realtimeErrorDiagnostics.REALTIME_DOCUMENT_TOO_LARGE()
    }
    if (pendingStructs || pendingDeletes) {
      if (integratedUpdates.length) Y.applyUpdate(document, Y.mergeUpdates(integratedUpdates), origin)
      return true
    }
    return false
  })
  return applied ? undefined : apply(document)
}

export function assertRealtimeRoomStateQuota(document: Y.Doc, maxStateBytes = maxRoomStateBytes): void {
  if (Y.encodeStateAsUpdate(document).byteLength > maxStateBytes) {
    throw new HTTPError({ status: 413, message: "Realtime document exceeds its 8 MiB room quota." })
  }
}

export function realtimeRoomKey(definitionName: string, documentId: string, scope?: string): string {
  return JSON.stringify(scope === undefined ? [definitionName, documentId] : [definitionName, documentId, scope])
}

function roomScope(definition: RealtimeDefinition, user: string | null): string | undefined {
  if (definition.document !== false || definition.scope !== "user") return undefined
  return user === null ? "anonymous" : `user:${user}`
}

async function loadRealtimeMarkdownEditor(): Promise<RealtimeEditor> {
  return (await import("../editor.ts")).realtimeMarkdownEditor
}

export async function restoreRealtimeDocument(
  markdown: string,
  baselineDigest: string | undefined,
  stored: Record<string, unknown> | undefined,
): Promise<Y.Doc> {
  const update = storedUpdate(stored?.update_blob)
  const storedDigest = typeof stored?.baseline_digest === "string" ? stored.baseline_digest : undefined
  if (!update || storedDigest !== baselineDigest) {
    return await createRealtimeYDoc(await loadRealtimeMarkdownEditor(), { body: markdown })
  }
  const document = new Y.Doc()
  try {
    Y.applyUpdate(document, update)
    return document
  }
  catch (error) {
    document.destroy()
    throw error
  }
}

function storedUpdate(value: unknown): Uint8Array | undefined {
  if (ArrayBuffer.isView(value)) {
    try {
      const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype)
      const typedBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")?.get
      const typedOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")?.get
      const typedLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")?.get
      let buffer: ArrayBuffer
      let byteOffset: number
      let byteLength: number
      try {
        buffer = typedBuffer!.call(value)
        byteOffset = typedOffset!.call(value)
        byteLength = typedLength!.call(value)
      }
      catch {
        const dataViewPrototype = DataView.prototype
        buffer = Object.getOwnPropertyDescriptor(dataViewPrototype, "buffer")!.get!.call(value)
        byteOffset = Object.getOwnPropertyDescriptor(dataViewPrototype, "byteOffset")!.get!.call(value)
        byteLength = Object.getOwnPropertyDescriptor(dataViewPrototype, "byteLength")!.get!.call(value)
      }
      if (!buffer || byteOffset === undefined || byteLength === undefined) return undefined
      return new Uint8Array(buffer, byteOffset, byteLength)
    }
    catch {
      return undefined
    }
  }
  try {
    const byteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get
    if (byteLength?.call(value) !== undefined) {
      return new Uint8Array(value as ArrayBuffer)
    }
  }
  catch {
    return undefined
  }
}

interface ResolvedRealtimeDefinition {
  adapter: RealtimeDocumentAdapter
  definition: RealtimeDocumentDefinition
  editor: (context: RealtimeDocumentContext) => RealtimeEditor | Promise<RealtimeEditor>
  persistence: { debounce: number, maxWait: number } | false
}

const resolvedDefinitions = new WeakMap<RealtimeDocumentDefinition, ResolvedRealtimeDefinition>()

function isDocumentAdapter(document: RealtimeDocumentDefinition["document"]): document is RealtimeDocumentAdapter {
  return "load" in document && "save" in document
}

function duration(value: unknown, fallback: number, name: "debounce" | "maxWait"): number {
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw realtimeErrorDiagnostics.REALTIME_INVALID_PERSISTENCE({ name, reason: "not-milliseconds" })
  }
  return value
}

/**
 * Resolves the document adapter, editor codec, and persistence timing of a definition. `name` is the name of the
 * definition, which is also the name of the Workspace that it declares inline.
 */
export function resolveRealtimeDefinition(definition: RealtimeDocumentDefinition, name: string): ResolvedRealtimeDefinition {
  const cached = resolvedDefinitions.get(definition)
  if (cached) return cached
  assertRealtimeCheckpoint(definition)
  const document = definition.document
  const adapter = isDocumentAdapter(document) ? document : workspaceDocument(typeof document.workspace === "string" ? document.workspace : name, document.checkpointAuthor)
  const persistence = definition.persistence === false
    ? false as const
    : {
        debounce: duration(definition.persistence?.debounce, realtimePersistenceDefaults.debounce, "debounce"),
        maxWait: duration(definition.persistence?.maxWait, realtimePersistenceDefaults.maxWait, "maxWait"),
      }
  if (persistence && persistence.maxWait < persistence.debounce) {
    throw realtimeErrorDiagnostics.REALTIME_INVALID_PERSISTENCE({ name: "maxWait", reason: "below-debounce" })
  }
  const configured = definition.editor
  const editor = configured === undefined
    ? loadRealtimeMarkdownEditor
    : configured instanceof Function ? configured : () => configured
  const resolved = { adapter, definition, editor, persistence }
  resolvedDefinitions.set(definition, resolved)
  return resolved
}

interface RoomBase {
  awareness: awarenessProtocol.Awareness
  awarenessOwners: ReturnType<typeof createRealtimeAwarenessOwners>
  bus?: RealtimeBus
  channel: string
  document: Y.Doc
  key: string
  peers: Set<WebSocketPeer>
}

interface EventsRoom extends RoomBase {
  kind: "events"
  workspace: boolean
}

interface DocumentRoom extends RoomBase {
  context: RealtimeDocumentContext
  destroyed: boolean
  digest: string | null
  dirty: boolean
  editor: RealtimeEditor
  editors: Map<string, RealtimeUser>
  held: boolean
  holdError?: string
  holdTimer?: ReturnType<typeof setInterval>
  writers: Set<WebSocketPeer>
  locked?: boolean
  epoch: string
  firstDirtyAt?: number
  guard: DocumentGuard
  idleTimer?: ReturnType<typeof setTimeout>
  kind: "document"
  operations: number
  peerUsers: WeakMap<WebSocketPeer, RealtimeUser>
  persistedUpdates: number
  pendingRecovery?: { digest: string | null, since: number }
  queue: Promise<void>
  resolved: ResolvedRealtimeDefinition
  retryDelay: number
  revision: number
  unwrittenRecord?: RealtimeRoomRecord
  sql?: RealtimeRoomSql
}

type Room = DocumentRoom | EventsRoom

interface DocumentGuard {
  clean: { body: string, fields: Record<string, RealtimeFieldValue> }
  finalNewline: boolean
  issues: RealtimeIssue[]
  readOnly: boolean
  stored: string
}

async function verifyDocument(editor: RealtimeEditor, loaded: RealtimeLoadedDocument): Promise<DocumentGuard> {
  const result = await editor.verify?.(loaded.body, { fields: loaded.fields })
  const finalNewline = loaded.body.endsWith("\n")
  return {
    clean: { body: keepRealtimeFinalNewline(result?.canonical ?? loaded.body, finalNewline), fields: loadedFields(loaded) },
    finalNewline,
    issues: result?.issues ?? [],
    readOnly: result?.writable === false,
    stored: loaded.body,
  }
}

function guardStatus(guard: DocumentGuard): { error: string | null, issues: RealtimeIssue[] } {
  return { error: guard.readOnly ? readOnlyDocumentMessage : null, issues: guard.issues }
}

function documentTables(sql: RealtimeRoomSql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS vitehub_realtime_documents (room_key TEXT PRIMARY KEY, epoch TEXT NOT NULL, digest TEXT, dirty INTEGER NOT NULL, update_blob BLOB NOT NULL, editor_version TEXT)")
  sql.exec("CREATE TABLE IF NOT EXISTS vitehub_realtime_document_updates (sequence INTEGER PRIMARY KEY, room_key TEXT NOT NULL, update_blob BLOB NOT NULL, client_update INTEGER NOT NULL DEFAULT 1)")
  sql.exec("CREATE INDEX IF NOT EXISTS vitehub_realtime_document_updates_room_seq ON vitehub_realtime_document_updates (room_key, sequence)")
}

function parseRoomPath(url: string): { definitionName: string, documentId: string, searchParams: URLSearchParams, workspaceEvents: boolean } {
  const parsed = new URL(url)
  const path = parsed.pathname
  const at = path.indexOf(routePrefix)
  if (at === -1) throw new HTTPError({ status: 404 })
  let parts: string[]
  try {
    parts = path.slice(at + routePrefix.length).split("/").map(decodeURIComponent)
  }
  catch {
    throw new HTTPError({ status: 400, message: "Realtime route components must be valid URL encoding." })
  }
  const [definitionName, ...documentParts] = parts
  if (!definitionName || documentParts.length === 0 || documentParts.some(part => !part)) {
    throw new HTTPError({ status: 400, message: "Realtime definition and document path are required." })
  }
  const documentId = documentParts.join("/")
  let safePath: string | undefined
  try {
    safePath = normalizeSafeWorkspacePath(documentId)
  }
  catch {
    // Unsafe paths leave safePath undefined so the validation below throws 400.
  }
  if (safePath !== documentId) {
    throw new HTTPError({ status: 400, message: "Realtime document paths must be safe Workspace paths." })
  }
  return {
    definitionName,
    documentId,
    searchParams: parsed.searchParams,
    workspaceEvents: parsed.searchParams.get("workspace") === "events",
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

function toRealtimeUser(value: unknown): RealtimeUser | null {
  if (!isObject(value) || !("id" in value)) return null
  const id = text(value.id)
  if (!id) return null
  const name = "name" in value ? text(value.name) : undefined
  const email = "email" in value ? text(value.email) : undefined
  const image = "image" in value ? text(value.image) : undefined
  return { id, ...(name ? { name } : {}), ...(email ? { email } : {}), ...(image ? { image } : {}) }
}

function requestIdentity<User extends { id: string }>(
  definition: { access?: "public", authorize?: true | ((context: RealtimeAuthorizeContext<User>) => boolean | Promise<boolean>) },
  identity: User | null | undefined,
) {
  const user = toRealtimeUser(identity)
  if (!user && definition.authorize === true) throw refusal("session", new HTTPError({ status: 401 }))
  const authorize = definition.authorize
  return {
    user,
    async allows(context: Omit<RealtimeAuthorizeContext, "user">) {
      if (authorize === true) return true
      if (authorize) return (await refusing("authorize", () => authorize.call(definition, { ...context, user: user ? identity ?? null : null }))) === true
      return definition.access === "public"
    },
  }
}

type RealtimeRefusal = "path" | "definition" | "origin" | "session" | "identify" | "authorize" | "room"

const refusals = new WeakMap<object, { reason: RealtimeRefusal, cause?: unknown }>()

function refusal<T>(reason: RealtimeRefusal, error: T, cause?: unknown): T {
  if (typeof error === "object" && error !== null && !refusals.has(error)) refusals.set(error, cause === undefined ? { reason } : { reason, cause })
  return error
}

async function refusing<T>(reason: RealtimeRefusal, step: () => Promise<T> | T): Promise<T> {
  try {
    return await step()
  }
  catch (error) {
    throw refusal(reason, error)
  }
}

function errorCode(error: unknown): string | undefined {
  const code: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined
  return typeof code === "string" && /^[\w.-]{1,100}$/.test(code) ? code : undefined
}

function redactRealtimePath(event: H3Event): void {
  requestLog(event)?.set({ path: `${routePrefix}:definition/:room` })
}

async function readAuthUser(request: Request, event: H3Event, allowMissingAuth: boolean) {
  let auth
  try {
    auth = await (await import("@vite-hub/auth/internal/server")).assertAuthOrigin(request, event)
  }
  catch (error) {
    if (allowMissingAuth && errorCode(error) === "AUTH_R0005") return null
    throw refusal("origin", new HTTPError({ status: 403 }), error)
  }
  const session = await refusing("session", () => auth.api.getSession({ headers: request.headers }))
  return session?.user
}

async function identify(request: Request, event: H3Event, definitionName: string, definition: RealtimeDefinition) {
  if (definition.authorize === true && !definition.identify) {
    return requestIdentity(definition, await readAuthUser(request, event, false))
  }
  const origin = request.headers.get("origin")
  const foreign = !!origin && origin !== applicationRequestOrigin(request)
  const readsCallbackSession = typeof definition.authorize === "function" && !definition.identify && !!origin && (!foreign || !definition.origins)
  if (foreign && !readsCallbackSession && !(await refusing("origin", () => definition.origins?.({ definition: definitionName, event, origin, request })))) {
    throw refusal("origin", new HTTPError({ status: 403, message: "Realtime requests must come from the application origin." }))
  }
  if (definition.identify) {
    const identifyUser = definition.identify
    const user = await refusing("identify", () => identifyUser.call(definition, { definition: definitionName, event, request }))
    return requestIdentity(definition, user)
  }
  const readsSession = typeof definition.authorize === "function"
    ? readsCallbackSession
    : definition.document === false && definition.scope === "user"
  if (!readsSession) return requestIdentity(definition, null)
  return requestIdentity(definition, await readAuthUser(request, event, !foreign))
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return "The realtime document could not be saved."
}

function refuseUpgrade(request: Request, status: number): Response {
  const hooks: Partial<WebSocketHooks> = { upgrade: () => new Response(null, { status }) }
  const target = request as Request & { context?: Record<symbol, unknown>, [webSocketHooksKey]?: Partial<WebSocketHooks> }
  target[webSocketHooksKey] = hooks
  if (target.context) target.context[webSocketHooksKey] = hooks
  return Object.assign(new Response(null, { status }), { crossws: hooks })
}

const webSocketHooksKey = Symbol.for("crossws.hooks")

function isBareRequest(request: Request): boolean {
  return request.headers.keys().next().done === true
}

export function createRealtimeHandler(registry: RealtimeRegistry, options: RealtimeHandlerOptions = {}): RealtimeHandler {
  const inactiveMemoryRoomKeys = new Set<string>()
  const memoryRoomKeys = new Set<string>()
  const rooms = new Map<string, Promise<Room>>()
  const peerAwarenessQueryAt = new WeakMap<WebSocketPeer, number>()
  const peerAwarenessUpdateAt = new WeakMap<WebSocketPeer, number>()
  const peerPendingAwareness = new WeakMap<WebSocketPeer, { timer: ReturnType<typeof setTimeout>, update: Uint8Array }>()
  const peerWorkspaceChanges = new WeakMap<WebSocketPeer, { count: number, startedAt: number }>()
  const peerInitialSyncStep2 = new WeakSet<WebSocketPeer>()
  const peerSyncUpdates = new WeakMap<WebSocketPeer, { at: number, tokens: number }>()
  const peerHeldUpdates = new WeakMap<WebSocketPeer, { bytes: number, timer: ReturnType<typeof setTimeout>, updates: Uint8Array[] }>()
  const terminalPeers = new WeakSet<WebSocketPeer>()
  const closingPeers = new WeakSet<WebSocketPeer>()
  function clearHeldUpdates(peer: WebSocketPeer): void {
    const held = peerHeldUpdates.get(peer)
    if (!held) return
    peerHeldUpdates.delete(peer)
    clearTimeout(held.timer)
  }

  let pendingBus: Promise<RealtimeBus | undefined> | undefined
  const openRooms = new Map<string, Room>()
  const initializedSql = new WeakSet<RealtimeRoomSql>()
  const remoteOwners = new Map<string, object>()
  const repairRequestedAt = new WeakMap<Room, number>()
  const syncing = new WeakSet<Room>()

  function sharedBus(): Promise<RealtimeBus | undefined> {
    if (!options.bus) return Promise.resolve(undefined)
    if (pendingBus) return pendingBus
    const connect = options.bus
    const pending = (async () => {
      const bus = await connect()
      if (!bus) return undefined
      await bus.subscribe(receive, () => {
        for (const room of rooms.values()) room.then(requestSync, () => {})
      })
      bus.onClose(announceDeparture)
      const syncTimer = setInterval(() => {
        for (const room of openRooms.values()) {
          if (room.kind === "document" && (room.peers.size || room.dirty)) requestSync(room, false)
        }
      }, 10_000)
      syncTimer.unref?.()
      bus.onClose(async () => { clearInterval(syncTimer) })
      return bus
    })()
    pendingBus = pending
    pending.catch(() => {
      if (pendingBus === pending) pendingBus = undefined
    })
    return pending
  }

  function roomEpoch(room: Room): string {
    return room.kind === "document" ? room.epoch : eventsEpoch
  }

  function roomFields(room: Room): RealtimeLogFields {
    return realtimeRoomFields(room.key, room.kind === "events" && !room.workspace)
  }

  function saveInBackground(room: DocumentRoom, reason: "idle" | "leave"): void {
    enqueue(room, async () => {
      try {
        await saveRoom(room, reason, false)
      }
      catch (error) {
        if (error instanceof HTTPError && error.status === 409) return
        logRealtime("warn", "Realtime could not save a room.", { ...roomFields(room), failed: "save" }, error)
      }
    }).catch(() => {})
  }

  function publish(room: Room, type: RealtimeBusMessageType, data: Uint8Array): void {
    room.bus?.publish({ type, room: room.key, epoch: roomEpoch(room), data }).catch((error: unknown) => {
      logRealtime("error", "Realtime could not send a room message to the other instances.", { ...roomFields(room), failed: "bus-publish" }, error, { privateRoom: room.kind === "events" && !room.workspace })
    })
  }

  function requestSync(room: Room, includeAwareness = true): void {
    if (!room.bus) return
    if (room.kind !== "document") {
      if (includeAwareness) publish(room, "sync", new Uint8Array())
      return
    }
    if (room.destroyed || syncing.has(room)) return
    const type: RealtimeBusMessageType = includeAwareness ? "sync" : "sync-doc"
    if (!room.peers.size && !room.dirty) {
      publish(room, type, Y.encodeStateVector(room.document))
      return
    }
    syncing.add(room)
    enqueue(room, async () => {
      const epoch = room.bus?.readRoomEpoch
        ? await room.bus.readRoomEpoch(room.key)
        : (await room.bus?.readRoom(room.key))?.epoch
      if (room.destroyed) return
      if (epoch !== undefined && epoch !== room.epoch) await reseedRoom(room, "source-changed", undefined, false, true)
      if (!room.destroyed) publish(room, type, Y.encodeStateVector(room.document))
    }).catch((error: unknown) => {
      logRealtime("error", "Realtime could not repair a shared room.", { ...roomFields(room), failed: "bus-repair" }, error)
    }).finally(() => syncing.delete(room))
  }

  function localAwarenessClients(room: RoomBase): number[] {
    return knownAwarenessClients(room.awareness, [...room.awareness.getStates().keys()].filter(client => room.awarenessOwners.ownsLocally(client)))
  }

  async function announceDeparture(): Promise<void> {
    const sent: Array<Promise<void>> = []
    for (const pending of rooms.values()) {
      const room = await pending.catch(() => undefined)
      if (!room?.bus) continue
      const clients = localAwarenessClients(room)
      if (!clients.length) continue
      const update = awarenessProtocol.encodeAwarenessUpdate(room.awareness, clients, new Map())
      sent.push(room.bus.publish({ type: "awareness", room: room.key, epoch: roomEpoch(room), data: update }))
    }
    await Promise.allSettled(sent)
  }

  function remoteOwner(instance: string): object {
    let owner = remoteOwners.get(instance)
    if (!owner) remoteOwners.set(instance, owner = { instance })
    return owner
  }

  function receive(message: RealtimeBusMessage): void {
    if (message.type === "refresh") {
      const key: unknown = JSON.parse(message.room)
      const [definitionName, documentId]: unknown[] = Array.isArray(key) ? key : []
      if (typeof definitionName === "string" && typeof documentId === "string") {
        refreshOpenRoom(definitionName, documentId, false).catch((error: unknown) => {
          logRealtime("warn", "Realtime could not refresh an open room.", { ...refreshLogFields(definitionName, documentId), failed: "refresh" }, error, { privateRoom: true })
        })
      }
      return
    }
    if (message.type === "reset") {
      rooms.get(message.room)?.then((room) => {
        if (room.kind !== "document" || !room.bus || room.destroyed || room.epoch === message.epoch) return
        enqueue(room, async () => {
          if (room.epoch !== message.epoch) await reseedRoom(room, "source-changed", undefined, false, true)
        }).catch((error: unknown) => {
          if (!room.destroyed) logRealtime("error", "Realtime could not follow a room that another instance re-seeded.", { ...roomFields(room), failed: "bus-reset" }, error)
        })
      }, () => {})
      return
    }
    const room = openRooms.get(message.room)
    if (!room?.bus || (room.kind === "document" && room.destroyed)) return
    if (message.type === "frame") {
      for (const peer of room.peers) peer.send(message.data)
      return
    }
    if (message.epoch !== roomEpoch(room)) {
      if (message.type === "sync" || message.type === "sync-doc") requestSync(room)
      return
    }
    switch (message.type) {
      case "update":
        if (room.kind === "document") {
          Y.applyUpdate(room.document, message.data, busOrigin)
          if ((room.document.store.pendingStructs || room.document.store.pendingDs)
            && Date.now() - (repairRequestedAt.get(room) ?? -Infinity) >= 1_000) {
            repairRequestedAt.set(room, Date.now())
            requestSync(room, false)
          }
        }
        return
      case "claim": {
        let client: number
        try {
          client = decoding.readVarUint(decoding.createDecoder(message.data))
        }
        catch (error) {
          logRealtime("warn", "Realtime dropped an invalid awareness claim from another instance.", { ...roomFields(room), failed: "bus-claim" }, error, { privateRoom: room.kind === "events" && !room.workspace })
          return
        }
        room.awarenessOwners.claim(room.awareness, remoteOwner(message.instance), client, undefined, true)
        return
      }
      case "awareness": {
        let clients: number[]
        try {
          clients = room.awarenessOwners.apply(room.awareness, remoteOwner(message.instance), message.data, undefined, true)
        }
        catch {
          return
        }
        const known = knownAwarenessClients(room.awareness, clients)
        if (!known.length) return
        const frame = encodeAwarenessState(room.awareness, known)
        for (const peer of room.peers) peer.send(frame)
        return
      }
      case "sync":
      case "sync-doc": {
        if (room.kind === "document") {
          const missing = Y.encodeStateAsUpdate(room.document, message.data)
          if (missing.byteLength > emptyUpdateBytes) publish(room, "update", missing)
        }
        if (message.type === "sync") {
          const clients = localAwarenessClients(room)
          if (clients.length) publish(room, "awareness", awarenessProtocol.encodeAwarenessUpdate(room.awareness, clients))
        }
        return
      }
    }
  }

  function watchAwareness(room: RoomBase): void {
    const awareness = room.awareness
    awareness.on("update", ({ removed }: { removed: number[] }, origin: unknown) => {
      if (room.awareness !== awareness || !removed.length) return
      room.awarenessOwners.releaseRemote(removed)
      if (origin !== "timeout") return
      const clients = knownAwarenessClients(awareness, removed)
      if (!clients.length) return
      const frame = encodeAwarenessState(awareness, clients)
      for (const peer of room.peers) peer.send(frame)
    })
  }

  function resolveCloudflare(event: H3Event): { context?: unknown, env?: unknown } | undefined {
    return getStandardContext(event).runtime?.cloudflare
  }

  async function forwardToCloudflareDurableObject(event: H3Event): Promise<Response | undefined> {
    const cloudflare = resolveCloudflare(event)
    const context = cloudflare?.context
    const binding = (cloudflare?.env as Record<string, unknown> | undefined)?.$DurableObject as {
      get(id: unknown): { fetch(request: Request): Promise<Response> }
      idFromName(name: string): unknown
    } | undefined
    if (!binding || !isRealtimeDurableObjectNamespace(binding) || (typeof context === "object" && context !== null && "storage" in context)) return
    redactRealtimePath(event)
    let request = event.req
    if (request.headers.has(internalRefreshHeader) || request.headers.has(internalRequestHeader)) {
      const headers = new Headers(request.headers)
      headers.delete(internalRefreshHeader)
      headers.delete(internalRequestHeader)
      request = new Request(request, { headers })
    }
    return await binding.get(binding.idFromName(durableRoomsInstance)).fetch(request)
  }

  function resolveRealtimeRoomSql(event: H3Event): RealtimeRoomSql | undefined {
    const context = resolveCloudflare(event)?.context
    if (!context || typeof context !== "object" || !Object.hasOwn(context, "storage")) return undefined
    const storageDescriptor = Object.getOwnPropertyDescriptor(context, "storage")
    if (!storageDescriptor || !("value" in storageDescriptor)) return undefined
    const storage = storageDescriptor.value
    if (!storage || typeof storage !== "object") return undefined
    const readNativeSql = (descriptor: PropertyDescriptor, inherited = false): RealtimeRoomSql | undefined => {
      if ("value" in descriptor) return !inherited && hasNativeCloudflareSql(descriptor.value) ? descriptor.value : undefined
      const getter = descriptor.get
      if (typeof getter !== "function") return undefined
      const source = Function.prototype.toString.call(getter)
      if (!/^function(?:\s+get(?:\s+\w+)?|\s+\w+)?\s*\(\s*\)\s*\{\s*\[native\s+code\]\s*\}$/.test(source)) return undefined
      try {
        const sql = Reflect.get(storage, "sql")
        return hasNativeCloudflareSql(sql) ? sql : undefined
      }
      catch { return undefined }
    }
    const descriptor = Object.getOwnPropertyDescriptor(storage, "sql")
    if (descriptor) return readNativeSql(descriptor)
    let prototype = Object.getPrototypeOf(storage)
    while (prototype && prototype !== Object.prototype) {
      const sqlDescriptor = Object.getOwnPropertyDescriptor(prototype, "sql")
      if (sqlDescriptor) return readNativeSql(sqlDescriptor, true)
      prototype = Object.getPrototypeOf(prototype)
    }
    return undefined
  }

  async function getDefinition(definitionName: string): Promise<RealtimeDefinition> {
    const loader = Object.hasOwn(registry, definitionName) ? registry[definitionName] : undefined
    const module = await loader?.()
    if (!module) throw new HTTPError({ status: 404, message: `Unknown realtime definition ${JSON.stringify(definitionName)}.` })
    assertRealtimeAccess(module.default)
    return module.default
  }

  async function reserveMemoryRoom(): Promise<void> {
    if (memoryRoomKeys.size < maxMemoryRooms) return
    const inactiveKey = inactiveMemoryRoomKeys.values().next().value
    const inactive = inactiveKey ? await rooms.get(inactiveKey)?.catch(() => undefined) : undefined
    if (
      inactive
      && inactiveMemoryRoomKeys.has(inactive.key)
      && inactive.peers.size === 0
      && (inactive.kind === "events" || (inactive.operations === 0 && !inactive.dirty))
    ) {
      destroyRoom(inactive)
    }
    if (memoryRoomKeys.size >= maxMemoryRooms) {
      throw new HTTPError({ status: 503, message: "The in-memory realtime authority reached its active room limit." })
    }
  }

  async function openRoom<T extends Room>(key: string, sql: RealtimeRoomSql | undefined, create: () => Promise<T>): Promise<T> {
    // SAFETY: Room keys are namespaced by kind: document keys are [definition, path] and event keys carry { workspaceEvents }.
    let room = rooms.get(key) as Promise<T> | undefined
    if (!room && !sql) {
      await reserveMemoryRoom()
      // SAFETY: Room keys are namespaced by kind, as above.
      room = rooms.get(key) as Promise<T> | undefined
    }
    if (!room) {
      if (!sql) memoryRoomKeys.add(key)
      room = create()
      rooms.set(key, room)
      room.catch(() => {
        if (rooms.get(key) === room) rooms.delete(key)
        inactiveMemoryRoomKeys.delete(key)
        memoryRoomKeys.delete(key)
      })
    }
    const value = await room
    inactiveMemoryRoomKeys.delete(key)
    return value
  }

  function getEventsRoom(key: string, workspace: boolean, sql: RealtimeRoomSql | undefined): Promise<EventsRoom> {
    return openRoom(key, sql, async () => {
      const bus = await sharedBus()
      const document = new Y.Doc()
      const room: EventsRoom = {
        awareness: createAwareness(document),
        awarenessOwners: createRealtimeAwarenessOwners(),
        bus,
        channel: `vitehub:realtime:${key}`,
        document,
        key,
        kind: "events",
        peers: new Set(),
        workspace,
      }
      watchAwareness(room)
      openRooms.set(key, room)
      indexOpenRoom(key)
      requestSync(room)
      return room
    })
  }

  function createAwareness(document: Y.Doc): awarenessProtocol.Awareness {
    const awareness = new awarenessProtocol.Awareness(document)
    awareness.setLocalState(null)
    return awareness
  }

  function roomPeer(room: RoomBase, origin: unknown): WebSocketPeer | undefined {
    if (typeof origin !== "object" || origin === null) return undefined
    // SAFETY: Set<WebSocketPeer>.has checks reference identity, so membership narrows origin to WebSocketPeer.
    const candidate = origin as WebSocketPeer
    return room.peers.has(candidate) ? candidate : undefined
  }

  function listen(room: DocumentRoom, document: Y.Doc): void {
    document.on("update", (update: Uint8Array, origin: unknown, _document: Y.Doc, transaction: Y.Transaction) => {
      if (room.document !== document) return
      persistRoomUpdate(room, update, origin !== serverOrigin)
      const message = encodeSyncUpdate(update)
      const sender = roomPeer(room, origin)
      if (sender) sender.publish(room.channel, message)
      else for (const peer of room.peers) peer.send(message)
      if (origin === busOrigin) {
        if (!changesOnlyStatus(document, transaction)) markDirty(room, undefined)
        return
      }
      publish(room, "update", update)
      if (origin !== serverOrigin) markDirty(room, sender && room.peerUsers.get(sender))
    })
  }

  function replaceDocument(room: DocumentRoom, document: Y.Doc): void {
    room.document = document
    room.awareness = createAwareness(document)
    room.awarenessOwners = createRealtimeAwarenessOwners()
    watchAwareness(room)
    listen(room, document)
  }

  async function sharedDocument(bus: RealtimeBus, key: string, editor: RealtimeEditor, loaded: RealtimeLoadedDocument, guard: DocumentGuard): Promise<{ document: Y.Doc, epoch: string, replaced: boolean, dirty?: boolean }> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const found = await bus.readRoom(key)
      const record = found && await recoverSharedRecord(bus, key, editor, loaded, found)
      if (record && record.digest === loaded.digest) {
        const document = new Y.Doc()
        try {
          Y.applyUpdate(document, record.state)
          if (readRealtimeStatus(document).digest !== record.digest) writeRealtimeStatus(document, { digest: record.digest }, serverOrigin)
          return { document, epoch: record.epoch, replaced: false, dirty: record.pending }
        }
        catch (error) {
          document.destroy()
          throw error
        }
      }
      const document = await seedDocument(editor, loaded, guard)
      const epoch = crypto.randomUUID()
      if (await bus.writeRoom(key, { epoch, digest: loaded.digest, state: Y.encodeStateAsUpdate(document) }, record?.epoch ?? null)) {
        return { document, epoch, replaced: !!record }
      }
      document.destroy()
    }
    throw new HTTPError({ status: 503, message: "Realtime instances changed this room at the same time. Connect again." })
  }

  async function writeSharedRecord(bus: RealtimeBus, key: string, record: RealtimeRoomRecord): Promise<void> {
    let failure: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (await bus.writeRoom(key, record, record.epoch)) return
        throw realtimeErrorDiagnostics.REALTIME_ROOM_WRITE_CONFLICT()
      }
      catch (error) { failure = error }
    }
    throw failure
  }

  async function recoverSharedRecord(bus: RealtimeBus, key: string, editor: RealtimeEditor, loaded: RealtimeLoadedDocument, record: RealtimeRoomRecord): Promise<RealtimeRoomRecord> {
    if (!record.pending || loaded.digest === record.digest) return record
    return await withTempDocAsync(record.state, async (submitted) => {
      const snapshot = await readRealtimeYDoc(editor, submitted)
      if (keepRealtimeFinalNewline(snapshot.body, loaded.body.endsWith("\n")) !== loaded.body
        || !realtimeJsonEqual(snapshot.fields, loadedFields(loaded))) return record
      writeRealtimeStatus(submitted, { digest: loaded.digest, error: null }, serverOrigin)
      const recovered = { ...record, digest: loaded.digest, state: Y.encodeStateAsUpdate(submitted), pending: false }
      await writeSharedRecord(bus, key, recovered)
      return recovered
    })
  }

  async function adoptSharedRecord(room: DocumentRoom, bus: RealtimeBus): Promise<boolean> {
    let record = await bus.readRoom(room.key)
    let pendingLoaded: RealtimeLoadedDocument | undefined
    if (!record) return true
    if (record.epoch !== room.epoch) {
      room.unwrittenRecord = undefined
      await reseedRoom(room, "source-changed", undefined, false, true)
      return false
    }
    const unwritten = room.unwrittenRecord
    if (unwritten) {
      await withTempDocAsync(unwritten.state, async (saved) => {
        if (record!.pending && unwritten.epoch === record!.epoch && containsRealtimeState(saved, record!.state)) {
          const loaded = await room.resolved.adapter.load(room.context)
          if (loaded.digest === unwritten.digest) {
            await writeSharedRecord(bus, room.key, unwritten)
            record = unwritten
          }
        }
        room.unwrittenRecord = undefined
      })
    }
    if (record.pending) {
      const loaded = await room.resolved.adapter.load(room.context)
      pendingLoaded = loaded
      record = await recoverSharedRecord(bus, room.key, room.editor, loaded, record)
      if (record.digest !== loaded.digest) {
        if (room.pendingRecovery?.digest !== loaded.digest) room.pendingRecovery = { digest: loaded.digest, since: Date.now() }
        if (Date.now() - room.pendingRecovery.since < 10_000) {
          throw new HTTPError({ status: 503, message: "Realtime is waiting for another instance to finish its interrupted save. Retry the save." })
        }
        await reseedRoom(room, "source-changed", loaded)
        return false
      }
    }
    room.pendingRecovery = undefined
    const adopted = record
    const sameStored = adopted.digest === room.digest && !adopted.pending
    return await withTempDocAsync(adopted.state, async (saved) => {
      const stored = adopted.pending && pendingLoaded
        ? { body: pendingLoaded.body, fields: loadedFields(pendingLoaded) }
        : await readRealtimeYDoc(room.editor, saved)
      if (room.destroyed || room.epoch !== adopted.epoch) return false
      Y.applyUpdate(room.document, adopted.state, busOrigin)
      room.digest = adopted.digest
      if (readRealtimeStatus(room.document).digest !== adopted.digest) writeRealtimeStatus(room.document, { digest: adopted.digest }, serverOrigin)
      if (sameStored) return true
      room.guard = {
        clean: { body: keepRealtimeFinalNewline(stored.body, room.guard.finalNewline), fields: stored.fields },
        finalNewline: room.guard.finalNewline,
        issues: [],
        readOnly: false,
        stored: stored.body,
      }
      if (adopted.pending) markDirty(room, undefined)
      return true
    })
  }

  async function seedDocument(editor: RealtimeEditor, loaded: RealtimeLoadedDocument, guard: DocumentGuard): Promise<Y.Doc> {
    const document = await createRealtimeYDoc(editor, loaded)
    writeRealtimeStatus(document, { digest: loaded.digest, ...guardStatus(guard), savedAt: null, savedBy: null }, serverOrigin)
    assertRealtimeRoomStateQuota(document)
    return document
  }

  function getDocumentRoom(definitionName: string, documentId: string, resolved: ResolvedRealtimeDefinition, sql: RealtimeRoomSql | undefined): Promise<DocumentRoom> {
    const key = realtimeRoomKey(definitionName, documentId)
    return openRoom(key, sql, async () => {
      const bus = sql ? undefined : await sharedBus()
      const context: RealtimeDocumentContext = { authority: sql ? "cloudflare" : bus?.authority ?? "memory", definition: definitionName, documentId }
      const editor = await resolved.editor(context)
      const { loaded, guard, shared } = bus
        ? await bus.withRoomLock(key, async () => {
            const loaded = await resolved.adapter.load(context)
            const guard = await verifyDocument(editor, loaded)
            return { loaded, guard, shared: await sharedDocument(bus, key, editor, loaded, guard) }
          })
        : await (async () => {
            const loaded = await resolved.adapter.load(context)
            return { loaded, guard: await verifyDocument(editor, loaded), shared: undefined }
          })()
      if (sql && !initializedSql.has(sql)) {
        documentTables(sql)
        initializedSql.add(sql)
      }
      const stored = sql?.exec("SELECT epoch, digest, dirty, update_blob, editor_version FROM vitehub_realtime_documents WHERE room_key = ?", key).toArray()[0]
      const storedDigest = text(stored?.digest) ?? null
      const storedEpoch = text(stored?.epoch)
      const storedState = storedUpdate(stored?.update_blob)
      const restores = !!sql && !!storedState && !!storedEpoch && storedDigest === loaded.digest
        && (text(stored?.editor_version) ?? null) === (editor.version ?? null)
      let document: Y.Doc
      let persistedUpdates = 0
      let dirty = false
      let refreshedFields = false
      let sharedEpoch: string | undefined
      let replacedEpoch = false
      if (shared) {
        document = shared.document
        sharedEpoch = shared.epoch
        replacedEpoch = shared.replaced
        dirty = shared.dirty ?? false
      }
      else if (restores) {
        document = new Y.Doc()
        try {
          Y.applyUpdate(document, storedState)
          const updates = sql.exec("SELECT update_blob, client_update FROM vitehub_realtime_document_updates WHERE room_key = ? ORDER BY sequence", key).toArray()
          for (const row of updates) {
            const update = storedUpdate(row.update_blob)
            if (update) Y.applyUpdate(document, update)
          }
          persistedUpdates = updates.length
          dirty = Number(stored?.dirty) === 1 || updates.some(update => Number(update.client_update) === 1)
          const fields = document.getMap(realtimeDocumentLayout.fields)
          if (!dirty && !holdsFields(fields, guard.clean.fields)) {
            document.transact(() => writeRealtimeFields(fields, guard.clean.fields), serverOrigin)
            refreshedFields = true
          }
          assertRealtimeRoomStateQuota(document)
          if (guard.readOnly || readRealtimeStatus(document).error === readOnlyDocumentMessage) {
            writeRealtimeStatus(document, guardStatus(guard), serverOrigin)
          }
        }
        catch (error) {
          document.destroy()
          throw error
        }
      }
      else {
        document = await seedDocument(editor, loaded, guard)
      }
      const room: DocumentRoom = {
        awareness: createAwareness(document),
        awarenessOwners: createRealtimeAwarenessOwners(),
        bus,
        channel: `vitehub:realtime:${key}`,
        context,
        destroyed: false,
        digest: loaded.digest,
        document,
        dirty,
        editor,
        editors: new Map(),
        epoch: sharedEpoch ?? (restores && storedEpoch ? storedEpoch : crypto.randomUUID()),
        guard,
        held: false,
        writers: new Set(),
        key,
        kind: "document",
        operations: 0,
        peerUsers: new WeakMap(),
        peers: new Set(),
        persistedUpdates,
        queue: Promise.resolve(),
        resolved,
        retryDelay: 0,
        revision: 0,
        sql,
      }
      watchAwareness(room)
      listen(room, document)
      if (sql && (!restores || refreshedFields)) persistRoom(room)
      if (dirty) scheduleSave(room)
      openRooms.set(key, room)
      indexOpenRoom(key)
      if (replacedEpoch) publish(room, "reset", new Uint8Array())
      requestSync(room)
      return room
    })
  }

  function persistRoom(room: DocumentRoom): void {
    if (!room.sql) return
    room.sql.exec(
      "INSERT OR REPLACE INTO vitehub_realtime_documents (room_key, epoch, digest, dirty, update_blob, editor_version) VALUES (?, ?, ?, ?, ?, ?)",
      room.key,
      room.epoch,
      room.digest,
      room.dirty ? 1 : 0,
      Uint8Array.from(Y.encodeStateAsUpdate(room.document)).buffer,
      room.editor.version ?? null,
    )
    room.sql.exec("DELETE FROM vitehub_realtime_document_updates WHERE room_key = ?", room.key)
    room.persistedUpdates = 0
  }

  function persistRoomUpdate(room: DocumentRoom, update: Uint8Array, clientUpdate: boolean): void {
    if (!room.sql) return
    room.sql.exec(
      "INSERT INTO vitehub_realtime_document_updates (room_key, update_blob, client_update) VALUES (?, ?, ?)",
      room.key,
      Uint8Array.from(update).buffer,
      clientUpdate ? 1 : 0,
    )
    room.persistedUpdates++
    if (room.persistedUpdates >= durableUpdateCompactionInterval) persistRoom(room)
  }

  function clearIdleTimer(room: DocumentRoom): void {
    if (room.idleTimer) clearTimeout(room.idleTimer)
    room.idleTimer = undefined
  }

  function clearHoldTimer(room: DocumentRoom): void {
    if (room.holdTimer) clearInterval(room.holdTimer)
    room.holdTimer = undefined
  }

  function scheduleRetrySave(room: DocumentRoom): void {
    const persistence = room.resolved.persistence
    if (!persistence) return
    room.retryDelay = Math.min(Math.max(persistence.debounce, room.retryDelay * 2), maxSaveRetryMs)
    scheduleSave(room, room.retryDelay)
  }

  async function reseedOnConflict<T>(room: DocumentRoom, message: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write()
    }
    catch (error) {
      if (!isRealtimeDocumentConflict(error) && !isWorkspaceConflict(error)) throw error
      await reseedRoom(room, "source-changed")
      throw new HTTPError({ status: 409, message, data: { code: realtimeSourceChangedCode } })
    }
  }

  function destroyRoom(room: Room): void {
    if (room.kind === "document") {
      clearIdleTimer(room)
      clearHoldTimer(room)
      room.destroyed = true
    }
    room.awareness.destroy()
    room.document.destroy()
    rooms.delete(room.key)
    if (openRooms.get(room.key) === room) {
      openRooms.delete(room.key)
      unindexOpenRoom(room.key)
    }
    inactiveMemoryRoomKeys.delete(room.key)
    memoryRoomKeys.delete(room.key)
  }

  function releaseRoom(room: Room): void {
    if (room.peers.size > 0) return
    if (room.kind === "events" && (room.bus || !room.workspace)) {
      destroyRoom(room)
      return
    }
    if (room.kind === "events") {
      inactiveMemoryRoomKeys.delete(room.key)
      inactiveMemoryRoomKeys.add(room.key)
      return
    }
    if (room.operations > 0 || room.destroyed || room.held) return
    if (room.sql) {
      if (room.persistedUpdates > 0 || room.dirty) persistRoom(room)
      destroyRoom(room)
      return
    }
    if (room.bus && !room.dirty) {
      destroyRoom(room)
      return
    }
    if (room.dirty) return
    inactiveMemoryRoomKeys.delete(room.key)
    inactiveMemoryRoomKeys.add(room.key)
  }

  function enqueue<T>(room: DocumentRoom, operation: () => Promise<T>): Promise<T> {
    room.operations++
    const run = room.queue.then(() => {
      if (room.destroyed) throw new HTTPError({ status: 409, message: "The realtime room closed." })
      return operation()
    })
    room.queue = run.then(() => {}, () => {})
    return run.finally(() => {
      room.operations--
      releaseRoom(room)
    })
  }

  function markDirty(room: DocumentRoom, user: RealtimeUser | undefined): void {
    room.dirty = true
    room.revision++
    if (user) {
      room.editors.delete(user.id)
      room.editors.set(user.id, user)
    }
    scheduleSave(room)
  }

  function holdUsers(room: DocumentRoom): RealtimeUser[] {
    const users = new Map<string, RealtimeUser>()
    for (const peer of room.writers) {
      const user = room.peerUsers.get(peer)
      if (user && !users.has(user.id)) users.set(user.id, user)
    }
    return [...users.values()]
  }

  function holdRoom(room: DocumentRoom): void {
    const hold = room.resolved.adapter.hold
    if (!hold || room.destroyed || room.guard.readOnly) return
    if (room.writers.size === 0) {
      if (room.held) releaseHold(room)
      return
    }
    room.held = true
    room.holdTimer ??= setInterval(() => holdRoom(room), holdIntervalMs)
    enqueue(room, async () => {
      if (room.writers.size === 0) return
      try {
        await hold.call(room.resolved.adapter, room.context, { users: holdUsers(room) })
        if (room.holdError !== undefined && readRealtimeStatus(room.document).error === room.holdError) {
          writeRealtimeStatus(room.document, { error: null }, serverOrigin)
        }
        room.holdError = undefined
      }
      catch (error) {
        room.holdError = errorMessage(error)
        writeRealtimeStatus(room.document, { error: room.holdError }, serverOrigin)
        logRealtime("warn", "Realtime could not hold a room.", { ...roomFields(room), failed: "hold" }, error)
      }
    }).catch(() => {})
  }

  function releaseHold(room: DocumentRoom): void {
    clearHoldTimer(room)
    if (room.dirty && room.resolved.persistence) saveInBackground(room, "leave")
    enqueue(room, async () => {
      if (room.writers.size > 0 || !room.held) return
      room.held = false
      try {
        await room.resolved.adapter.release?.(room.context)
      }
      catch (error) {
        logRealtime("warn", "Realtime could not release a room.", { ...roomFields(room), failed: "release" }, error)
      }
    }).catch(() => { room.held = false })
  }

  function scheduleSave(room: DocumentRoom, delay?: number): void {
    const persistence = room.resolved.persistence
    if (!persistence || room.destroyed || room.guard.readOnly) return
    const now = Date.now()
    room.firstDirtyAt ??= now
    if (room.idleTimer) clearTimeout(room.idleTimer)
    const wait = delay ?? Math.max(0, Math.min(persistence.debounce, room.firstDirtyAt + persistence.maxWait - now))
    room.idleTimer = setTimeout(() => {
      room.idleTimer = undefined
      saveInBackground(room, "idle")
    }, wait)
  }

  async function underRoomLock<T>(room: DocumentRoom, task: () => Promise<T>): Promise<T> {
    const bus = room.bus
    if (!bus || room.locked) return await task()
    return await bus.withRoomLock(room.key, async () => {
      room.locked = true
      try {
        return await task()
      }
      finally {
        room.locked = false
      }
    })
  }

  async function reseedRoom(room: DocumentRoom, reason: RealtimeResetReason, loaded?: RealtimeLoadedDocument, preserveEdits = false, follow = false): Promise<boolean> {
    const revision = room.revision
    const stale = () => room.destroyed || (!follow && (room.revision !== revision || (preserveEdits && room.dirty)))
    let source: RealtimeLoadedDocument
    let guard: DocumentGuard
    let next: Y.Doc
    let epoch: string
    let replaced = false
    let dirty = false
    const bus = room.bus
    if (bus) {
      const shared = await underRoomLock(room, async () => {
        const source = loaded ?? await room.resolved.adapter.load(room.context)
        const guard = await verifyDocument(room.editor, source)
        if (stale()) return undefined
        return { source, guard, ...await sharedDocument(bus, room.key, room.editor, source, guard) }
      })
      if (!shared) return false
      ;({ source, guard, document: next, epoch, replaced } = shared)
      dirty = shared.dirty ?? false
      if (room.destroyed) {
        next.destroy()
        return false
      }
    }
    else {
      source = loaded ?? await room.resolved.adapter.load(room.context)
      guard = await verifyDocument(room.editor, source)
      next = await seedDocument(room.editor, source, guard)
      epoch = crypto.randomUUID()
    }
    if (!room.bus && stale()) {
      next.destroy()
      return false
    }
    const previous = { awareness: room.awareness, document: room.document }
    const peers = [...room.peers]
    room.epoch = epoch
    room.unwrittenRecord = undefined
    room.pendingRecovery = undefined
    room.digest = source.digest
    room.guard = guard
    room.dirty = dirty
    room.editors.clear()
    room.firstDirtyAt = undefined
    room.retryDelay = 0
    clearIdleTimer(room)
    replaceDocument(room, next)
    previous.awareness.destroy()
    previous.document.destroy()
    persistRoom(room)
    if (dirty) scheduleSave(room)
    if (replaced) publish(room, "reset", new Uint8Array())
    requestSync(room)
    const reset = encodeRealtimeControl({ type: "reset", epoch: room.epoch, reason })
    for (const peer of peers) {
      terminalPeers.add(peer)
      clearHeldUpdates(peer)
      peer.unsubscribe(room.channel)
      invalidatePeer(peer.id)
      peer.send(reset)
      peer.close(realtimeResetCloseCode, "The realtime document was re-seeded.")
    }
    notifyRoomChanged(room.key)
    return true
  }

  async function saveRoom(room: DocumentRoom, reason: RealtimeSaveOptions["reason"], force: boolean): Promise<RealtimeSaved | undefined> {
    const bus = room.bus
    if (!bus) return await saveRoomNow(room, reason, force)
    try {
      return await underRoomLock(room, async () => {
        if (!(await adoptSharedRecord(room, bus))) {
          if (!force) return undefined
          throw new HTTPError({
            status: 409,
            message: "The document re-seeded on another instance. The room was re-seeded.",
            data: { code: realtimeSourceChangedCode },
          })
        }
        return await saveRoomNow(room, reason, force,
          async (digest, state) => {
            const record = { epoch: room.epoch, digest, state }
            room.unwrittenRecord = record
            await writeSharedRecord(bus, room.key, record)
            room.unwrittenRecord = undefined
          },
          async (state) => {
            await writeSharedRecord(bus, room.key, { epoch: room.epoch, digest: room.digest, state, pending: true })
          })
      })
    }
    catch (error) {
      if (room.dirty && !room.idleTimer) scheduleRetrySave(room)
      throw error
    }
  }

  async function saveRoomNow(
    room: DocumentRoom,
    reason: RealtimeSaveOptions["reason"],
    force: boolean,
    onStored?: (digest: string | null, state: Uint8Array) => Promise<void>,
    onSubmitting?: (state: Uint8Array) => Promise<void>,
  ): Promise<RealtimeSaved | undefined> {
    const { adapter, persistence } = room.resolved
    const editor = room.editor
    if (room.guard.readOnly) {
      if (!force) return
      throw new HTTPError({ status: 409, message: readOnlyDocumentMessage, data: { code: realtimeReadOnlyCode } })
    }
    if (!room.dirty && !(force && room.digest === null)) {
      if (!force) return
      const status = readRealtimeStatus(room.document)
      return { ...status, document: await readRealtimeYDoc(editor, room.document) }
    }
    clearIdleTimer(room)
    room.firstDirtyAt = undefined
    const revision = room.revision
    const editors = [...room.editors.values()]
    const user = editors.at(-1)
    try {
      return await withTempDocAsync(Y.encodeStateAsUpdate(room.document), async (submitted) => {
        const commitStatus = async (digest: string | null, statusPatch: Parameters<typeof writeRealtimeStatus>[1]) => {
          const beforeStatus = Y.encodeStateVector(submitted)
          writeRealtimeStatus(submitted, statusPatch, serverOrigin)
          if (onStored) await onStored(digest, Y.encodeStateAsUpdate(submitted))
          const statusDelta = Y.encodeStateAsUpdate(submitted, beforeStatus)
          if (statusDelta.byteLength > 0) Y.applyUpdate(room.document, statusDelta, serverOrigin)
          room.retryDelay = 0
          if (room.revision === revision) {
            room.dirty = false
            room.editors.clear()
          }
          else scheduleSave(room)
          persistRoom(room)
        }
        let checked
        try {
          checked = await parseCheckedRealtimeYDoc(editor, submitted)
        }
        catch {
          throw new HTTPError({ status: 422, message: invalidDocumentMessage, data: { code: realtimeInvalidDocumentCode } })
        }
        const { clean, stored } = room.guard
        const written = { body: await editor.toMarkdown(checked.content, stored), fields: checked.fields }
        const document = { body: keepRealtimeFinalNewline(written.body, room.guard.finalNewline), fields: structuredClone(written.fields) }
        if (room.digest !== null && (document.body === clean.body || document.body === stored) && realtimeJsonEqual(document.fields, clean.fields)) {
          await commitStatus(room.digest, { digest: room.digest, error: null })
          return { ...readRealtimeStatus(room.document), document }
        }
        const readsBack = await checked.readsBack(written.body)
        if (onSubmitting) await onSubmitting(Y.encodeStateAsUpdate(submitted))
        const result = await reseedOnConflict(room, "The stored document changed outside this realtime room. The room was re-seeded.", () =>
          adapter.save(room.context, document, { editors, ifDigest: room.digest, reason, user }))
        room.digest = result.digest
        const storedBody = result.stored?.body ?? document.body
        room.guard = {
          clean: { body: storedBody, fields: result.stored?.fields ?? document.fields },
          finalNewline: storedBody.endsWith("\n"),
          issues: [],
          readOnly: false,
          stored: storedBody,
        }
        if (result.stored) {
          const update = await diffRealtimeYDoc(editor, submitted, result.stored, written)
          if (update.byteLength > 0) {
            Y.applyUpdate(room.document, update, serverOrigin)
            Y.applyUpdate(submitted, update, serverOrigin)
          }
        }
        const status = {
          digest: result.digest,
          error: null,
          issues: readsBack ? result.issues ?? [] : [...result.issues ?? [], codecReadBackIssue],
          savedAt: new Date(),
          savedBy: user ?? null,
        }
        await commitStatus(result.digest, status)
        return { ...status, document: { ...document, ...result.stored, fields: result.stored?.fields ?? document.fields } }
      })
    }
    catch (error) {
      if (room.destroyed || !room.dirty) throw error
      writeRealtimeStatus(room.document, { error: errorMessage(error) }, serverOrigin)
      if (persistence) {
        room.firstDirtyAt = undefined
        scheduleRetrySave(room)
      }
      throw error
    }
  }

  function refreshFields(room: DocumentRoom, fields: Record<string, RealtimeFieldValue>): void {
    const map = room.document.getMap(realtimeDocumentLayout.fields)
    if (holdsFields(map, fields)) return
    withTempDoc(Y.encodeStateAsUpdate(room.document), (candidate) => {
      candidate.transact(() => writeRealtimeFields(candidate.getMap(realtimeDocumentLayout.fields), fields))
      assertRealtimeRoomStateQuota(candidate)
    })
    room.document.transact(() => writeRealtimeFields(map, fields), serverOrigin)
    room.guard = { ...room.guard, clean: { ...room.guard.clean, fields } }
    persistRoom(room)
  }

  async function refreshRoom(room: DocumentRoom): Promise<{ digest: string | null, reseeded: boolean }> {
    return await underRoomLock(room, () => refreshRoomNow(room))
  }

  async function refreshRoomNow(room: DocumentRoom): Promise<{ digest: string | null, reseeded: boolean }> {
    if (room.bus && !(await adoptSharedRecord(room, room.bus))) return { digest: room.digest, reseeded: true }
    const revision = room.revision
    const loaded = await room.resolved.adapter.load(room.context)
    if (room.dirty || room.revision !== revision) return { digest: room.digest, reseeded: false }
    if (loaded.digest === room.digest) {
      refreshFields(room, loadedFields(loaded))
      return { digest: room.digest, reseeded: false }
    }
    const reseeded = await reseedRoom(room, "source-changed", loaded, true)
    return { digest: room.digest, reseeded }
  }

  async function refreshOpenRoom(definitionName: string, documentId: string, fanOut = true): Promise<boolean> {
    const key = realtimeRoomKey(definitionName, documentId)
    if (fanOut) {
      try {
        await (await sharedBus())?.publish({ type: "refresh", room: key, epoch: "", data: new Uint8Array() })
      }
      catch (error) {
        logRealtime("warn", "Realtime could not ask the other instances to refresh a room.", { ...refreshLogFields(definitionName, documentId), failed: "bus-publish" }, error, { privateRoom: true })
      }
    }
    const pending = rooms.get(key)
    const room = pending ? await pending.catch(() => undefined) : undefined
    if (!room || room.kind !== "document" || room.destroyed) return false
    return await enqueue(room, async () => !room.dirty && (await refreshRoom(room)).reseeded)
  }
  localRefreshers().add(new WeakRef(refreshOpenRoom))

  type SettleRequest = (result: RealtimeRoomRequestResult) => void
  const requestsByPeer = new Map<string, Map<string, SettleRequest>>()
  const peerSeen = new Map<string, number>()
  const upgradeRooms = new WeakMap<object, string>()

  const { connectedUsers, durableTargets, indexOpenRoom, invalidatePeer, invalidateSocketScan, notifyRoomChanged, requestTargets, unindexOpenRoom, waitForRoomChange } = createRoomTargets(openRooms, peerSeen)

  async function requestRoom(definitionName: string, documentId: string, body: unknown, ask: LocalRequestOptions, durable?: DurableSockets): Promise<RealtimeRoomRequestResult> {
    let definition: RealtimeDefinition
    try {
      definition = await getDefinition(definitionName)
    }
    catch {
      return roomRequestError("REALTIME_ROOM_REQUESTS_OFF", { definition: definitionName })
    }
    if (definition.document !== false || definition.requests !== true) return roomRequestError("REALTIME_ROOM_REQUESTS_OFF", { definition: definitionName })
    if (definition.scope === "user" && ask.user === undefined) {
      return roomRequestError("REALTIME_ROOM_REFUSED", { reason: `the Definition "${definitionName}" keeps a room per person, so the request must name one with { user }.` })
    }
    const key = realtimeRoomKey(definitionName, documentId, roomScope(definition, ask.user ?? null))
    const deadline = Date.now() + ask.wait
    let targets = requestTargets(key, durable)
    while (targets.length !== 1 && Date.now() < deadline && !ask.signal?.aborted) {
      const remaining = deadline - Date.now()
      await waitForRoomChange(key, durable && targets.length > 1 ? Math.min(50, remaining) : remaining, ask.signal)
      targets = requestTargets(key, durable)
    }
    if (ask.signal?.aborted) return roomRequestError("REALTIME_ROOM_ABORTED")
    if (targets.length > 1) return roomRequestError("REALTIME_ROOM_CROWDED", { count: targets.length })
    const target = targets[0]
    if (!target) return roomRequestError(options.bus ? "REALTIME_ROOM_ELSEWHERE" : "REALTIME_ROOM_EMPTY")
    const id = crypto.randomUUID()
    const peerId = target.id
    const requests = requestsByPeer.get(peerId) ?? new Map<string, SettleRequest>()
    return await new Promise<RealtimeRoomRequestResult>((resolve) => {
      const finish = (result: RealtimeRoomRequestResult) => {
        clearTimeout(timer)
        ask.signal?.removeEventListener("abort", abort)
        requests.delete(id)
        if (!requests.size) requestsByPeer.delete(peerId)
        resolve(result)
      }
      const abort = () => finish(roomRequestError("REALTIME_ROOM_ABORTED"))
      const timer = setTimeout(() => finish(roomRequestError("REALTIME_ROOM_TIMEOUT", { timeout: ask.timeout })), ask.timeout)
      ask.signal?.addEventListener("abort", abort, { once: true })
      requests.set(id, finish)
      requestsByPeer.set(peerId, requests)
      try {
        target.send(encodeRealtimeRequestFrame({ kind: "request", id, body }))
      }
      catch {
        finish(roomRequestError("REALTIME_ROOM_EMPTY"))
      }
    })
  }
  localRequesters().add(new WeakRef(requestRoom))

  async function countRoom(definitionName: string, documentId: string, user: string | null | undefined, durable?: DurableSockets): Promise<number> {
    const definition = await getDefinition(definitionName).catch(() => undefined)
    if (!definition) return 0
    const since = Date.now() - liveSocketMs
    return requestTargets(realtimeRoomKey(definitionName, documentId, roomScope(definition, user ?? null)), durable).filter(target => target.seen() > since).length
  }

  const connections = { count: countRoom, users: connectedUsers }
  localConnectionCounters().add(new WeakRef(connections))

  async function targetKeys(definitionName: string, documentId: string, user: Parameters<LocalNotify>[3]): Promise<string[]> {
    const definition = await getDefinition(definitionName).catch(() => undefined)
    if (!definition) return []
    const perUser = definition.document === false && definition.scope === "user"
    const users = typeof user === "string" || user === null || user === undefined
      ? perUser && user === undefined ? [] : [user ?? null]
      : perUser ? [...new Set(user)] : []
    return users.map(recipient => realtimeRoomKey(definitionName, documentId, roomScope(definition, recipient)))
  }

  async function forEachTarget(
    definitionName: string,
    documentId: string,
    user: Parameters<LocalNotify>[3],
    durable: DurableSockets | undefined,
    visit: (target: ReturnType<typeof requestTargets>[number]) => void,
  ): Promise<{ count: number, keys: string[] }> {
    const keys = await targetKeys(definitionName, documentId, user)
    if (keys.length === 0) return { count: 0, keys }
    const targets = durable ? durableTargets(keys, durable, durableDocumentTag(definitionName, documentId)) : keys.flatMap(key => requestTargets(key, undefined))
    let count = 0
    for (const target of targets) {
      try {
        visit(target)
        count++
      }
      catch {
        // Skip closed or disconnected peers and continue with the remaining targets.
      }
    }
    return { count, keys }
  }

  async function closeRoom(definitionName: string, documentId: string, user: Parameters<LocalNotify>[3], durable?: DurableSockets): Promise<number> {
    return (await forEachTarget(definitionName, documentId, user, durable, target => target.close(realtimeRoomClosedCode, "The server closed this room."))).count
  }
  localClosers().add(new WeakRef(closeRoom))

  async function notifyRoom(definitionName: string, documentId: string, body: unknown, user: Parameters<LocalNotify>[3], durable?: DurableSockets): Promise<number> {
    const frame = encodeRealtimeRequestFrame({ kind: "notice", body })
    const { count, keys } = await forEachTarget(definitionName, documentId, user, durable, target => target.send(frame))
    if (durable || keys.length === 0) return count
    let bus: RealtimeBus | undefined
    try {
      bus = await sharedBus()
    }
    catch (error) {
      logRealtime("warn", "Realtime could not send a notice to the other instances.", { ...realtimeRoomFields(keys[0]!, true), failed: "bus-publish" }, error, { privateRoom: true })
      return count
    }
    if (!bus) return count
    await Promise.all(keys.map(key =>
      bus.publish({ type: "frame", room: key, epoch: eventsEpoch, data: frame }).catch((error: unknown) => {
        logRealtime("warn", "Realtime could not send a notice to the other instances.", { ...realtimeRoomFields(key, true), failed: "bus-publish" }, error, { privateRoom: true })
      }),
    ))
    return count
  }
  localNotifiers().add(new WeakRef(notifyRoom))

  async function roomPeople(definitionName: string, documentId: string, user: string | null | undefined): Promise<RealtimePerson[]> {
    const definition = await getDefinition(definitionName).catch(() => undefined)
    if (!definition) return []
    const pending = rooms.get(realtimeRoomKey(definitionName, documentId, roomScope(definition, user ?? null)))
    const room = pending ? await pending.catch(() => undefined) : undefined
    return room && !(room.kind === "document" && room.destroyed) ? getRealtimePeople(room.awareness.getStates()) : []
  }
  localPeopleReaders().add(new WeakRef(roomPeople))

  function settleRequest(peer: WebSocketPeer, data: Uint8Array): void {
    const decoder = decoding.createDecoder(data)
    let frame: RealtimeRequestFrame | undefined
    try {
      decoding.readVarUint(decoder)
      frame = decodeRealtimeRequestFramePayload(decoder)
    }
    catch {
      return
    }
    if (frame?.kind !== "answer") return
    const settle = requestsByPeer.get(peer.id)?.get(frame.id)
    settle?.(frame.ok ? [undefined, frame.body] : roomRequestError("REALTIME_ROOM_REFUSED", { reason: frame.why }))
  }

  const restoredPeerHandler = defineWebSocketHandler({
    message(peer, message: WebSocketMessage) {
      peerSeen.set(peer.id, Date.now())
      const data = message.uint8Array()
      if (data[0] === messageRealtimeRequest && data.byteLength <= maxMessageBytes) settleRequest(peer, data)
    },
    close(peer) {
      disconnectPeer(peer)
      invalidatePeer(peer.id)
    },
  })

  function disconnectPeer(peer: WebSocketPeer): void {
    peerSeen.delete(peer.id)
    for (const settle of requestsByPeer.get(peer.id)?.values() ?? []) settle(roomRequestError("REALTIME_ROOM_EMPTY"))
  }

  async function checkpointRoom(room: DocumentRoom, user: RealtimeUser | null): Promise<RealtimeCheckpoint> {
    const { adapter, definition } = room.resolved
    const configured = definition.history?.checkpoint
    const saved = (await saveRoom(room, "request", true))!
    const { digest } = saved
    if (!digest) throw realtimeErrorDiagnostics.REALTIME_MISSING_DIGEST({ operation: "checkpoint" })
    const snapshot = await reseedOnConflict(room, "The stored document changed while checkpointing. The room was re-seeded.", () =>
      adapter.checkpoint!(room.context, {
        digest,
        message: configured === true ? undefined : configured?.message,
        user: user ?? undefined,
      }))
    return { ...saved, digest, snapshot }
  }

  const requestFields = new WeakMap<H3Event, { fields: RealtimeLogFields, privateRoom: boolean }>()

  async function requestContext(event: H3Event) {
    const fields: RealtimeLogFields = {}
    const metadata = { fields, privateRoom: true }
    requestFields.set(event, metadata)
    const { definitionName, searchParams, workspaceEvents, ...path } = await refusing("path", () => parseRoomPath(event.req.url))
    fields.definition = definitionName
    const definition = await refusing("definition", () => getDefinition(definitionName))
    metadata.privateRoom = definition.document === false
    if (metadata.privateRoom) redactRealtimePath(event)
    const resolved = definition.document === false ? undefined : await refusing("definition", () => resolveRealtimeDefinition(definition, definitionName))
    const room = workspaceEvents ? undefined : resolved?.definition.room
    const documentId = room ? await refusing("room", () => room({ definition: definitionName, documentId: path.documentId, event, request: event.req })) : path.documentId
    fields.room = realtimeRoomLabel(documentId, metadata.privateRoom)
    const { user, allows } = await identify(event.req, event, definitionName, definition)
    const access = (mode: "read" | "write", id: string | null = workspaceEvents ? null : documentId) =>
      allows({ definition: definitionName, documentId: id, event, mode, request: event.req })
    const scope = roomScope(definition, user?.id ?? null)
    const awareness = definition.document !== false || definition.awareness !== false
    const requests = definition.document === false && definition.requests === true
    return { access, awareness, definitionName, documentId, fields, requests, resolved, scope, searchParams, user, workspaceEvents }
  }

  function logRefusal(event: H3Event, error: unknown, upgrade: boolean): void {
    const mark = typeof error === "object" && error !== null ? refusals.get(error) : undefined
    const request = requestFields.get(event)
    if (request?.fields.room === undefined) redactRealtimePath(event)
    const httpError = upgrade
      ? error instanceof HTTPError ? error : undefined
      : HTTPError.isError(error) ? error : new HTTPError(error as Error)
    const data: unknown = httpError?.data
    const status = httpError?.status ?? 500
    const code = errorCode(data) ?? errorCode(mark?.cause ?? error)
    const fields: RealtimeLogFields = { ...request?.fields, refused: mark?.reason ?? "error", status, ...code ? { code } : {} }
    const log = requestLog(event)
    log?.set({ realtime: fields })
    if (!upgrade || status < 500) return
    log?.error("Realtime refused a connection.")
    console.error("[vitehub] Realtime refused a connection.", fields, ...request?.privateRoom === false ? [error] : [])
  }

  const httpHandler = defineEventHandler(async (event) => {
    const url = new URL(event.req.url)
    const action = url.searchParams.get("history") === "checkpoint"
      ? "checkpoint"
      : url.searchParams.get("document")
    if (event.req.method !== "POST" || (action !== "checkpoint" && action !== "save" && action !== "refresh")) {
      throw new HTTPError({ status: 405 })
    }
    const request = await requestContext(event)
    if (request.workspaceEvents) throw new HTTPError({ status: 400, message: "Workspace events have no document to save." })
    const resolved = request.resolved
    if (!resolved) throw new HTTPError({ status: 404, message: "This Realtime Definition has no document." })
    if (action === "checkpoint" && !resolved.definition.history?.checkpoint) {
      throw new HTTPError({ status: 404 })
    }
    if (!(await request.access("read")) || (action !== "refresh" && !(await request.access("write")))) {
      throw refusal("authorize", new HTTPError({ status: request.user ? 403 : 401 }))
    }
    const state = action === "refresh" ? undefined : await readRealtimeRequestState(event.req)
    if (state && !state.byteLength) throw new HTTPError({ status: 400, message: "Realtime document state is required." })
    const room = await getDocumentRoom(request.definitionName, request.documentId, resolved, resolveRealtimeRoomSql(event))
    if (action === "refresh") return await enqueue(room, async () => room.dirty ? { digest: room.digest, reseeded: false } : refreshRoom(room))
    return await enqueue(room, async () => {
      if (!containsRealtimeState(room.document, state!)) {
        throw new HTTPError({
          status: 409,
          message: "The realtime document is still syncing.",
          data: { code: realtimeSyncPendingCode },
        })
      }
      return action === "save"
        ? (await saveRoom(room, "request", true))!
        : await checkpointRoom(room, request.user)
    })
  })

  const websocketHandler = defineWebSocketHandler(async (event) => {
    const request = await requestContext(event)
    if (!(await request.access("read"))) throw refusal("authorize", new HTTPError({ status: request.user ? 403 : 401 }))
    if (request.searchParams.get("notices") === "1" && (request.resolved || request.workspaceEvents || request.requests)) {
      throw refusal("room", new HTTPError({ status: 400, message: "Notice subscriptions require a presence room without requests." }))
    }
    const writable = !request.workspaceEvents && !!request.resolved && await request.access("write")
    const identity: RealtimeIdentity | undefined = request.user ? createRealtimeIdentity({ ...request.user }) : undefined
    const room = await refusing<Room>("room", () => request.workspaceEvents
      ? getEventsRoom(JSON.stringify([request.definitionName, { workspaceEvents: true }]), true, undefined)
      : request.resolved
        ? getDocumentRoom(request.definitionName, request.documentId, request.resolved, resolveRealtimeRoomSql(event))
        : getEventsRoom(realtimeRoomKey(request.definitionName, request.documentId, request.scope), false, resolveRealtimeRoomSql(event)))
    if (room.peers.size === 0 && memoryRoomKeys.has(room.key)) inactiveMemoryRoomKeys.add(room.key)
    const fields = request.fields

    function publishClaim(client: number) {
      const claim = encoding.createEncoder()
      encoding.writeVarUint(claim, client)
      publish(room, "claim", encoding.toUint8Array(claim))
    }

    function closePeer(peer: WebSocketPeer, code: number, reason: string) {
      if (closingPeers.has(peer)) return
      closingPeers.add(peer)
      peer.close(code, reason)
      logRealtime("warn", reason, { ...fields, closed: code }, undefined, { console: false })
    }
    const clientEpoch = request.searchParams.get("epoch")
    const otherEditor = room.kind === "document" && request.searchParams.get("editor") !== (room.editor.version ?? null)
    const clientId = request.searchParams.get("clientId")
    const awarenessClient = clientId !== null && /^\d+$/.test(clientId) && Number.isSafeInteger(Number(clientId)) ? Number(clientId) : undefined

    function broadcastAwareness(peer: WebSocketPeer, clients: readonly number[]) {
      const known = knownAwarenessClients(room.awareness, clients)
      if (!known.length) return
      const update = awarenessProtocol.encodeAwarenessUpdate(room.awareness, known)
      peer.publish(room.channel, encodeAwareness(update))
      publish(room, "awareness", update)
    }

    function sendCurrentAwareness(peer: WebSocketPeer) {
      const clients = [...room.awareness.getStates().keys()]
      if (clients.length) peer.send(encodeAwarenessState(room.awareness, clients))
    }

    function leave(peer: WebSocketPeer) {
      disconnectPeer(peer)
      if (terminalPeers.has(peer)) clearHeldUpdates(peer)
      else applyHeldUpdates(peer)
      if (!room.peers.delete(peer)) return
      const pendingAwareness = peerPendingAwareness.get(peer)
      if (pendingAwareness) clearTimeout(pendingAwareness.timer)
      peerPendingAwareness.delete(peer)
      const clients = room.awarenessOwners.release(peer)
      if (clients.length) {
        awarenessProtocol.removeAwarenessStates(room.awareness, clients, peer)
        broadcastAwareness(peer, clients)
        if (room.awareness.meta.size > Math.max(64, room.awareness.getStates().size * 2) || (room.awareness.getStates().size === 0 && room.awareness.meta.size > 0)) {
          room.awareness = compactRealtimeAwareness(room.awareness)
          watchAwareness(room)
        }
      }
      peer.unsubscribe(room.channel)
      invalidatePeer(peer.id)
      notifyRoomChanged(room.key)
      if (room.kind === "document" && room.writers.delete(peer) && room.held) {
        if (room.writers.size === 0) releaseHold(room)
        else holdRoom(room)
        return
      }
      if (room.kind === "document" && room.peers.size === 0 && room.dirty && room.resolved.persistence) {
        saveInBackground(room, "leave")
        return
      }
      releaseRoom(room)
    }

    function applyDocumentMessage(peer: WebSocketPeer, data: Uint8Array) {
      if (room.kind !== "document") return
      try {
        const readOnly = room.guard.readOnly ? readOnlyDocumentRejection : !writable || otherEditor
        const response = applyRealtimeSyncMessage(data, room.document, peer, { readOnly })
        if (response) peer.send(response)
      }
      catch (error) {
        if (isWriteRejected(error) && otherEditor) return
        if (isWriteRejected(error)) closePeer(peer, realtimeForbiddenWriteCloseCode, error.message)
        else closePeer(peer, 4400, "Realtime document exceeds its 8 MiB room quota.")
      }
    }

    function refillUpdates(peer: WebSocketPeer) {
      const now = Date.now()
      const bucket = peerSyncUpdates.get(peer) ?? { at: now, tokens: syncUpdateBurst }
      bucket.tokens = Math.min(syncUpdateBurst, bucket.tokens + (now - bucket.at) * syncUpdatesPerSecond / 1_000)
      bucket.at = now
      peerSyncUpdates.set(peer, bucket)
      return bucket
    }

    function holdUpdate(peer: WebSocketPeer, update: Uint8Array, bucket: { tokens: number }) {
      const held = peerHeldUpdates.get(peer)
      const bytes = (held?.bytes ?? 0) + update.byteLength
      if (bytes > maxMessageBytes) {
        terminalPeers.add(peer)
        clearHeldUpdates(peer)
        closePeer(peer, 1013, "Realtime updates are arriving too quickly.")
        return
      }
      if (held) {
        held.updates.push(update)
        held.bytes = bytes
        return
      }
      const wait = Math.ceil((1 - bucket.tokens) * 1_000 / syncUpdatesPerSecond)
      peerHeldUpdates.set(peer, { bytes, timer: setTimeout(() => applyHeldUpdates(peer), wait), updates: [update] })
    }

    function applyHeldUpdates(peer: WebSocketPeer) {
      if (terminalPeers.has(peer)) {
        clearHeldUpdates(peer)
        return
      }
      const held = peerHeldUpdates.get(peer)
      if (!held) return
      peerHeldUpdates.delete(peer)
      clearTimeout(held.timer)
      const bucket = refillUpdates(peer)
      bucket.tokens = Math.max(0, bucket.tokens - 1)
      applyDocumentMessage(peer, encodeSyncUpdate(held.updates.length === 1 ? held.updates[0]! : Y.mergeUpdates(held.updates)))
    }

    function applyAwareness(peer: WebSocketPeer, input: Uint8Array) {
      let clients: number[]
      try {
        const { clients: applied, reclaimed } = room.awarenessOwners.applyLocal(room.awareness, peer, input, identity)
        if (reclaimed !== undefined) publishClaim(reclaimed)
        clients = applied
      }
      catch (error) {
        closePeer(peer, error instanceof AwarenessOwnershipConflict ? 4500 : 4400, "Invalid awareness update.")
        return
      }
      broadcastAwareness(peer, clients)
    }

    return {
      upgrade(upgradeRequest) {
        upgradeRooms.set(upgradeRequest, room.key)
        pendingDurableSocketTags().set(
          upgradeRequest,
          durableTagsForRoom(room.key, request.scope !== undefined ? { definitionName: request.definitionName, documentId: request.documentId } : undefined),
        )
      },
      open(peer) {
        const upgradeRoom = upgradeRooms.get(peer.request)
        upgradeRooms.delete(peer.request)
        if (upgradeRoom !== undefined && upgradeRoom !== room.key) {
          pendingDurableSocketTags().delete(peer.request)
          peer.close(1013, "The realtime room changed. Connect again.")
          releaseRoom(room)
          return
        }
        if (openRooms.get(room.key) !== room) {
          peer.close(1013, "The realtime room closed. Connect again.")
          return
        }
        if (room.kind === "document") {
          if (clientEpoch && clientEpoch !== room.epoch) {
            peer.send(encodeRealtimeControl({ type: "reset", epoch: room.epoch, reason: "stale" }))
            peer.close(realtimeResetCloseCode, "The realtime document was re-seeded.")
            releaseRoom(room)
            return
          }
          if (request.user) room.peerUsers.set(peer, request.user)
        }
        room.peers.add(peer)
        inactiveMemoryRoomKeys.delete(room.key)
        peerSeen.set(peer.id, Date.now())
        peer.subscribe(room.channel)
        if (pendingDurableSocketTags().delete(peer.request)) invalidateSocketScan()
        invalidatePeer(peer.id)
        notifyRoomChanged(room.key)
        if (awarenessClient !== undefined && room.awarenessOwners.claim(room.awareness, peer, awarenessClient, identity)) {
          publishClaim(awarenessClient)
        }
        if (room.kind === "document") {
          const reason: RealtimeReadOnlyReason | undefined = room.guard.readOnly ? "document" : !writable ? "access" : otherEditor ? "version" : undefined
          peer.send(encodeRealtimeControl(reason
            ? { type: "session", access: "read", epoch: room.epoch, reason }
            : { type: "session", access: "write", epoch: room.epoch }))
          if (!reason) {
            room.writers.add(peer)
            holdRoom(room)
          }
        }
        peer.send(encodeSyncStep1(room.document))
        sendCurrentAwareness(peer)
      },
      message(peer, message: WebSocketMessage) {
        peerSeen.set(peer.id, Date.now())
        const data = message.uint8Array()
        if (data[0] === messageRealtimeRequest) {
          if (data.byteLength <= maxMessageBytes) settleRequest(peer, data)
          return
        }
        if (!room.peers.has(peer) || closingPeers.has(peer)) return
        if (data.byteLength === keepalivePing.byteLength && data.every((byte, index) => byte === keepalivePing[index])) {
          peer.send(realtimeKeepalivePong)
          return
        }
        if (data.byteLength > maxMessageBytes) {
          closePeer(peer, 4400, "Realtime message exceeds 1 MiB.")
          return
        }
        const decoder = decoding.createDecoder(data)
        let messageType: number
        try {
          messageType = decoding.readVarUint(decoder)
        }
        catch {
          closePeer(peer, 4400, "Invalid realtime message.")
          return
        }
        if (messageType === messageWorkspaceChange) {
          if (room.kind !== "events" || !room.workspace) {
            closePeer(peer, 4400, "Workspace changes require the workspace room.")
            return
          }
          let change
          try {
            change = decodeWorkspaceChangePayload(decoder)
          }
          catch {
            closePeer(peer, 4400, "Invalid workspace change.")
            return
          }
          if (!change) {
            closePeer(peer, 4400, "Invalid workspace change.")
            return
          }
          const now = Date.now()
          let quota = peerWorkspaceChanges.get(peer)
          if (!quota || now - quota.startedAt >= workspaceChangeWindowMs) {
            quota = { count: 0, startedAt: now }
            peerWorkspaceChanges.set(peer, quota)
          }
          quota.count++
          if (quota.count > workspaceChangeLimit) {
            closePeer(peer, 4429, "Workspace change rate limit exceeded.")
            return
          }
          const frame = encodeWorkspaceChange(change)
          peer.publish(room.channel, frame)
          publish(room, "frame", frame)
          return
        }
        if (messageType === messageQueryAwareness) {
          const now = Date.now()
          const previous = peerAwarenessQueryAt.get(peer)
          if (previous !== undefined && now - previous < awarenessQueryIntervalMs) return
          peerAwarenessQueryAt.set(peer, now)
          sendCurrentAwareness(peer)
          return
        }
        if (messageType === messageAwareness) {
          if (!request.awareness) return
          let update: Uint8Array
          try {
            update = decoding.readVarUint8Array(decoder)
          }
          catch {
            closePeer(peer, 4400, "Invalid awareness update.")
            return
          }
          const now = Date.now()
          const previous = peerAwarenessUpdateAt.get(peer)
          if (previous !== undefined && now - previous < awarenessUpdateIntervalMs) {
            const pending = peerPendingAwareness.get(peer)
            if (pending) pending.update = update
            else {
              const next = {
                timer: setTimeout(() => {
                  peerPendingAwareness.delete(peer)
                  peerAwarenessUpdateAt.set(peer, Date.now())
                  if (room.peers.has(peer)) applyAwareness(peer, next.update)
                }, awarenessUpdateIntervalMs - (now - previous)),
                update,
              }
              peerPendingAwareness.set(peer, next)
            }
            return
          }
          peerAwarenessUpdateAt.set(peer, now)
          applyAwareness(peer, update)
          return
        }
        if (messageType !== messageSync) return
        try {
          const syncType = decoding.readVarUint(decoder)
          if (room.kind === "events") {
            if (syncType === syncProtocol.messageYjsSyncStep1) {
              const response = applyRealtimeSyncMessage(data, room.document, peer)
              if (response) peer.send(response)
            }
            else if (syncType !== syncProtocol.messageYjsSyncStep2) {
              closePeer(peer, 4400, room.workspace ? "Document updates cannot use the workspace room." : "This Realtime Definition has no document.")
            }
            return
          }
          const initialSyncStep2 = syncType === syncProtocol.messageYjsSyncStep2 && !peerInitialSyncStep2.has(peer)
          if (initialSyncStep2) peerInitialSyncStep2.add(peer)
          else if (syncType === syncProtocol.messageYjsSyncStep2 || syncType === syncProtocol.messageYjsUpdate) {
            const bucket = refillUpdates(peer)
            if (peerHeldUpdates.has(peer) || bucket.tokens < 1) {
              holdUpdate(peer, decoding.readVarUint8Array(decoder), bucket)
              return
            }
            bucket.tokens--
          }
          applyDocumentMessage(peer, data)
        }
        catch {
          closePeer(peer, 4400, "Invalid realtime message.")
        }
      },
      close(peer) {
        leave(peer)
      },
      error(peer, error) {
        logRealtime("error", "A Realtime connection failed.", { ...fields, failed: "peer" }, error, { console: false })
        leave(peer)
      },
    }
  })

  const handler = defineEventHandler(async (event) => {
    const forwarded = await forwardToCloudflareDurableObject(event)
    if (forwarded) return forwarded
    const sql = resolveRealtimeRoomSql(event)
    const internalRefresh = event.req.headers.has(internalRefreshHeader)
    const internalRequest = event.req.headers.has(internalRequestHeader)
    if (sql && (internalRefresh || internalRequest)) {
      redactRealtimePath(event)
      if (!isInternalRoomCall(event.req)) return new Response(null, { status: 403 })
      const { definitionName, documentId, searchParams } = parseRoomPath(event.req.url)
      if (internalRefresh) return { reseeded: await refreshOpenRoom(definitionName, documentId) }
      const input: unknown = await event.req.json().catch(() => undefined)
      const field = (name: string) => isRecord(input) && name in input ? input[name] : undefined
      const timeout = field("timeout")
      const wait = field("wait")
      const user = field("user")
      const singleUser = typeof user === "string" || user === null ? user : undefined
      const context = resolveCloudflare(event)?.context
      const durable = isDurableSockets(context) ? context : undefined
      const recipient = () => singleUser !== undefined ? singleUser : user === undefined ? undefined : Array.isArray(user) && user.every(value => typeof value === "string" || value === null) ? user : []
      if (searchParams.has("notice")) {
        return { ok: true, delivered: await notifyRoom(definitionName, documentId, field("body"), recipient(), durable) }
      }
      if (searchParams.has("close")) {
        return { closed: await closeRoom(definitionName, documentId, recipient(), durable) }
      }
      if (searchParams.has("connectedUsers")) {
        return { users: connections.users(definitionName, documentId, singleUser, durable) }
      }
      if (searchParams.has("connections")) {
        return { connections: await connections.count(definitionName, documentId, singleUser, durable) }
      }
      if (searchParams.has("people")) {
        return { people: await roomPeople(definitionName, documentId, singleUser) }
      }
      return toDurableRequestReply(await requestRoom(definitionName, documentId, field("body"), {
        timeout: typeof timeout === "number" && timeout > 0 ? timeout : defaultRequestTimeout,
        wait: typeof wait === "number" && wait >= 0 ? wait : defaultRequestWait,
        ...(singleUser !== undefined ? { user: singleUser } : {}),
      }, durable))
    }
    if (event.req.method === "GET" && isBareRequest(event.req)) {
      redactRealtimePath(event)
      return restoredPeerHandler(event)
    }
    if (event.req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      try {
        return await httpHandler(event)
      }
      catch (error) {
        logRefusal(event, error, false)
        throw error
      }
    }
    try {
      return await websocketHandler(event)
    }
    catch (error) {
      logRefusal(event, error, true)
      return refuseUpgrade(event.req, error instanceof HTTPError ? error.status : 500)
    }
  })
  // SAFETY: H3 attaches a Fetch-compatible method to every defined event handler.
  return handler as RealtimeHandler
}

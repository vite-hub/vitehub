import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import type { RealtimeReadOnlyReason, RealtimeResetReason, RealtimeWorkspaceChange } from "./types.ts"

export const messageWorkspaceChange = 4
/** Server-to-client JSON control frame: the room session on open, or a reset before closing. */
export const messageRealtimeControl = 5
export const messageAwareness = 1
/**
 * A JSON request from the server to the one browser in a room, that browser's answer, or a notice from the server to
 * every browser in a room. Requests go only to rooms of a presence Definition with `requests: true`; notices go to rooms
 * of any Definition. `kind` tells which one it is.
 */
export const messageRealtimeRequest = 6
export const messageQueryAwareness = 3
export const workspaceRoomId = "@workspace"
export const workspaceChangeLimit = 100
export const workspaceChangeWindowMs = 1_000
/**
 * Text frames that keep an idle socket open. The client sends the ping, and the server answers with the pong. On
 * Cloudflare the Durable Object answers it without waking.
 */
export const realtimeKeepalivePing = "ping"
export const realtimeKeepalivePong = "pong"
export const maxAwarenessClients = 1024
export const realtimeSyncPendingCode = "REALTIME_SYNC_PENDING"
export const realtimeSourceChangedCode = "REALTIME_SOURCE_CHANGED"
/** A save or checkpoint asked a room whose codec cannot edit the stored document without loss. */
export const realtimeReadOnlyCode = "REALTIME_READ_ONLY"
/** A save found that the room body does not fit the editor schema, so writing it would lose content. */
export const realtimeInvalidDocumentCode = "REALTIME_INVALID_DOCUMENT"
/** Close code sent after a reset control frame. The client must drop its Y.Doc. */
export const realtimeResetCloseCode = 4409
/** Close code for updates a peer may not write: read-only access or the server-written status. */
export const realtimeForbiddenWriteCloseCode = 4403
/** Close code for a socket that the server closed with `room.close()`, such as after the person's access ended. */
export const realtimeRoomClosedCode = 4401

export function isRetryableRealtimeRequestCode(value: unknown): boolean {
  return value === realtimeSyncPendingCode
}

export type RealtimeControlMessage =
  | { type: "session", access: "read" | "write", epoch: string, reason?: RealtimeReadOnlyReason }
  | { type: "reset", epoch: string, reason: RealtimeResetReason }

export function encodeRealtimeControl(message: RealtimeControlMessage): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageRealtimeControl)
  encoding.writeVarString(encoder, JSON.stringify(message))
  return encoding.toUint8Array(encoder)
}

export function decodeRealtimeControlPayload(decoder: decoding.Decoder): RealtimeControlMessage | undefined {
  try {
    const value: unknown = JSON.parse(decoding.readVarString(decoder))
    if (!value || typeof value !== "object" || !("epoch" in value) || !("type" in value)) return
    if (typeof value.epoch !== "string" || !value.epoch) return
    if (value.type === "session" && "access" in value && (value.access === "read" || value.access === "write")) {
      if (value.access === "read" && "reason" in value && (value.reason === "access" || value.reason === "document" || value.reason === "version")) {
        return { type: "session", access: value.access, epoch: value.epoch, reason: value.reason }
      }
      return { type: "session", access: value.access, epoch: value.epoch }
    }
    if (value.type === "reset" && "reason" in value && (value.reason === "source-changed" || value.reason === "stale")) {
      return { type: "reset", epoch: value.epoch, reason: value.reason }
    }
  }
  catch {
    // Malformed control frames return undefined and are ignored by the caller.
  }
}

function validPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096 || value.includes("\0")) return false
  if (value.startsWith("/") || value.endsWith("/") || value.includes("\\") || value.includes("//") || /^[a-z]:/i.test(value)) return false
  return value.split("/").every((part, index) => {
    const withoutStream = part.toLowerCase().split(":", 1)[0]!
    if (/^(?:\.(?: +[. ]*)?|\.\.(?: +[. ]*)?)$/.test(withoutStream)) return false
    const normalized = withoutStream.replace(/[ .]+$/, "")
    if (normalized === ".git" || /^git~\d+$/.test(normalized)) return false
    if (index === 0 && (normalized === ".vitehub" || /^vitehu~\d+$/.test(normalized))) return false
    return true
  })
}

export function decodeWorkspaceChangePayload(decoder: decoding.Decoder): RealtimeWorkspaceChange | undefined {
  try {
    const value = JSON.parse(decoding.readVarString(decoder)) as Record<string, unknown>
    if ((value.operation === "create" || value.operation === "delete" || value.operation === "update") && validPath(value.path)) {
      return { operation: value.operation, path: value.path }
    }
    if (value.operation === "move" && validPath(value.from) && validPath(value.to)) {
      return { operation: value.operation, from: value.from, to: value.to }
    }
  }
  catch {
    // Malformed workspace change frames return undefined and are ignored.
  }
}

export function decodeWorkspaceChange(message: Uint8Array): RealtimeWorkspaceChange | undefined {
  const decoder = decoding.createDecoder(message)
  if (decoding.readVarUint(decoder) !== messageWorkspaceChange) return
  return decodeWorkspaceChangePayload(decoder)
}

export function encodeWorkspaceChange(change: RealtimeWorkspaceChange): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageWorkspaceChange)
  encoding.writeVarString(encoder, JSON.stringify(change))
  return encoding.toUint8Array(encoder)
}

export type RealtimeRequestFrame =
  | { kind: "notice", body: unknown }
  | { kind: "request", id: string, body: unknown }
  | { kind: "answer", id: string, ok: true, body: unknown }
  | { kind: "answer", id: string, ok: false, why: string }

export function encodeRealtimeRequestFrame(frame: RealtimeRequestFrame): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageRealtimeRequest)
  encoding.writeVarString(encoder, JSON.stringify(frame))
  return encoding.toUint8Array(encoder)
}

/** Reads a request frame after its message type, or `undefined` when it is not one. */
export function decodeRealtimeRequestFramePayload(decoder: decoding.Decoder): RealtimeRequestFrame | undefined {
  try {
    const value: unknown = JSON.parse(decoding.readVarString(decoder))
    if (value && typeof value === "object" && "kind" in value && value.kind === "notice") return { kind: "notice", body: "body" in value ? value.body : undefined }
    if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" || !value.id || value.id.length > 128) return
    if (!("kind" in value)) return
    if (value.kind === "request") return { kind: "request", id: value.id, body: "body" in value ? value.body : undefined }
    if (value.kind !== "answer" || !("ok" in value)) return
    if (value.ok === true) return { kind: "answer", id: value.id, ok: true, body: "body" in value ? value.body : undefined }
    if (value.ok === false && "why" in value && typeof value.why === "string") return { kind: "answer", id: value.id, ok: false, why: value.why }
  }
  catch {
    // Malformed request frames return undefined and are ignored.
  }
}

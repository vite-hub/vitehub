/** Start a session for an approved MCP tool call. The session that it was written in can end while it waits for a decision. */
import { isRecord } from "@vite-hub/internal/object"

import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import { replyTo } from "./tool-response.ts"

const SESSION = "mcp-session-id"
const VERSION = "mcp-protocol-version"
const ID = "vitehub-session"

interface SavedRequest {
  headers?: Record<string, string>
  tool?: string
}
type Send = (init: { body: string, headers: Record<string, string> }) => Promise<Response | undefined>

/** The saved headers with a session that is open now. Only a tool call that was written in a session needs one. */
export async function liveMcpHeaders(saved: SavedRequest, send: Send): Promise<Record<string, string> | undefined> {
  const headers = new Headers(saved.headers)
  if (!saved.tool || !headers.has(SESSION)) return saved.headers
  headers.delete(SESSION)
  headers.delete("content-length")
  const protocolVersion = headers.get(VERSION) ?? "2025-06-18"
  const params = { capabilities: {}, clientInfo: { name: "ViteHub Connections", version: "1" }, protocolVersion }
  const response = await send({ body: JSON.stringify({ jsonrpc: "2.0", id: ID, method: "initialize", params }), headers: Object.fromEntries(headers) })
  const reply = response && await replyTo(ID, response).catch(() => undefined)
  if (!isRecord(reply) || !isRecord(reply.result)) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "session" })
  const session = response?.headers.get(SESSION)
  if (session) headers.set(SESSION, session)
  if (typeof reply.result.protocolVersion === "string") headers.set(VERSION, reply.result.protocolVersion)
  const live = Object.fromEntries(headers)
  await (await send({ body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), headers: live }))?.body?.cancel()
  return live
}

import "#vitehub/console/app"
import { consoleBodySha256 } from "@vite-hub/internal/console-signature"
import { assertOperationConfirmation, assertOperationConfirmed, assertOperationProject, isPromptFreeMcpWrite, operationAccessAllows, operationCall, operationConfirmationHeader, operationRootHeader, operationRpcBase, operationSection, operationSurfaceHeader, projectRootHash } from "@vite-hub/internal/operations"
import { isRecord } from "@vite-hub/internal/object"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { createHttpHandler } from "@vite-hub/internal/operation-rpc"

import { consoleRpcHeader } from "../rpc.ts"
import { readConsoleOperationUser, withConsoleAccess, type ConsoleAccess } from "./access.ts"
import { consoleOperationRegistry } from "./operation-contributions.ts"
import { installedConsoleProjectRoot } from "./project-root.ts"
import { consoleDevelopmentContext } from "./development.ts"
import { consoleDiagnostic } from "../diagnostics.ts"
import { consoleHttpError } from "./http-error.ts"
import { consoleErrorResult, consoleRequestError, consoleRoute } from "./request.ts"

import type { ConsoleRoute } from "./request.ts"
import type { AnyOperation, OperationApp, OperationCaller, OperationUser } from "@vite-hub/internal/operations"
import type { Result } from "@vite-hub/internal/operations"

const maximumConsoleRpcRequestBytes = 64 * 1_024
const compressionThresholdBytes = 1_024
const rpcTextEncoder = new TextEncoder()

const responseHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
}

interface ConsoleRpcContext {
  access: ConsoleAccess
  cloudflare?: boolean
  env?: Record<string, unknown>
  event?: unknown
  waitUntil?: (task: Promise<unknown>) => void
}

function consoleRpcRefusal(operation: string, error: unknown): { result: Result, status: number } {
  const { code, message: why, fix, docs, details, status } = consoleErrorResult(error)
  return { result: { changed: "no", durationMs: 0, failure: { code, why, ...(fix ? { fix } : {}), ...(docs ? { docs } : {}), ...(details ? { details } : {}), status }, ok: false, operation }, status }
}

export { consoleOperationRegistry }

/** The Console section of each RPC operation, for inspection and tests. `false` marks an operation that every Console user may call. */
export function consoleRpcOperationSection(name: string, input: unknown = {}): string | false | undefined {
  const operation = consoleOperationRegistry().get(name)
  return operation ? operationSection(operation, input) : undefined
}

function isSameOriginRequest(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin")
  const site = request.headers.get("sec-fetch-site")
  if (origin === "null" || site === "cross-site" || site === "same-site") return false
  if (site === "same-origin") return true
  if (origin !== null) return origin === url.origin
  return request.headers.get(consoleRpcHeader) === "1"
}

async function assertConsoleConfirmation(operation: AnyOperation, rawInput: unknown, request: Request, access: ConsoleAccess): Promise<void> {
  const parsed = await operation.input["~standard"].validate(rawInput)
  if (parsed.issues) return
  const call = operationCall(operation, parsed.value)
  const writes = call.kind !== "read" && !call.readOnly
  if (!operationAccessAllows(access, operationSection(operation, parsed.value), call) || (access.readOnly && writes)) return
  assertOperationConfirmation(request, call)
  if (access.surface) assertOperationConfirmed(call, access.confirmed === true)
  if (access.surface === "mcp" && call.kind === "write" && writes && !isPromptFreeMcpWrite(operation.name) && access.confirmed !== true) {
    throw consoleHttpError(409, Object.assign(consoleDiagnostic("CONSOLE_CONFLICT", `${operation.name} requires signed confirmation on the MCP surface.`), {
      fix: "Ask the user to approve the change, then call run_destructive_operation with confirm: true.",
    }))
  }
}

function consoleOperationSurface(access: ConsoleAccess, request: Request): { caller: OperationCaller, surface: NonNullable<OperationApp["surface"]> } {
  const surface = access.surface ?? access.via ?? (request.headers.get(operationSurfaceHeader) === "cli" ? "cli" : "console")
  return { caller: surface === "mcp" ? "mcp" : surface === "console" ? "ui" : "http", surface }
}

async function checkedRequest(request: Request, operation: AnyOperation | undefined, caller: OperationCaller, access: ConsoleAccess): Promise<Request> {
  const bodySha256 = access.signature?.bodySha256
  const confirms = operation !== undefined && operation.exclude?.[caller] === undefined && (access.surface !== undefined || request.headers.get(operationConfirmationHeader) === "required")
  const check = async (bytes: Uint8Array<ArrayBuffer>) => {
    if (bodySha256 && await consoleBodySha256(bytes) !== bodySha256) throw consoleRequestError(401, "The request body is not the body that was signed.", "CONSOLE_SIGNATURE_BODY")
    let input: unknown
    try {
      input = bytes.byteLength ? JSON.parse(new TextDecoder().decode(bytes)) : {}
    }
    catch {
      return
    }
    if (Array.isArray(input)) throw consoleRequestError(400, "Invalid Console input.")
    if (confirms) await assertConsoleConfirmation(operation, input, request, access)
  }
  if (!request.body) {
    await check(new Uint8Array())
    return request
  }
  const chunks: Uint8Array[] = []
  const body = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      chunks.push(chunk)
      controller.enqueue(chunk)
    },
    async flush() {
      const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0))
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      await check(bytes)
    },
  }))
  // `new Request(request)` throws on the request object of the Node server, which is not a native Request.
  return new Request(request.url, { body, duplex: "half", headers: request.headers, method: request.method, signal: request.signal })
}

async function answerConsoleRpc(request: Request, context: ConsoleRpcContext): Promise<{ result: Result, status: number }> {
  const { access } = context
  const url = new URL(request.url)
  if (access.mode !== "token" && !isSameOriginRequest(request, url)) throw consoleRequestError(403, "Cross-origin Console requests are not allowed.", "CONSOLE_ORIGIN_REJECTED")
  assertOperationProject(request, installedConsoleProjectRoot())
  const base = operationRpcBase(url.pathname)
  if (!base) throw consoleRequestError(404, "Console RPC endpoint not found.")
  if (request.method !== "POST") throw consoleRequestError(405, "Method not allowed")
  const registry = consoleOperationRegistry()
  const operation = registry.get(url.pathname.slice(base.length + 1))
  const { caller, surface } = consoleOperationSurface(access, request)
  const origin = request.headers.get("origin")
  const handler = createHttpHandler(registry, {
    base,
    caller: () => caller,
    async context() {
      const user = operation?.user === false ? undefined : await readConsoleOperationUser(access)
      const app: OperationApp = {
        access,
        ...consoleDevelopmentContext(),
        request,
        surface,
        // SAFETY: A Console user from the Auth adapter has the id that the operation user needs.
        user: user ? user as OperationUser : null,
        ...(context.env ? { env: context.env } : {}),
        ...(context.event ? { event: context.event } : {}),
        ...(context.waitUntil ? { waitUntil: context.waitUntil } : {}),
      }
      return { app, readOnly: access.readOnly === true }
    },
    maxBytes: maximumConsoleRpcRequestBytes,
    ...(origin ? { origins: [origin] } : {}),
  })
  const response = await handler.fetch(await checkedRequest(request, operation, caller, access))
  // SAFETY: The whocalls HTTP handler answers every POST with a Result.
  return { result: await response.json() as Result, status: response.status }
}

function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false
  if (header.trim() === "*") return true
  const target = etag.replace(/^W\//, "")
  return header.match(/(?:W\/)?"[^"]*"/g)?.some(tag => tag.replace(/^W\//, "") === target) ?? false
}

async function weakEtag(text: string): Promise<string> {
  const bytes = rpcTextEncoder.encode(text)
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes))
    let hex = ""
    for (let index = 0; index < 16; index++) hex += digest[index]!.toString(16).padStart(2, "0")
    return `W/"${hex}"`
  }
  return `W/"${projectRootHash(text)}"`
}

function preferredResponseEncoding(header: string | null | undefined): "br" | "gzip" | undefined {
  if (!header) return undefined
  let brotli = -1
  let gzip = -1
  for (const part of header.split(",")) {
    const [rawName, ...params] = part.trim().toLowerCase().split(";")
    const name = rawName?.trim()
    if (name !== "br" && name !== "gzip") continue
    let quality = 1
    for (const param of params) {
      const [key, value] = param.trim().split("=")
      if (key === "q" && value !== undefined) {
        const parsed = Number(value)
        if (Number.isFinite(parsed)) quality = parsed
      }
    }
    if (quality <= 0) continue
    if (name === "br" && quality > brotli) brotli = quality
    if (name === "gzip" && quality > gzip) gzip = quality
  }
  if (brotli >= gzip && brotli > 0) return "br"
  if (gzip > 0) return "gzip"
  return undefined
}

function compressResponseBytes(bytes: Uint8Array, acceptEncoding: string | null): { body: Uint8Array<ArrayBuffer>, encoding: "br" | "gzip" } | undefined {
  if (bytes.byteLength <= compressionThresholdBytes) return undefined
  const preferred = preferredResponseEncoding(acceptEncoding)
  if (!preferred) return undefined
  const zlib = globalThis.process?.getBuiltinModule?.("node:zlib")
  if (preferred === "br" && zlib?.brotliCompressSync) {
    const quality = zlib.constants?.BROTLI_PARAM_QUALITY
    const compressed = quality === undefined
      ? zlib.brotliCompressSync(bytes)
      : zlib.brotliCompressSync(bytes, { params: { [quality]: 4 } })
    if (compressed.byteLength < bytes.byteLength) return { body: new Uint8Array(compressed), encoding: "br" }
    return undefined
  }
  const gzipAccepted = preferred === "gzip" || preferredResponseEncoding(acceptEncoding?.replace(/\bbr\b/gi, "")) === "gzip"
  if (!gzipAccepted) return undefined
  if (zlib?.gzipSync) {
    const compressed = zlib.gzipSync(bytes, { level: 6 })
    if (compressed.byteLength < bytes.byteLength) return { body: new Uint8Array(compressed), encoding: "gzip" }
    return undefined
  }
  return undefined
}

function appendVary(headers: Headers, value: string): void {
  const existing = headers.get("vary")
  if (!existing) {
    headers.set("vary", value)
    return
  }
  const tokens = existing.split(",").map(token => token.trim().toLowerCase())
  if (!tokens.includes(value.toLowerCase())) headers.set("vary", `${existing}, ${value}`)
}

/**
 * Answer one operation call from one checked request with the whocalls HTTP adapter, so any host instance can serve any
 * call. The origin, project root and signature gates run first. A read answer gets an ETag of its output.
 */
export async function handleConsoleRpcRequest(request: Request, context: ConsoleRpcContext): Promise<Response> {
  let answer: { result: Result, status: number }
  try {
    answer = await answerConsoleRpc(request, context)
  }
  catch (error) {
    const { pathname } = new URL(request.url)
    const base = operationRpcBase(pathname)
    answer = consoleRpcRefusal(base ? pathname.slice(base.length + 1) : "", error)
  }
  const { result, status } = answer
  const root = context.access.mode === "local" ? installedConsoleProjectRoot() : undefined
  const headers = new Headers(responseHeaders)
  if (root) headers.set(operationRootHeader, projectRootHash(root))
  if (result.ok && result.changed === "no" && status === 200) {
    const etag = await weakEtag(result.output === undefined ? "" : JSON.stringify(result.output))
    headers.set("etag", etag)
    if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { headers, status: 304 })
    }
  }
  const rawBytes = rpcTextEncoder.encode(JSON.stringify(result))
  const compressed = context.cloudflare ? undefined : compressResponseBytes(rawBytes, request.headers.get("accept-encoding"))
  headers.set("content-type", "application/json")
  if (compressed) {
    headers.set("content-encoding", compressed.encoding)
    appendVary(headers, "Accept-Encoding")
    return new Response(compressed.body, { headers, status })
  }
  return new Response(rawBytes, { headers, status })
}

const guardedRpc = withConsoleAccess((event, access) => {
  const { req, runtime, waitUntil } = getStandardContext(event)
  return handleConsoleRpcRequest(req, { access, cloudflare: Boolean(runtime?.cloudflare), env: runtime?.cloudflare?.env, event, waitUntil })
}, { anySection: true })

const gatedRoute = consoleRoute(guardedRpc)

/** The access and signature gates answer flat diagnostics, as on every Console route. An operation caller reads a `Result`. */
async function rejectionResult(request: Request, response: Response): Promise<Response> {
  if (response.ok || !response.headers.get("content-type")?.includes("json")) return response
  const body: unknown = await response.clone().json().catch(() => undefined)
  if (!isRecord(body) || typeof body.code !== "string" || typeof body.message !== "string") return response
  const { code, docs, fix, message: why } = body
  const { pathname } = new URL(request.url)
  const base = operationRpcBase(pathname)
  const result: Result = {
    changed: "no",
    durationMs: 0,
    failure: { code, why, ...(typeof fix === "string" ? { fix } : {}), ...(typeof docs === "string" ? { docs } : {}), status: response.status },
    ok: false,
    operation: base ? pathname.slice(base.length + 1) : "",
  }
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  return Response.json(result, { headers, status: response.status })
}

/** `<base>/_vitehub/rpc/<operation>`: one Console operation for each signed `POST`. Each operation checks its own section. */
const consoleRpcRoute: ConsoleRoute = {
  fetch: async request => await rejectionResult(request, await gatedRoute.fetch(request)),
}

export default consoleRpcRoute

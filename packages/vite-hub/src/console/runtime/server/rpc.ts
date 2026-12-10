import "#vitehub/console/app"
import { consoleBodySha256 } from "@vite-hub/internal/console-signature"
import { answerOperationRpc, operationRpcRefusal, readOperationRpcCall } from "@vite-hub/internal/operation-rpc"
import { assertOperationConfirmation, assertOperationConfirmed, assertOperationProject, isPromptFreeMcpWrite, operationAccessAllows, operationAccessDenial, operationCall, operationRootHeader, operationSection, operationSurfaceHeader, parseOperationInput, projectRootHash } from "@vite-hub/internal/operations"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import * as v from "valibot"

import { consoleRpcHeader } from "../rpc.ts"
import { consoleAccessAllows, readConsoleOperationUser, withConsoleAccess, type ConsoleAccess } from "./access.ts"
import { isConsoleRpcPath } from "./console-signature.ts"
import { consoleFeatureFix } from "./feature-operations.ts"
import { consoleOperationRegistry, isHeldBackConsoleOperation } from "./operation-contributions.ts"
import { installedConsoleProjectRoot } from "./project-root.ts"
import { consoleDevelopmentContext } from "./development.ts"
import { consoleDiagnostic } from "../diagnostics.ts"
import { consoleHttpError, type ConsoleHttpError } from "./http-error.ts"
import { consoleErrorResult, consoleRequestError, consoleRoute } from "./request.ts"

import type { ConsoleRoute } from "./request.ts"
import type { OperationRpcCall, OperationRpcReply } from "@vite-hub/internal/operation-rpc"
import type { AnyOperation, OperationCallKind, OperationContext, OperationFailure, OperationRegistry } from "@vite-hub/internal/operations"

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
  env?: Record<string, unknown>
  event?: unknown
  waitUntil?: (task: Promise<unknown>) => void
}

interface ConsoleOperationContext extends ConsoleRpcContext {
  onClassified?: (classification: OperationCallKind) => void
  response: { headers?: Headers, status?: number }
}

const operationTables = new WeakMap<OperationRegistry, Readonly<Record<string, AnyOperation>>>()

function consoleOperationTable(): Readonly<Record<string, AnyOperation>> {
  const registry = consoleOperationRegistry()
  let table = operationTables.get(registry)
  if (!table) {
    table = Object.fromEntries(registry.list().map(operation => [operation.name, operation]))
    operationTables.set(registry, table)
  }
  return table
}

function consoleRpcFailure(error: unknown): OperationFailure {
  const { ok: _ok, ...failure } = consoleErrorResult(error)
  return failure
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

function largeEnvelopePrefix(body: string): { maximumBytes: number, operation: string, prefix: string } | undefined {
  const prefix = /^[ \t\r\n]*\{[ \t\r\n]*"m"[ \t\r\n]*:[ \t\r\n]*("(?:[^"\\]|\\.)*")[ \t\r\n]*(?:,|(?=\}))/.exec(body)
  if (!prefix) return undefined
  const operation: unknown = JSON.parse(prefix[1]!)
  if (String(operation) !== operation) return undefined
  const maximumBytes = consoleOperationRegistry().get(operation)?.maxRequestBytes
  if (maximumBytes === undefined || maximumBytes <= maximumConsoleRpcRequestBytes) return undefined
  return { maximumBytes, operation, prefix: prefix[0] }
}

async function readConsoleEnvelope(request: Request, bodySha256?: string): Promise<unknown> {
  if (!request.body) throw consoleRequestError(400, "Request body is unavailable.")
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  const chunks: Uint8Array[] = []
  let body = ""
  let bytes = 0
  let maximumBytes = maximumConsoleRpcRequestBytes
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      if (bodySha256) chunks.push(chunk.value)
      const remaining = maximumBytes - bytes
      if (chunk.value.byteLength > remaining) {
        if (maximumBytes === maximumConsoleRpcRequestBytes) {
          body += decoder.decode(chunk.value.subarray(0, remaining), { stream: true })
          maximumBytes = largeEnvelopePrefix(body)?.maximumBytes ?? maximumBytes
        }
        if (bytes + chunk.value.byteLength > maximumBytes) {
          throw consoleRequestError(413, "Console request body exceeds the byte limit.")
        }
        body += decoder.decode(chunk.value.subarray(remaining), { stream: true })
      }
      else {
        body += decoder.decode(chunk.value, { stream: true })
      }
      bytes += chunk.value.byteLength
    }
    body += decoder.decode()
    if (bodySha256) {
      const all = new Uint8Array(bytes)
      let offset = 0
      for (const chunk of chunks) {
        all.set(chunk, offset)
        offset += chunk.byteLength
      }
      if (await consoleBodySha256(all) !== bodySha256) throw consoleRequestError(401, "The request body is not the body that was signed.", "CONSOLE_SIGNATURE_BODY")
    }
    const large = largeEnvelopePrefix(body)
    if (!large) return JSON.parse(body)
    const members = v.parse(v.record(v.string(), v.unknown()), JSON.parse(`{${body.slice(large.prefix.length)}`))
    if (Object.hasOwn(members, "m")) throw consoleRequestError(400, "Invalid Console request.")
    return { m: large.operation, ...members }
  }
  catch (error) {
    await reader.cancel()
    throw error
  }
  finally {
    reader.releaseLock()
  }
}

async function readConsoleCall(request: Request, access: ConsoleAccess): Promise<OperationRpcCall> {
  const url = new URL(request.url)
  if (access.mode !== "token" && !isSameOriginRequest(request, url)) throw consoleRequestError(403, "Cross-origin Console requests are not allowed.", "CONSOLE_ORIGIN_REJECTED")
  assertOperationProject(request, installedConsoleProjectRoot())
  if (!isConsoleRpcPath(url.pathname)) throw consoleRequestError(404, "Console RPC endpoint not found.")
  if (request.method !== "POST") throw consoleRequestError(405, "Method not allowed")
  let payload: unknown
  try {
    payload = await readConsoleEnvelope(request, access.signature?.bodySha256)
  }
  catch (error) {
    const status = Reflect.get(Object(error), "statusCode")
    if (status === 413 || status === 401) throw error
    throw consoleRequestError(400, "Malformed Console request.")
  }
  const call = readOperationRpcCall(payload)
  if (!call) throw consoleRequestError(400, "Invalid Console request.")
  return call
}

async function runConsoleOperation(operation: AnyOperation, rawInput: unknown, request: Request, context: ConsoleOperationContext): Promise<unknown> {
  if (Array.isArray(rawInput)) throw consoleRequestError(400, "Invalid Console input.")
  const mcp = context.access.surface === "mcp"
  if (mcp && operation.mcp === false) throw consoleRequestError(403, `${operation.name} is not open to MCP clients. Use it from the Console.`, "CONSOLE_ACCESS_DENIED")
  const input = await parseOperationInput(operation, rawInput)
  const section = operationSection(operation, input)
  if (section !== false && !consoleAccessAllows(context.access, section)) {
    const denial = operationAccessDenial(operation.name, section)
    throw consoleRequestError(403, `${denial.message} ${denial.fix}`, "CONSOLE_ACCESS_DENIED")
  }
  const classification = operationCall(operation, input)
  context.onClassified?.(classification)
  if (section !== false && !operationAccessAllows(context.access, section, classification)) {
    throw consoleRequestError(403, `This Console access to the "${section}" section is read-only, and ${operation.name} is a ${operation.kind} operation.`, "CONSOLE_ACCESS_DENIED")
  }
  if (context.access.readOnly && classification.kind !== "read" && !classification.readOnly) {
    throw consoleRequestError(403, `${operation.name} is a ${classification.kind} operation, and this caller may only read.`, "CONSOLE_ACCESS_DENIED")
  }
  assertOperationConfirmation(request, classification)
  if (context.access.surface) assertOperationConfirmed(classification, context.access.confirmed === true)
  if (context.access.surface === "mcp" && classification.kind === "write" && !classification.readOnly && !isPromptFreeMcpWrite(operation.name) && context.access.confirmed !== true) {
    throw consoleHttpError(409, Object.assign(consoleDiagnostic("CONSOLE_CONFLICT", `${operation.name} requires signed confirmation on the MCP surface.`), {
      fix: "Ask the user to approve the change, then call run_destructive_operation with confirm: true.",
    }))
  }
  const user = operation.user === false ? undefined : await readConsoleOperationUser(context.access)
  const operationContext: OperationContext = {
    access: context.access,
    ...consoleDevelopmentContext(),
    request,
    response: context.response,
    surface: context.access.surface ?? context.access.via ?? (request.headers.get(operationSurfaceHeader) === "cli" ? "cli" : "console"),
    // SAFETY: A Console user from the Auth adapter has the id that the operation user needs.
    user: user ? user as OperationContext["user"] : null,
    ...(context.env ? { env: context.env } : {}),
    ...(context.event ? { event: context.event } : {}),
    ...(context.waitUntil ? { waitUntil: context.waitUntil } : {}),
  }
  // SAFETY: The schema of the operation produced `input`.
  return (operation.run as (value: unknown, context: OperationContext) => unknown)(input, operationContext)
}

function unknownConsoleOperation(name: string): ConsoleHttpError {
  if (isHeldBackConsoleOperation(name)) {
    return consoleHttpError(404, Object.assign(consoleDiagnostic("CONSOLE_NOT_FOUND", `\`${name}\` runs app code, so the app has it only when \`console.invoke\` is on.`), { fix: "Set `console: { invoke: true }` in `vitehub()`, then build and deploy the app again." }))
  }
  const featureFix = consoleFeatureFix(name)
  if (featureFix) {
    return consoleHttpError(404, Object.assign(consoleDiagnostic("CONSOLE_FEATURE_DISABLED", `This app does not serve \`${name}\`, because its feature is off.`), { fix: `${featureFix} Then restart the dev server, or build and deploy the app again.` }))
  }
  return consoleHttpError(404, Object.assign(consoleDiagnostic("CONSOLE_NOT_FOUND", "Console operation not found."), { fix: "Use a Console or `vitehub` CLI of the same ViteHub version as the app." }))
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

async function compressResponseBytes(bytes: Uint8Array, acceptEncoding: string | null): Promise<{ body: Uint8Array<ArrayBuffer>, encoding: "br" | "gzip" } | undefined> {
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
  if (typeof CompressionStream === "function") {
    const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream("gzip"))
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer())
    if (compressed.byteLength < bytes.byteLength) return { body: compressed, encoding: "gzip" }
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
 * Answer one birpc call from one checked request, so any host instance can serve any call. The status is the status of
 * the failure, or the success status that the operation set, such as 202.
 */
export async function handleConsoleRpcRequest(request: Request, context: ConsoleRpcContext): Promise<Response> {
  const response: ConsoleOperationContext["response"] = {}
  let reply: OperationRpcReply
  let readOnly = false
  try {
    const call = await readConsoleCall(request, context.access)
    reply = await answerOperationRpc(call, {
      failure: consoleRpcFailure,
      operations: consoleOperationTable(),
      run: (operation, input) => runConsoleOperation(operation, input, request, {
        ...context,
        onClassified: (classification) => {
          readOnly = classification.kind === "read" || classification.readOnly === true
        },
        response,
      }),
      unknown: unknownConsoleOperation,
    })
  }
  catch (error) {
    reply = operationRpcRefusal(consoleRpcFailure(error))
  }
  const root = context.access.mode === "local" ? installedConsoleProjectRoot() : undefined
  const headers = new Headers(responseHeaders)
  response.headers?.forEach((value, name) => headers.set(name, value))
  if (root) headers.set(operationRootHeader, projectRootHash(root))
  const status = "e" in reply ? reply.e.status : response.status ?? 200
  if (readOnly && !("e" in reply) && status === 200) {
    const valueJson = reply.r === undefined ? "" : JSON.stringify(reply.r)
    const etag = headers.get("etag") ?? await weakEtag(valueJson)
    headers.set("etag", etag)
    if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { headers, status: 304 })
    }
  }
  const rawBytes = rpcTextEncoder.encode(JSON.stringify(reply))
  const compressed = await compressResponseBytes(rawBytes, request.headers.get("accept-encoding"))
  headers.set("content-type", "application/json")
  if (compressed) {
    headers.set("content-encoding", compressed.encoding)
    appendVary(headers, "Accept-Encoding")
    const init: ResponseInit = Object.assign({ headers, status }, { encodeBody: "manual" })
    return new Response(compressed.body, init)
  }
  return new Response(rawBytes, { headers, status })
}

const guardedRpc = withConsoleAccess((event, access) => {
  const { req, runtime, waitUntil } = getStandardContext(event)
  return handleConsoleRpcRequest(req, { access, env: runtime?.cloudflare?.env, event, waitUntil })
}, { anySection: true })

/** `<base>/_vitehub/rpc`: one Console operation for each signed `POST`. Each operation checks its own section. */
const consoleRpcRoute: ConsoleRoute = consoleRoute(guardedRpc)

export default consoleRpcRoute

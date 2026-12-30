import { supportsElicitation } from "h3-mcp-tools"
import { dispatchMcpTools } from "./mcp-catalog.ts"
import { internalErrorDiagnostics } from "../error-diagnostics.ts"
import { isStatelessMcpRequest, mcpStatelessVersion, startQuestionRun, statelessCapabilities, statelessError, statelessRequestProblem, statelessResultFields, statelessServerMeta } from "./mcp-stateless.ts"
import { applicationRequestOrigin } from "./request-origin.ts"

import type { McpCacheHint } from "./mcp-stateless.ts"
import type { ViteHubMcpToolResult } from "./mcp-tools.ts"

/**
 * MCP revisions that start with `initialize`, newest first. The server speaks Streamable HTTP with JSON answers, and with
 * an SSE answer only for a tool call that elicits. `mcpStatelessVersion` has no `initialize` and no SSE answer.
 */
export const mcpProtocolVersions: readonly string[] = ["2025-11-25", "2025-06-18", "2025-03-26"]

/** One block of a tool result, such as `{ type: "text", text }`. */
export type McpContentBlock = { type: "text", text: string } | { type: string, [key: string]: unknown }

/**
 * Metadata for the client, not the model, such as `ui` of MCP Apps or the `openai/` keys of the OpenAI Apps SDK. The
 * server sends it as it is.
 */
export type McpMeta = Record<string, unknown>

/** The result of `tools/call`. */
export interface McpToolResult {
  content: McpContentBlock[]
  structuredContent?: Record<string, unknown>
  isError: boolean
  /** Data for the client and its UI that the model does not read. */
  _meta?: McpMeta
}

type ToolResultContent = ({ type: "text", text: string } | { type: "image", data: string, mimeType: string })[]

/** The MCP result of a `ViteHubMcpTool` call: a text block, then one image block for each image. */
export function mcpToolResult(result: ViteHubMcpToolResult): { content: ToolResultContent, structuredContent?: Record<string, unknown>, isError: boolean } {
  const content: ToolResultContent = [{ type: "text", text: result.text }]
  for (const image of result.images ?? []) {
    content.push({ type: "image", data: image.data, mimeType: image.mimeType })
  }
  return {
    content,
    ...(result.structured ? { structuredContent: result.structured } : {}),
    isError: result.isError === true,
  }
}

/** The MCP tool annotations that clients read before a call. */
export interface McpToolAnnotations {
  title?: string
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

/** The params of an `elicitation/create` request in form mode, such as `toElicitation()` of `@vite-hub/forms` builds. */
export interface McpFormElicitation {
  mode: "form"
  message: string
  requestedSchema: object
}

/** The answer of the client to `elicitation/create`. */
export type McpElicitationResult
  = | { action: "accept", content?: Record<string, unknown> }
    | { action: "decline" | "cancel", content?: undefined }

/** What a tool handler can do during one `tools/call`, besides returning the result. */
export interface McpToolCallContext {
  /** The client declared the `elicitation` capability for form mode, in `initialize` or in the `_meta` of the request. */
  canElicit: boolean
  /**
   * The call uses MCP `2026-07-28`. There, `elicit()` without an answer throws `INTERNAL_MCP_INPUT_REQUIRED`, which ends
   * the call. The client calls the tool again with the answer, and the handler runs again from the start.
   */
  stateless: boolean
  /** Any server instance can continue this call after the client answers, not only the instance that asked. */
  anyInstance: boolean
  /** A question ended this call, so the client does not get the result of the handler. */
  inputRequired(): boolean
  /** The `_meta` of the `tools/call` request, when it is an object. It is data of the client: do not trust it. */
  meta?: McpMeta
  /**
   * Sends `elicitation/create` to the client and waits for the person. The answer to the `tools/call` becomes an SSE
   * stream. The person has 10 minutes to answer. After that, or when the client closes the stream, the answer is
   * `cancel`. Cancelling the tool call also cancels its prompts. The waiting call lives in the memory of this process,
   * so the client must send its answer to the same process.
   */
  elicit(params: McpFormElicitation): Promise<McpElicitationResult>
}

/**
 * How a tool may be called, as the OpenAI Apps SDK and SEP-1488 read it: `noauth` without a token, `oauth2` with an
 * access token that has the `scopes`.
 */
export type McpSecurityScheme = { type: "noauth" } | { type: "oauth2", scopes?: readonly string[] }

/** A tool as `tools/list` shows it, with the handler that `tools/call` runs. It has the shape of an okmcp `defineTool()`. */
export interface McpTool {
  name: string
  title?: string
  description: string
  annotations?: McpToolAnnotations
  /** The JSON Schema of the arguments, an object schema. */
  inputSchema: object
  /** The JSON Schema of `structuredContent`, an object schema. `tools/list` shows it as `outputSchema`. */
  outputSchema?: object
  /**
   * Checks the arguments before the handler runs and returns the problems, or nothing when they are valid. Since
   * 2025-11-25 a problem is a tool error, which the Agent reads. Older clients get JSON-RPC `-32602`. A tool without it
   * checks its input in the handler.
   */
  validate?: (input: Record<string, unknown>) => string | undefined | Promise<string | undefined>
  /** The largest `tools/call` request for this tool, in bytes. Without it, the server limit applies. */
  maxRequestBytes?: number
  /** The OAuth scopes that a call needs. A caller without them does not see the tool. */
  scopes?: readonly string[]
  /** What `tools/list` shows in the `_meta` of the tool, such as `{ ui: { resourceUri } }` of MCP Apps. */
  _meta?: McpMeta
  /** How the tool may be called. `tools/list` shows them on the tool. */
  securitySchemes?: readonly McpSecurityScheme[]
  handler(input: Record<string, unknown>, call: McpToolCallContext): Promise<McpToolResult>
}

/** An icon that clients show for the server. `src` is an `https:` or `data:` URI. */
export interface McpIcon {
  src: string
  mimeType?: string
  /** Sizes such as `"48x48"`, or `"any"` for a scalable image. */
  sizes?: string[]
  theme?: "light" | "dark"
}

/** The `serverInfo` of `initialize`: who the server is. */
export interface McpServerInfo {
  name: string
  title: string
  version: string
  description?: string
  websiteUrl?: string
  icons?: McpIcon[]
}

/** One argument of a prompt as `prompts/list` shows it. Prompt arguments are strings. */
export interface McpPromptArgument {
  name: string
  title?: string
  description?: string
  required?: boolean
}

/** One message of a prompt. */
export interface McpPromptMessage {
  role: "user" | "assistant"
  content: McpContentBlock
}

/** The result of `prompts/get`. */
export interface McpPromptResult {
  description?: string
  messages: McpPromptMessage[]
}

/** A prompt as `prompts/list` shows it, with the function that `prompts/get` runs. */
export interface McpPrompt {
  name: string
  title?: string
  description?: string
  arguments?: McpPromptArgument[]
  /** Throw `INTERNAL_MCP_ARGUMENTS_INVALID` or another MCP method code to answer with its JSON-RPC error, such as `-32602`. */
  get(input: Record<string, string>): Promise<McpPromptResult>
}

/** The contents of one resource in `resources/read`: text, or base64 bytes in `blob`. */
export type McpResourceContents = { uri: string, mimeType?: string, text: string, _meta?: McpMeta } | { uri: string, mimeType?: string, blob: string, _meta?: McpMeta }

/** A resource as `resources/list` shows it. */
export interface McpListedResource {
  uri: string
  name: string
  title?: string
  description?: string
  mimeType?: string
  size?: number
  _meta?: McpMeta
}

/**
 * A resource with a fixed `uri`, or a family of resources with a `uriTemplate`. `resources/read` reads the first
 * resource with that `uri`, else the first template that matches.
 */
export interface McpResource {
  name: string
  title?: string
  description?: string
  mimeType?: string
  /** What `resources/list` and `resources/templates/list` show in the `_meta` of the resource. */
  _meta?: McpMeta
  /** The URI of one resource. */
  uri?: string
  /** An RFC 6570 URI template. `{name}` matches one path segment, and `{+name}` also matches `/`. */
  uriTemplate?: string
  /** The resources of a template that `resources/list` shows. */
  list?: () => Promise<McpListedResource[]>
  /**
   * Returns the contents, or `undefined` when no such resource exists. `variables` are the values of the template.
   * Throw an MCP method code, such as `INTERNAL_MCP_RESOURCE_NOT_FOUND`, to answer with its JSON-RPC error.
   */
  read(uri: string, variables: Record<string, string>): Promise<McpResourceContents[] | undefined>
}

const mcpMethodRpcCodes: Readonly<Record<string, number>> = {
  INTERNAL_MCP_ARGUMENTS_INVALID: -32602,
  INTERNAL_MCP_ELICITATION_MISSING: -32021,
  INTERNAL_MCP_METHOD_FAILED: -32603,
  INTERNAL_MCP_RESOURCE_NOT_FOUND: -32002,
}

/** `INTERNAL_MCP_ARGUMENTS_INVALID`: a prompt or resource got arguments it does not accept. Answers `-32602`. */
export function mcpArgumentsInvalid(detail: string, cause?: unknown): Error {
  return internalErrorDiagnostics.INTERNAL_MCP_ARGUMENTS_INVALID(cause === undefined ? { detail } : { cause, detail })
}

/** `INTERNAL_MCP_ELICITATION_MISSING`: the client did not declare form elicitation, which the call needs. Answers `-32021`. */
export function mcpElicitationMissing(detail: string): Error {
  return Object.assign(internalErrorDiagnostics.INTERNAL_MCP_ELICITATION_MISSING({ detail }), { data: { requiredCapabilities: { elicitation: { form: {} } } } })
}

/** `INTERNAL_MCP_METHOD_FAILED`: a prompt or resource handler threw. Answers `-32603`. */
export function mcpMethodFailed(name: string, cause: unknown): Error {
  return internalErrorDiagnostics.INTERNAL_MCP_METHOD_FAILED({ cause, name })
}

/** The JSON-RPC error code of an MCP method error, or `undefined` for another error. */
export function mcpMethodRpcCode(error: unknown): number | undefined {
  const code: unknown = error instanceof Error ? Reflect.get(error, "code") : undefined
  return typeof code === "string" && Object.hasOwn(mcpMethodRpcCodes, code) ? mcpMethodRpcCodes[code] : undefined
}

/**
 * Gives the tools of one request when it is a `tools/list` or a `tools/call`. `initialize`, prompts, and resources do not
 * run it. Throw an error with an `INTERNAL_MCP_*` code to answer with its JSON-RPC error.
 */
export type McpToolsResolver = (method: "tools/list" | "tools/call") => Promise<readonly McpTool[]>

/** The id that `initialize` and `server/discover` announce under `capabilities.extensions` for {@link McpSkills}. */
export const mcpSkillsExtension = "io.modelcontextprotocol/skills"

type McpSkillsAnswer<T> = readonly [error: { message: string }, data: undefined] | readonly [error: undefined, data: T]

/** The MCP Skills extension, such as `skillsMcp()` of `vite-hub/skills`. Only `skills`, `skill`, and `contents` of each result are sent. */
export interface McpSkills {
  /** The result of `skills/list`. */
  list(): Promise<{ skills: readonly unknown[] }>
  /** The result of `skills/get`, or an error for an unknown URI. */
  get(uri: string): Promise<McpSkillsAnswer<{ skill: unknown }>>
  /** The skill files, listed after the resources of the server in `resources/list`. */
  resources(): Promise<readonly McpListedResource[]>
  /** The contents of a skill file for `resources/read` when no resource of the server has the URI. */
  read(uri: string): Promise<McpSkillsAnswer<{ contents: readonly McpResourceContents[] }>>
  /** The children of a skill directory for `resources/directory/read`. With it, the extension announces `directoryRead`. */
  directory?(uri: string): Promise<McpSkillsAnswer<{ resources: readonly unknown[] }>>
}

/** What one request may see: the server identity and the tools, prompts, and resources of the caller. */
export interface McpServer {
  serverInfo: McpServerInfo
  instructions: string
  tools: readonly McpTool[] | McpToolsResolver
  /** Select request-specific handlers after origin validation and bounded JSON parsing. */
  resolveCatalog?: (rpc: { method: string, params: Record<string, unknown> }) => Pick<McpServer, "tools" | "prompts" | "resources">
  /** With prompts, `initialize` advertises the `prompts` capability. */
  prompts?: readonly McpPrompt[]
  /** With resources, `initialize` advertises the `resources` capability. */
  resources?: readonly McpResource[]
  /** With skills, the server answers `skills/list` and `skills/get`, lists the skill files as resources, and announces the extension. */
  skills?: McpSkills
  /** The scopes of the caller's access token. Without them, as for a session, no scope check applies. */
  scopes?: readonly string[]
  /** The `WWW-Authenticate` value of a `403` for a call that lacks `scopes`, so the client asks for them. */
  challenge?: (scopes: readonly string[]) => Promise<string>
  /**
   * Who sends the request, such as the user id and the OAuth client id. The answer to `elicitation/create` must come
   * from the same principal as the `tools/call` that asked.
   */
  principal?: string
  /** Origins besides the origin of the request that may call the server from a browser, such as `https://app.example.com`. */
  allowedOrigins?: readonly string[]
  /**
   * Runs once for each answered request that has an id and a method, with the final answer. A `tools/call` that elicits
   * is observed when its last message is produced. An error that it throws is logged and does not change the answer.
   */
  observe?: (request: McpObservedRequest) => void | Promise<void>
  /** The cache hints of `server/discover`, the lists, and `resources/read` on `2026-07-28`. Defaults to no caching. */
  cache?: McpCacheHint
}

type McpJsonRpcResult = McpToolResult | McpPromptResult | Record<string, unknown>

/** The answer of one request that `McpServer.observe` sees: the JSON-RPC `result` by reference, or the `error`. */
export type McpObservedRequest = {
  method: string
  params: Readonly<Record<string, unknown>>
  /** The time from the start of the dispatch to the final answer, in milliseconds. A tool that elicits includes the wait. */
  durationMs: number
} & (
  | { result: Readonly<Record<string, unknown>>, error?: never }
  | { result?: never, error: { code: number, message: string } }
)

type JsonRpcId = string | number | null

const maximumBodyBytes = 2 * 1_024 * 1_024
const compressionThresholdBytes = 1_024
const brotliQuality = 5
const textEncoder = new TextEncoder()
const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex, nofollow" }
const tooLargeBody: unique symbol = Symbol("too large")

type McpCompressionEncoding = "br" | "gzip"

function nodeZlib() {
  return globalThis.process?.getBuiltinModule?.("node:zlib")
}

function parseQuality(parameters: readonly string[]): number {
  for (const parameter of parameters) {
    const match = /^q\s*=\s*(.+)$/i.exec(parameter.trim())
    if (!match) continue
    const value = Number(match[1])
    if (!Number.isFinite(value) || value < 0 || value > 1) return 0
    return value
  }
  return 1
}

function preferredEncoding(header: string | null, supportsBrotli: boolean, supportsGzip: boolean): McpCompressionEncoding | undefined {
  if (!header) return undefined
  let br = 0
  let gzip = 0
  for (const part of header.split(",")) {
    const [rawToken, ...parameters] = part.split(";")
    const token = rawToken?.trim().toLowerCase()
    if (!token) continue
    const quality = parseQuality(parameters)
    if (token === "br" && supportsBrotli) br = quality
    else if ((token === "gzip" || token === "x-gzip") && supportsGzip) gzip = quality
  }
  if (br === 0 && gzip === 0) return undefined
  return br >= gzip ? "br" : "gzip"
}

async function compressPayload(raw: Uint8Array<ArrayBuffer>, encoding: McpCompressionEncoding): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const zlib = nodeZlib()
  if (zlib) {
    return new Promise((resolve, reject) => {
      const done = (error: Error | null, bytes: Uint8Array<ArrayBuffer>) => {
        if (error) reject(error)
        else resolve(bytes)
      }
      if (encoding === "gzip") zlib.gzip(raw, done)
      else zlib.brotliCompress(raw, {
        params: {
          [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
          [zlib.constants.BROTLI_PARAM_QUALITY]: brotliQuality,
        },
      }, done)
    })
  }
  if (encoding !== "gzip" || typeof CompressionStream !== "function") return undefined
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("gzip"))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function readText(body: ReadableStream<Uint8Array>, limit: number): Promise<{ bytes: number, text: string } | typeof tooLargeBody> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let bytes = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return { bytes, text: text + decoder.decode() }
      bytes += chunk.value.byteLength
      if (bytes > limit) {
        await reader.cancel().catch(() => undefined)
        return tooLargeBody
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
  }
  finally {
    reader.releaseLock()
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value instanceof Object && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

async function reply(id: JsonRpcId, result: unknown, acceptEncoding: string | null): Promise<Response> {
  if (typeof Reflect.get(globalThis, "WebSocketPair") === "function" || globalThis.navigator?.userAgent === "Cloudflare-Workers") {
    return Response.json({ jsonrpc: "2.0", id, result }, { headers })
  }
  const raw = textEncoder.encode(JSON.stringify({ jsonrpc: "2.0", id, result }))
  if (raw.byteLength <= compressionThresholdBytes) {
    return new Response(raw, { headers: { ...headers, "content-type": "application/json" } })
  }
  const zlib = nodeZlib()
  const encoding = preferredEncoding(acceptEncoding, Boolean(zlib), Boolean(zlib) || typeof CompressionStream === "function")
  if (encoding) {
    const compressed = await compressPayload(raw, encoding)
    if (compressed && compressed.byteLength < raw.byteLength) {
      return new Response(compressed, {
        headers: { ...headers, "content-encoding": encoding, "content-type": "application/json", "vary": "Accept-Encoding" },
      })
    }
  }
  return new Response(raw, { headers: { ...headers, "content-type": "application/json", "vary": "Accept-Encoding" } })
}

function rpcError(id: JsonRpcId, code: number, message: string, status = 200, data?: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } }, { headers, status })
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function literalPattern(part: string): string {
  const encoded = part.includes("%") ? part : encodeURI(part)
  return encoded === part ? escapeRegExp(part) : `(?:${escapeRegExp(encoded)}|${escapeRegExp(part)})`
}

const uriTemplates = new Map<string, { names: string[], regex: RegExp }>()
const maxUriTemplates = 512

function compileUriTemplate(template: string) {
  const names: string[] = []
  const pattern = template.split(/(\{[^}]*\})/).map((part) => {
    const variable = /^\{(\+?)([\w.]+)\}$/.exec(part)
    if (!variable) return literalPattern(part)
    names.push(variable[2]!)
    return variable[1] ? "(.*)" : "([^/?#]*)"
  }).join("")
  const compiled = { names, regex: new RegExp(`^${pattern}$`) }
  if (uriTemplates.size >= maxUriTemplates) uriTemplates.delete(uriTemplates.keys().next().value!)
  uriTemplates.set(template, compiled)
  return compiled
}

/**
 * Matches `uri` against an RFC 6570 template and returns the values of its variables. `{name}` matches one path
 * segment, and `{+name}` also matches `/`. A value may be empty. Other operators match nothing.
 */
export function matchMcpUriTemplate(template: string, uri: string): Record<string, string> | undefined {
  const { names, regex } = uriTemplates.get(template) ?? compileUriTemplate(template)
  const match = regex.exec(uri)
  if (!match) return undefined
  try {
    return Object.fromEntries(names.map((name, index) => [name, decodeURIComponent(match[index + 1]!)]))
  }
  catch {
    return undefined
  }
}

async function readResource(server: McpServer, uri: string): Promise<McpResourceContents[] | undefined> {
  const resources = server.resources ?? []
  const fixed = resources.find(resource => resource.uri === uri)
  if (fixed) return await fixed.read(uri, {})
  for (const resource of resources) {
    const variables = resource.uriTemplate === undefined ? undefined : matchMcpUriTemplate(resource.uriTemplate, uri)
    if (variables) return await resource.read(uri, variables)
  }
  return undefined
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  const entries = record(value)
  if (!entries || !Object.values(entries).every(entry => typeof entry === "string")) return undefined
  // SAFETY: Every value is a string, checked above.
  return entries as Record<string, string>
}

export function mcpFailureDetails(error: unknown): { name: string, code?: string, stack?: string } {
  if (!(error instanceof Error)) return { name: "Error" }
  let name = "Error"
  try {
    const className = error.constructor.name
    if (typeof className === "string" && /^[A-Za-z_$][\w$]{0,63}$/.test(className)) name = className
    const prefix = Error.prototype.toString.call(error) + "\n"
    const stack = error.stack
    if (typeof stack !== "string" || !stack.startsWith(prefix)) return { name }
    const frames = stack.slice(prefix.length).split("\n").filter(frame => /^\s+at .+:\d+:\d+\)?$/.test(frame))
    if (!frames.length) return { name }
    const code = Reflect.get(error, "code")
    return { name, ...(typeof code === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(code) ? { code } : {}), stack: frames.join("\n") }
  }
  catch {
    return { name }
  }
}

type McpOutcome = { result: object } | { error: { code: number, message: string } }

function answerer(id: JsonRpcId, acceptEncoding: string | null, method: string, params: Readonly<Record<string, unknown>>, observe: McpServer["observe"], stateless: boolean, serverInfo: McpServerInfo, cache?: McpCacheHint) {
  const started = performance.now()
  async function seen(outcome: McpOutcome): Promise<void> {
    if (!observe) return
    try {
      const timing = { method, params, durationMs: performance.now() - started }
      // SAFETY: Every JSON-RPC result of this server is an object.
      await observe("error" in outcome ? { ...timing, error: outcome.error } : { ...timing, result: outcome.result as Record<string, unknown> })
    }
    catch (error) {
      console.error("[vitehub] MCP request observer failed.", mcpFailureDetails(error))
    }
  }
  async function result(answer: McpJsonRpcResult): Promise<Response> {
    const value = stateless ? { ...statelessResultFields(method, cache), ...answer, _meta: { ...statelessServerMeta(serverInfo), ...record(Reflect.get(answer, "_meta")) } } : answer
    let response: Response
    try {
      response = await reply(id, value, acceptEncoding)
    }
    catch (cause) {
      return await failed(cause)
    }
    await seen({ result: value })
    return response
  }
  async function error(rpcCode: number, message: string, httpStatus = 200, data?: unknown): Promise<Response> {
    const { code, status } = stateless ? statelessError(rpcCode, httpStatus) : { code: rpcCode, status: httpStatus }
    const response = rpcError(id, code, message, status, data)
    await seen({ error: { code, message } })
    return response
  }
  async function failed(cause: unknown): Promise<Response> {
    const rpcCode = mcpMethodRpcCode(cause)
    if (rpcCode !== undefined && cause instanceof Error) return await error(rpcCode, cause.message, 200, Reflect.get(cause, "data"))
    console.error("[vitehub] MCP request failed.", mcpFailureDetails(cause))
    return await error(-32603, "The request failed on the server.")
  }
  async function run(work: () => Promise<McpJsonRpcResult>): Promise<Response> {
    try {
      return await result(await work())
    }
    catch (cause) {
      return await failed(cause)
    }
  }
  return { error, failed, result, run, seen }
}

type McpAnswerer = ReturnType<typeof answerer>

function missingScopes(server: McpServer, tool: McpTool): string[] {
  const granted = server.scopes
  return granted ? (tool.scopes ?? []).filter(scope => !granted.includes(scope)) : []
}

const elicitationSession = "elicit-form."
const elicitationTimeoutMs = 10 * 60_000
const elicitationSessionPattern = /^elicit-form\.([\da-f-]{36})\.([A-Za-z0-9+/]{43}=)$/
let sessionKey: ReturnType<typeof generateElicitationKey> | undefined

function generateElicitationKey() {
  return crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])
}

function sessionBinding(request: Request, server: McpServer): string {
  return JSON.stringify([new URL(request.url).pathname, applicationRequestOrigin(request), server.principal])
}

function sessionData(binding: string, nonce: string): Uint8Array<ArrayBuffer> {
  return textEncoder.encode(`${binding}\n${nonce}`)
}

async function issueElicitationSession(binding: string): Promise<string> {
  const nonce = crypto.randomUUID()
  const signature = await crypto.subtle.sign("HMAC", await (sessionKey ??= generateElicitationKey()), sessionData(binding, nonce))
  return `${elicitationSession}${nonce}.${btoa(String.fromCharCode(...new Uint8Array(signature)))}`
}

async function verifyElicitationSession(binding: string, session: string): Promise<boolean> {
  const [, nonce, signature] = elicitationSessionPattern.exec(session) ?? []
  if (!nonce || !signature || !sessionKey) return false
  const bytes = Uint8Array.from(atob(signature), char => char.charCodeAt(0))
  return crypto.subtle.verify("HMAC", await sessionKey, bytes, sessionData(binding, nonce))
}

const waitingElicitations = new Map<string, { binding: string, session: string, settle: (answer: Record<string, unknown>) => void }>()
const elicitingCalls = new Map<string, () => void>()
const cancelElicitation = { result: { action: "cancel" } }

function toolCallKey(binding: string, session: string, id: string | number): string {
  return JSON.stringify([binding, session, id])
}

function readElicitationAnswer(message: Record<string, unknown>): McpElicitationResult | Error {
  const error = record(message.error)
  if (error) return new Error(`The MCP client answered elicitation/create with error ${String(error.code)}: ${String(error.message)}`)
  const result = record(message.result)
  const action = result?.action
  const content = record(result?.content)
  if (action === "accept") return content ? { action, content } : { action }
  if (action === "decline" || action === "cancel") return { action }
  return new Error("The MCP client answered elicitation/create without an accept, decline, or cancel action.")
}

function waitForElicitationAnswer(requestId: string, binding: string, session: string): Promise<McpElicitationResult> {
  return new Promise((resolve, reject) => {
    const settle = (message: Record<string, unknown>) => {
      clearTimeout(timer)
      waitingElicitations.delete(requestId)
      const answer = readElicitationAnswer(message)
      if (answer instanceof Error) reject(answer)
      else resolve(answer)
    }
    const timer = setTimeout(() => settle(cancelElicitation), elicitationTimeoutMs)
    waitingElicitations.set(requestId, { binding, session, settle })
  })
}

function answerElicitation(request: Request, server: McpServer, id: JsonRpcId, message: Record<string, unknown>): Response {
  const waiting = typeof id === "string" ? waitingElicitations.get(id) : undefined
  if (!waiting || waiting.session !== request.headers.get("mcp-session-id") || waiting.binding !== sessionBinding(request, server)) {
    return rpcError(null, -32600, "No tool call waits for this answer. It timed out, the client closed the call, or another server instance has it.", 400)
  }
  waiting.settle(message)
  return new Response(null, { headers, status: 202 })
}

async function callStatelessTool(request: Request, server: McpServer, tool: McpTool, input: Record<string, unknown>, params: Record<string, unknown>) {
  const run = await startQuestionRun(request, JSON.stringify([sessionBinding(request, server), tool.name, input]), params)
  const meta = record(params._meta)
  let result: McpToolResult | undefined
  try {
    result = await tool.handler(input, {
      canElicit: supportsElicitation(record(statelessCapabilities(params)), "form"),
      stateless: true,
      anyInstance: run.anyInstance,
      inputRequired: run.pending,
      ...(meta ? { meta } : {}),
      async elicit(form) {
        const answer = readElicitationAnswer({ result: run.ask(form) })
        if (answer instanceof Error) throw answer
        return answer
      },
    })
  }
  catch (error) {
    if (!run.pending()) throw error
  }
  return result && !run.pending() ? result : await run.result()
}

async function callTool(request: Request, server: McpServer, tool: McpTool, input: Record<string, unknown>, id: JsonRpcId, out: McpAnswerer, meta: McpMeta | undefined): Promise<Response> {
  const session = request.headers.get("mcp-session-id")
  if (!session?.startsWith(elicitationSession) || id === null) {
    return await out.result(await tool.handler(input, { canElicit: false, stateless: false, anyInstance: false, inputRequired: () => false, elicit: async () => ({ action: "cancel" }), ...(meta ? { meta } : {}) }))
  }
  const binding = sessionBinding(request, server)
  const key = toolCallKey(binding, session, id)
  if (elicitingCalls.has(key)) return await out.error(-32600, "This tool call id is already in use.")
  let stream: ReturnType<typeof openStream> | undefined
  let opened: () => void = () => undefined
  const streaming = new Promise<void>((resolve) => {
    opened = resolve
  })
  const asked = new Set<string>()
  let finished = false
  function finish(closeStream = true) {
    if (finished) return
    finished = true
    elicitingCalls.delete(key)
    for (const requestId of asked) waitingElicitations.get(requestId)?.settle(cancelElicitation)
    if (closeStream) stream?.close()
  }
  const openStream = () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value
      },
      cancel() {
        finish(false)
      },
    })
    opened()
    return {
      body,
      send(message: string) {
        controller?.enqueue(textEncoder.encode(`event: message\ndata: ${message}\n\n`))
      },
      close() {
        controller?.close()
      },
    }
  }
  elicitingCalls.set(key, () => finish())
  const result = (async () => {
    const canElicit = await verifyElicitationSession(binding, session)
    return await tool.handler(input, {
      canElicit,
      stateless: false,
      anyInstance: false,
      inputRequired: () => false,
      ...(meta ? { meta } : {}),
      async elicit(params) {
        if (finished || !canElicit) return { action: "cancel" }
        const requestId = crypto.randomUUID()
        const message = JSON.stringify({ jsonrpc: "2.0", id: requestId, method: "elicitation/create", params })
        stream ??= openStream()
        stream.send(message)
        asked.add(requestId)
        try {
          return await waitForElicitationAnswer(requestId, binding, session)
        }
        finally {
          asked.delete(requestId)
        }
      },
    })
  })()
  await Promise.race([result.catch(() => undefined), streaming])
  if (!stream) {
    try {
      return await out.result(await result)
    }
    finally {
      finish()
    }
  }
  const open = stream
  async function sendFinal(outcome: McpOutcome): Promise<void> {
    if (finished) return
    const message = JSON.stringify({ jsonrpc: "2.0", id, ...outcome })
    await out.seen(outcome)
    if (!finished) open.send(message)
  }
  void (async () => {
    try {
      await sendFinal({ result: await result })
    }
    catch (error) {
      console.error("[vitehub] MCP request failed.", mcpFailureDetails(error))
      await sendFinal({ error: { code: -32603, message: "The request failed on the server." } })
    }
    finally {
      finish()
    }
  })()
  return new Response(open.body, { headers: { ...headers, "content-type": "text/event-stream" } })
}

/**
 * Answer one MCP request: JSON-RPC parsing, revision negotiation, `server/discover`, `initialize`, `ping`, the `tools/*`
 * methods, and the `prompts/*` and `resources/*` methods when the server has prompts or resources.
 * It holds no session state. Every POST carries one message and gets one JSON answer, except a `tools/call` whose
 * handler elicits on a revision with `initialize`. That call gets an SSE stream, and the client answers
 * `elicitation/create` with its own POST. On `2026-07-28` the call ends instead, and the client repeats it with the answer.
 */
export async function serveMcp(request: Request, server: McpServer): Promise<Response> {
  if (request.method !== "POST") {
    const response = rpcError(null, -32600, `${server.serverInfo.title} accepts JSON-RPC requests with POST. It has no event stream.`, 405)
    response.headers.set("allow", "POST")
    return response
  }
  const origin = request.headers.get("origin")
  if (origin && origin !== applicationRequestOrigin(request) && !server.allowedOrigins?.includes(origin)) return rpcError(null, -32600, `This origin may not call ${server.serverInfo.title}.`, 403)
  const readLimit = Math.max(maximumBodyBytes, ...(typeof server.tools === "function" ? [] : server.tools).map(tool => tool.maxRequestBytes ?? 0))
  const tooLarge = (limit: number) => rpcError(null, -32600, `The request is larger than ${limit} bytes.`, 413)
  let message: Record<string, unknown> | undefined
  let bytes = 0
  try {
    const body = request.body ? await readText(request.body, readLimit) : { bytes: 0, text: "" }
    if (body === tooLargeBody) return tooLarge(readLimit)
    bytes = body.bytes
    message = record(JSON.parse(body.text))
  }
  catch {
    return rpcError(null, -32700, "The body is not one JSON-RPC message.", 400)
  }
  if (!message || message.jsonrpc !== "2.0") return rpcError(null, -32600, "The body is not one JSON-RPC message.", 400)
  const raw = message.id
  const id: JsonRpcId = typeof raw === "string" || (typeof raw === "number" && Number.isFinite(raw)) ? raw : null
  if ("id" in message && id === null) return rpcError(null, -32600, "The request id must be a string or a number.", 400)
  if (!("method" in message) && ("result" in message || "error" in message)) return answerElicitation(request, server, id, message)
  const method = message.method
  if (typeof method !== "string" || !method) return rpcError(id, -32600, "A request needs a method, such as tools/list.", 400)
  const params = record(message.params) ?? {}
  const stateless = isStatelessMcpRequest(request, method, params, mcpProtocolVersions)
  const out = answerer(id, request.headers.get("accept-encoding"), method, params, id === null ? undefined : server.observe, stateless, server.serverInfo, server.cache)
  const version = request.headers.get("mcp-protocol-version")
  if (stateless && id === null) return new Response(null, { headers, status: 202 })
  if (stateless) {
    const problem = statelessRequestProblem(request, method, params, [mcpStatelessVersion, ...mcpProtocolVersions])
    if (problem) return await out.error(problem.code, problem.message, 400, problem.data)
  }
  else if (method !== "initialize" && version !== null && !mcpProtocolVersions.includes(version)) {
    return await out.error(-32600, `Unsupported MCP-Protocol-Version ${JSON.stringify(version)}. This server speaks ${mcpProtocolVersions.join(", ")}.`, 400)
  }
  if (!("id" in message)) {
    if (method === "notifications/cancelled") {
      const session = request.headers.get("mcp-session-id")
      const requestId = params.requestId
      if (session?.startsWith(elicitationSession) && (typeof requestId === "string" || typeof requestId === "number")) {
        elicitingCalls.get(toolCallKey(sessionBinding(request, server), session, requestId))?.()
      }
    }
    return new Response(null, { headers, status: 202 })
  }
  if (server.resolveCatalog) server = { ...server, ...server.resolveCatalog({ method, params }) }
  let tools: readonly McpTool[] = []
  if (typeof server.tools !== "function") tools = server.tools
  else if (method === "tools/list" || method === "tools/call") {
    try {
      tools = await server.tools(method)
    }
    catch (error) {
      return await out.failed(error)
    }
  }
  const called = method === "tools/call" ? tools.find(candidate => candidate.name === params.name) : undefined
  const limit = called?.maxRequestBytes ?? maximumBodyBytes
  if (bytes > limit) return tooLarge(limit)
  const names = new Set(tools.map(tool => tool.name))
  if (names.size !== tools.length) return await out.error(-32603, "Two tools of this server have the same name.", 500)
  const prompts = server.prompts ?? []
  const resources = server.resources ?? []
  const skills = server.skills
  const hasResources = resources.length > 0 || skills !== undefined

  if (prompts.length && method === "prompts/list") {
    return await out.result({
      prompts: prompts.map(prompt => ({
        name: prompt.name,
        ...(prompt.title ? { title: prompt.title } : {}),
        ...(prompt.description ? { description: prompt.description } : {}),
        ...(prompt.arguments?.length ? { arguments: prompt.arguments } : {}),
      })),
    })
  }
  if (prompts.length && method === "prompts/get") {
    const prompt = prompts.find(candidate => candidate.name === params.name)
    if (!prompt) return out.error(-32602, `Unknown prompt: ${String(params.name)}. Call prompts/list for the prompts of this server.`)
    const input = params.arguments === undefined ? {} : stringRecord(params.arguments)
    if (!input) return out.error(-32602, `Invalid arguments for ${prompt.name}: expected an object of strings.`)
    return await out.run(() => prompt.get(input))
  }
  if (skills && method === "skills/list") return await out.run(async () => ({ skills: (await skills.list()).skills }))
  async function skillAnswer<T>(uri: unknown, read: (uri: string) => Promise<McpSkillsAnswer<T>>, send: (data: T) => McpJsonRpcResult): Promise<Response> {
    if (typeof uri !== "string" || !uri) return await out.error(-32602, `${method} needs a uri.`)
    let answer: McpSkillsAnswer<T>
    try {
      answer = await read(uri)
    }
    catch (cause) {
      return await out.failed(cause)
    }
    const [error, found] = answer
    return error ? await out.error(-32602, error.message) : await out.result(send(found))
  }
  if (skills && method === "skills/get") return await skillAnswer(params.uri, uri => skills.get(uri), found => ({ skill: found.skill }))
  if (skills?.directory && method === "resources/directory/read") return await skillAnswer(params.uri, skills.directory.bind(skills), found => ({ resources: found.resources }))
  if (hasResources && method === "resources/list") {
    return await out.run(async () => {
      const listed = await Promise.all(resources.map(async (resource): Promise<McpListedResource[]> => {
        if (resource.uri !== undefined) {
          return [{
            uri: resource.uri,
            name: resource.name,
            ...(resource.title ? { title: resource.title } : {}),
            ...(resource.description ? { description: resource.description } : {}),
            ...(resource.mimeType ? { mimeType: resource.mimeType } : {}),
            ...(resource._meta ? { _meta: resource._meta } : {}),
          }]
        }
        return await resource.list?.() ?? []
      }))
      return { resources: [...listed.flat(), ...skills ? await skills.resources() : []] }
    })
  }
  if (hasResources && method === "resources/templates/list") {
    return await out.result({
      resourceTemplates: resources.filter(resource => resource.uriTemplate !== undefined).map(resource => ({
        uriTemplate: resource.uriTemplate,
        name: resource.name,
        ...(resource.title ? { title: resource.title } : {}),
        ...(resource.description ? { description: resource.description } : {}),
        ...(resource.mimeType ? { mimeType: resource.mimeType } : {}),
        ...(resource._meta ? { _meta: resource._meta } : {}),
      })).concat(skills ? [{ uriTemplate: "skill://{+path}", name: mcpSkillsExtension }] : []),
    })
  }
  if (hasResources && method === "resources/read") {
    const uri = params.uri
    if (typeof uri !== "string" || !uri) return out.error(-32602, "resources/read needs a uri.")
    return await out.run(async () => {
      const contents = await readResource(server, uri) ?? (skills ? (await skills.read(uri))[1]?.contents : undefined)
      if (!contents) throw Object.assign(internalErrorDiagnostics.INTERNAL_MCP_RESOURCE_NOT_FOUND({ uri }), { data: { uri } })
      return { contents }
    })
  }

  const capabilities = {
    tools: { listChanged: false },
    ...(prompts.length ? { prompts: { listChanged: false } } : {}),
    ...(hasResources ? { resources: { subscribe: false, listChanged: false } } : {}),
    ...(skills ? { extensions: { [mcpSkillsExtension]: skills.directory ? { directoryRead: true } : {} } } : {}),
  }
  if (stateless && method === "server/discover") {
    return await out.result({
      supportedVersions: [mcpStatelessVersion, ...mcpProtocolVersions],
      capabilities,
      instructions: server.instructions,
    })
  }
  if (stateless && method === "ping") return out.error(-32601, `${server.serverInfo.title} has no method ping in MCP ${mcpStatelessVersion}.`)

  const dispatch = async (available: readonly McpTool[]) => {
    try {
      const answer = await dispatchMcpTools(request, message, server, available, (tool, input) => callStatelessTool(request, server, tool, input, params))
      if (answer.error) return out.error(answer.error.code, answer.error.message, answer.status, answer.error.data)
      return out.result(answer.result)
    }
    catch (cause) {
      return out.failed(cause)
    }
  }

  switch (method) {
    case "initialize": {
      const requested = params.protocolVersion
      const response = await out.result({
        protocolVersion: typeof requested === "string" && mcpProtocolVersions.includes(requested) ? requested : mcpProtocolVersions[0],
        capabilities,
        serverInfo: server.serverInfo,
        instructions: server.instructions,
      })
      if (supportsElicitation(record(params.capabilities), "form")) response.headers.set("mcp-session-id", await issueElicitationSession(sessionBinding(request, server)))
      return response
    }
    case "ping":
      return await out.result({})
    case "tools/list": {
      const visible = server.scopes ? tools.filter(tool => !missingScopes(server, tool).length) : tools
      if (stateless && visible.length) return dispatch(visible)
      if (stateless && params.cursor !== undefined) return out.error(-32602, "Invalid cursor.")
      return await out.result({
        tools: visible.map(tool => ({
          name: tool.name,
          ...(tool.title ? { title: tool.title } : {}),
          description: tool.description,
          inputSchema: tool.inputSchema,
          ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
          ...(tool._meta ? { _meta: tool._meta } : {}),
          ...(tool.securitySchemes ? { securitySchemes: tool.securitySchemes } : {}),
        })),
      })
    }
    case "tools/call": {
      const tool = called
      if (!tool) return out.error(-32602, `Unknown tool: ${String(params.name)}. Call tools/list for the tools this user may use.`)
      const missing = missingScopes(server, tool)
      if (missing.length) {
        const response = await out.error(-32001, `This access token lacks the ${missing.join(" ")} scope that ${tool.name} needs. Sign in again and approve it.`, 403)
        if (server.challenge) response.headers.set("www-authenticate", await server.challenge(missing))
        return response
      }
      const input = params.arguments === undefined ? {} : record(params.arguments)
      if (!input) return out.error(-32602, `Invalid arguments for ${tool.name}: expected an object.`)
      const invalid = await tool.validate?.(input)
      if (invalid) return stateless || version === "2025-11-25" ? await out.result({ content: [{ type: "text", text: invalid }], isError: true }) : out.error(-32602, invalid)
      if (stateless) return dispatch([tool])
      return await callTool(request, server, tool, input, id, out, record(params._meta))
    }
    default:
      return out.error(-32601, `${server.serverInfo.title} has no method ${method}.`)
  }
}

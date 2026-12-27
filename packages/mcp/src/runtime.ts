import { bytesToBase64 } from "@vite-hub/internal/base64"
import { matchMcpUriTemplate, mcpArgumentsInvalid, mcpElicitationMissing, mcpMethodFailed, mcpMethodRpcCode, serveMcp } from "@vite-hub/internal/runtime/mcp-server"
import { applicationRequestOrigin, setApplicationRequestOrigin } from "@vite-hub/internal/runtime/request-origin"
import { standardIssueText, standardJsonSchema } from "@vite-hub/internal/standard-schema"
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"

import { mcpErrorDiagnostics } from "./error-diagnostics.ts"

import type { McpContentBlock, McpObservedRequest, McpPrompt, McpPromptArgument, McpPromptResult, McpResource, McpResourceContents, McpSecurityScheme, McpServerInfo, McpTool, McpToolCallContext, McpToolResult, McpToolsResolver } from "@vite-hub/internal/runtime/mcp-server"
import type { H3Event } from "h3"
import type { McpHooks, McpPromptDefinition, McpResourceDefinition, McpResourceValue, McpServerInfoOptions, McpToolCaller, McpToolContext, McpToolDefinition, McpToolHandlerContext, McpToolInput } from "./index.ts"
import { isRecord } from "@vite-hub/internal/object"

/** What `verifyMcpRequest()` of `vite-hub/auth/mcp` returns. */
export type McpVerifyResult = readonly [{ code: string, message: string }, undefined] | readonly [undefined, McpToolCaller]

/** Options of {@link createMcpHandler}. The generated server entry passes them. */
export interface McpHandlerOptions {
  /** The route of the server, such as `/mcp`. */
  route: string
  /** The route that serves the tools with `access: "public"`. Without it, a tool that sets `access` is an error. */
  publicRoute?: string
  /** The name that clients show, such as the app name. `serverInfo.name` replaces it. */
  name: string
  /** The tools by name, from the files in `server/mcp/tools/`. */
  tools: Record<string, McpToolDefinition>
  /** The prompts by name, from the files in `server/mcp/prompts/`. */
  prompts?: Record<string, McpPromptDefinition>
  /** The resources by name, from the files in `server/mcp/resources/`. */
  resources?: Record<string, McpResourceDefinition>
  /** What `initialize` tells the Agent. */
  instructions?: string
  /** The name, title, version, description, website, and icons that clients show. */
  serverInfo?: McpServerInfoOptions
  /** The default export of `server/mcp.ts`. */
  hooks?: McpHooks<unknown>
  /** Origins besides the origin of the request whose browser requests the server answers. `mcp.allowedOrigins` sets it. */
  allowedOrigins?: readonly string[]
  /** Checks the access token of a request. Present when `mcpOAuth()` protects the server. */
  verify?: (request: Request) => Promise<McpVerifyResult>
  /**
   * The Nitro preset of a build whose server instances cannot share a waiting tool call, such as `cloudflare-module`.
   * There, `elicit()` throws `MCP_ELICITATION_HOST_UNSUPPORTED`. `hubMcp()` sets it.
   */
  elicitationUnsupportedHost?: string
  /**
   * With `verify`, serve a request without a token too: it may list every tool and call the tools, prompts, and
   * resources with `access: "public"`. `mcp.auth: "optional"` sets it.
   */
  optional?: boolean
  /**
   * How long MCP `2026-07-28` clients may keep `server/discover`, the lists, and `resources/read`, in milliseconds.
   * A route without `verify` marks the results public, so shared caches may keep them; a route with `verify` keeps them
   * private. `mcp.cache.ttlMs` sets it. Defaults to `0`.
   */
  cacheTtlMs?: number
}

const defaultInstructions = "This is the MCP server of the app. Each tool says what it does. A failed call says what went wrong."

function isContentBlock(value: unknown): value is McpContentBlock {
  return isRecord(value) && typeof value.type === "string"
}

function hasResultContent(value: unknown): value is Record<string, unknown> & Pick<McpToolResult, "content"> {
  return isRecord(value) && Array.isArray(value.content) && value.content.every(isContentBlock)
}

function contentResult(value: Record<string, unknown> & Pick<McpToolResult, "content">): McpToolResult {
  return {
    content: value.content,
    ...(isRecord(value.structuredContent) ? { structuredContent: value.structuredContent } : {}),
    isError: value.isError === true,
    ...(isRecord(value._meta) ? { _meta: value._meta } : {}),
  }
}

/** The MCP result of a handler's return value. */
export function toMcpToolResult(value: unknown): McpToolResult {
  if (typeof value === "string") return { content: [{ type: "text", text: value }], isError: false }
  if (hasResultContent(value)) return contentResult(value)
  return { content: [{ type: "text", text: JSON.stringify(value ?? null) }], ...(isRecord(value) ? { structuredContent: value } : {}), isError: false }
}

async function checkedToolResult(name: string, output: McpToolInput, value: unknown): Promise<McpToolResult> {
  const envelope = hasResultContent(value) && (Object.hasOwn(value, "structuredContent") || value.isError === true) ? value : undefined
  if (envelope?.isError === true) return contentResult(envelope)
  const checked = await output["~standard"].validate(envelope ? envelope.structuredContent : value)
  if (checked.issues) throw mcpErrorDiagnostics.MCP_TOOL_OUTPUT_INVALID({ message: `The result of ${name} does not match its output schema: ${issueLines(checked.issues)}` })
  if (!isRecord(checked.value)) throw mcpErrorDiagnostics.MCP_TOOL_OUTPUT_INVALID({ message: `The result of ${name} is not an object after its output schema.` })
  const structuredContent = checked.value
  if (envelope) return { ...contentResult(envelope), structuredContent }
  return { content: [{ type: "text", text: JSON.stringify(structuredContent) }], isError: false, structuredContent }
}

function toolError(text: string): McpToolResult {
  return { content: [{ type: "text", text }], isError: true }
}

const elicitationCodes = new Set(["MCP_ELICITATION_CLIENT_UNSUPPORTED", "MCP_ELICITATION_HOST_UNSUPPORTED"])

function mcpToolErrorMessage(error: unknown): string | undefined {
  if (isNativeError(error) && error.name === "McpToolError") return error.message
}

function isClientError(error: unknown): error is Error {
  if (!(error instanceof Error)) return false
  const status = Number(Reflect.get(error, "status"))
  return status >= 400 && status < 500
}

function failure(name: string, error: unknown): McpToolResult {
  if (error instanceof Error && elicitationCodes.has(error.name)) {
    const fix = Reflect.get(error, "fix")
    return toolError(`${error.name}: ${error.message}${typeof fix === "string" ? ` ${fix}` : ""}`)
  }
  if (mcpToolErrorMessage(error) === undefined && isClientError(error)) return toolError(error.message)
  console.error(`[vitehub] MCP tool ${name} failed:`, error)
  return toolError(`${name} failed on the server.`)
}

function issueLines(issues: ReadonlyArray<{ message: string, path?: ReadonlyArray<PropertyKey | { key: PropertyKey }> }>): string {
  return issues.slice(0, 5).map(standardIssueText).join("; ")
}

function issuesText(name: string, issues: Parameters<typeof issueLines>[0]): string {
  return `Invalid arguments for ${name}: ${issueLines(issues)}`
}

const inputJsonSchemas = new WeakMap<McpToolInput, Record<string, unknown>>()
const outputJsonSchemas = new WeakMap<McpToolInput, Record<string, unknown>>()
const emptyObjectSchema = { type: "object" }

const unlistedToolHandler: McpTool["handler"] = async () => toolError("Listed MCP tools cannot be called directly.")
const unlistedPromptGet: McpPrompt["get"] = async () => ({ messages: [] })
const unlistedResourceRead: McpResource["read"] = async () => undefined
const emptyResourceSentinel: readonly McpResource[] = [{ name: "", read: unlistedResourceRead }]
const maxPeekBytes = 2 * 1_024 * 1_024

let formsModule: Promise<typeof import("@vite-hub/forms")> | undefined

function loadForms(): Promise<typeof import("@vite-hub/forms")> {
  return formsModule ??= import("@vite-hub/forms")
}

interface PeekedRpc {
  method: string
  params: Record<string, unknown> | undefined
}

async function peekRpcRequest(request: Request): Promise<{ forward: Request, rpc: PeekedRpc | undefined }> {
  if (request.method !== "POST" || !request.body) return { forward: request, rpc: undefined }
  const contentLength = Number(request.headers.get("content-length"))
  if (Number.isFinite(contentLength) && contentLength > maxPeekBytes) return { forward: request, rpc: undefined }
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let bytes = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) {
        text += decoder.decode()
        break
      }
      bytes += chunk.value.byteLength
      if (bytes > maxPeekBytes) {
        await reader.cancel().catch(() => undefined)
        return {
          forward: new Request(request.url, { body: new Uint8Array(maxPeekBytes + 1), headers: request.headers, method: "POST", signal: request.signal }),
          rpc: undefined,
        }
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
  }
  catch {
    return {
      forward: new Request(request.url, { body: "", headers: request.headers, method: "POST", signal: request.signal }),
      rpc: undefined,
    }
  }
  finally {
    reader.releaseLock()
  }
  let rpc: PeekedRpc | undefined
  try {
    const parsed: unknown = JSON.parse(text)
    if (isRecord(parsed) && typeof parsed.method === "string") {
      rpc = { method: parsed.method, params: isRecord(parsed.params) ? parsed.params : undefined }
    }
  }
  catch {
    rpc = undefined
  }
  return {
    forward: new Request(request.url, { body: text, headers: request.headers, method: "POST", signal: request.signal }),
    rpc,
  }
}

function toolJsonSchema(schema: McpToolInput, direction: "input" | "output"): Record<string, unknown> {
  const cache = direction === "input" ? inputJsonSchemas : outputJsonSchemas
  const cached = cache.get(schema)
  if (cached) return cached
  const projected = { ...standardJsonSchema(schema, direction), type: "object" }
  cache.set(schema, projected)
  return projected
}

function securitySchemes(definition: McpToolDefinition, optional: boolean): McpSecurityScheme[] {
  const oauth2: McpSecurityScheme = { type: "oauth2", ...(definition.scopes?.length ? { scopes: definition.scopes } : {}) }
  return optional && definition.access === "public" ? [{ type: "noauth" }, oauth2] : [oauth2]
}

function listedTool(name: string, definition: McpToolDefinition, schemes: McpSecurityScheme[] | undefined): McpTool {
  const meta = schemes ? { ...definition._meta, securitySchemes: schemes } : definition._meta
  return {
    name,
    ...(definition.title ? { title: definition.title } : {}),
    description: definition.description,
    inputSchema: definition.input ? toolJsonSchema(definition.input, "input") : emptyObjectSchema,
    ...(definition.output ? { outputSchema: toolJsonSchema(definition.output, "output") } : {}),
    ...(definition.annotations ? { annotations: definition.annotations } : {}),
    ...(meta ? { _meta: meta } : {}),
    ...(schemes ? { securitySchemes: schemes } : {}),
    ...(definition.scopes?.length ? { scopes: definition.scopes } : {}),
    handler: unlistedToolHandler,
  }
}

interface CachedListedTool {
  name: string
  title: string | undefined
  description: string
  input: McpToolInput | undefined
  output: McpToolInput | undefined
  annotations: McpToolDefinition["annotations"]
  _meta: McpToolDefinition["_meta"]
  access: McpToolDefinition["access"]
  scopes: McpToolDefinition["scopes"]
  tool: McpTool
}

interface McpRequestScope {
  event: H3Event
  context: () => Promise<McpToolContext>
  hooks: McpHooks<unknown> | undefined
  elicitationUnsupportedHost: string | undefined
  refuse?: (tool: string, definition: McpToolDefinition) => (() => McpToolResult) | undefined
}

function elicitFor(name: string, call: McpToolCallContext, unsupportedHost: string | undefined): McpToolHandlerContext["elicit"] {
  return async (form, { message }) => {
    if (unsupportedHost && !call.anyInstance) throw mcpErrorDiagnostics.MCP_ELICITATION_HOST_UNSUPPORTED({ host: unsupportedHost, tool: name })
    if (!call.canElicit) throw mcpErrorDiagnostics.MCP_ELICITATION_CLIENT_UNSUPPORTED({ tool: name })
    const { readElicitation, toElicitation } = await loadForms()
    return await readElicitation(form, await call.elicit(toElicitation(form, { message })))
  }
}

async function runTool(name: string, definition: McpToolDefinition, input: unknown, scope: McpRequestScope, call: McpToolCallContext): Promise<{ caller?: unknown, durationMs: number, error?: { value: unknown }, result: McpToolResult }> {
  let caller: unknown
  let started = performance.now()
  let inHandler = false
  try {
    const context: McpToolHandlerContext = { ...await scope.context(), ...(call.meta ? { meta: call.meta } : {}), elicit: elicitFor(name, call, scope.elicitationUnsupportedHost) }
    caller = context.caller
    started = performance.now()
    inHandler = true
    // SAFETY: The schema of the definition accepted the input, so it has the type that the handler declares.
    const returned = await (definition.handler as (value: unknown, context: McpToolHandlerContext) => unknown)(input, context)
    inHandler = false
    const result = definition.output ? await checkedToolResult(name, definition.output, returned) : toMcpToolResult(returned)
    return { caller, durationMs: performance.now() - started, result }
  }
  catch (error) {
    if (call.inputRequired()) throw error
    const message = inHandler ? mcpToolErrorMessage(error) : undefined
    const result = message === undefined ? failure(name, error) : toolError(message)
    return { caller, durationMs: performance.now() - started, error: { value: error }, result }
  }
}

function toCallableTool(name: string, definition: McpToolDefinition, scope: McpRequestScope): McpTool {
  const base = {
    name,
    description: definition.description,
    inputSchema: emptyObjectSchema,
    ...(definition.scopes?.length ? { scopes: definition.scopes } : {}),
  }
  const refused = scope.refuse?.(name, definition)
  if (refused) return { ...base, handler: async () => refused() }
  let validatedInput: unknown
  let validationFailure: { error: unknown } | undefined
  const inputSchema = definition.input
  return {
    ...base,
    ...(inputSchema
      ? {
          async validate(arguments_) {
            validatedInput = arguments_
            try {
              const result = await inputSchema["~standard"].validate(arguments_)
              if (result.issues) return issuesText(name, result.issues)
              validatedInput = result.value
            }
            catch (error) {
              validationFailure = { error }
            }
          },
        }
      : {}),
    async handler(rawInput, toolCall) {
      if (validationFailure) return failure(name, validationFailure.error)
      const input = inputSchema ? validatedInput : rawInput
      const call = await runTool(name, definition, input, scope, toolCall)
      if (toolCall.inputRequired()) return call.result
      if (scope.hooks?.onToolCall) {
        try {
          await scope.hooks.onToolCall({
            name,
            input,
            caller: call.caller,
            event: scope.event,
            ...(toolCall.meta ? { meta: toolCall.meta } : {}),
            durationMs: call.durationMs,
            result: call.result,
            ...(call.error ? { error: call.error.value } : {}),
          })
        }
        catch (error) {
          console.error(`[vitehub] onToolCall failed for MCP tool ${name}:`, error)
        }
      }
      const thrown = call.error?.value
      if (toolCall.stateless && thrown instanceof Error && thrown.name === "MCP_ELICITATION_CLIENT_UNSUPPORTED") throw mcpElicitationMissing(`${thrown.name}: ${thrown.message}`)
      return call.result
    },
  }
}

function methodFailure(kind: "prompt" | "resource", name: string, error: unknown): unknown {
  if (mcpMethodRpcCode(error) !== undefined) return error
  if (isClientError(error)) return mcpArgumentsInvalid(error.message, error)
  console.error(`[vitehub] MCP ${kind} ${name} failed:`, error)
  return mcpMethodFailed(name, error)
}

function promptArguments(definition: McpPromptDefinition): McpPromptArgument[] {
  const schema = definition.input ? standardJsonSchema(definition.input, "input") : undefined
  const properties = isRecord(schema?.properties) ? schema.properties : {}
  const required = Array.isArray(schema?.required) ? schema.required : []
  return Object.entries(properties).map(([name, property]) => ({
    name,
    ...(isRecord(property) && typeof property.title === "string" ? { title: property.title } : {}),
    ...(isRecord(property) && typeof property.description === "string" ? { description: property.description } : {}),
    required: required.includes(name),
  }))
}

function toMcpPromptResult(value: unknown): McpPromptResult {
  if (typeof value === "string") return { messages: [{ role: "user", content: { type: "text", text: value } }] }
  // SAFETY: The prompt definition types the handler's return value as messages or a prompt result.
  if (Array.isArray(value)) return { messages: value as McpPromptResult["messages"] }
  return value as McpPromptResult
}

function listedPrompt(name: string, definition: McpPromptDefinition): Omit<McpPrompt, "get"> {
  const arguments_ = promptArguments(definition)
  return {
    name,
    ...(definition.title ? { title: definition.title } : {}),
    ...(definition.description ? { description: definition.description } : {}),
    ...(arguments_.length ? { arguments: arguments_ } : {}),
  }
}

function toMcpPrompt(listed: Omit<McpPrompt, "get">, definition: McpPromptDefinition, scope: McpRequestScope): McpPrompt {
  const { name } = listed
  return {
    ...listed,
    async get(raw) {
      let input: unknown = raw
      try {
        if (definition.input) {
          const result = await definition.input["~standard"].validate(raw)
          if (result.issues) throw mcpArgumentsInvalid(issuesText(name, result.issues))
          input = result.value
        }
        // SAFETY: Prompt schema validation guarantees input matches the prompt handler's declared argument type.
        return toMcpPromptResult(await (definition.handler as (value: unknown, context: McpToolContext) => unknown)(input, await scope.context()))
      }
      catch (error) {
        throw methodFailure("prompt", name, error)
      }
    },
  }
}

function toMcpResourceContents(uri: string, definition: McpResourceDefinition, value: McpResourceValue): McpResourceContents[] | undefined {
  if (value === undefined || value === null) return undefined
  const fields = { ...(definition.mimeType ? { mimeType: definition.mimeType } : {}), ...(definition._meta ? { _meta: definition._meta } : {}) }
  if (typeof value === "string") return [{ uri, ...fields, text: value }]
  if (value instanceof Uint8Array) return [{ uri, ...fields, blob: bytesToBase64(value) }]
  return value.contents
}

function listedResource(name: string, definition: McpResourceDefinition): McpResource {
  return {
    name,
    ...(definition.title ? { title: definition.title } : {}),
    ...(definition.description ? { description: definition.description } : {}),
    ...(definition.mimeType ? { mimeType: definition.mimeType } : {}),
    ...(definition._meta ? { _meta: definition._meta } : {}),
    ...(definition.uri === undefined ? { uriTemplate: definition.uriTemplate } : { uri: definition.uri }),
    read: unlistedResourceRead,
  }
}

function toMcpResource(name: string, definition: McpResourceDefinition, scope: McpRequestScope): McpResource {
  const fields = {
    name,
    ...(definition.title ? { title: definition.title } : {}),
    ...(definition.description ? { description: definition.description } : {}),
    ...(definition.mimeType ? { mimeType: definition.mimeType } : {}),
    ...(definition._meta ? { _meta: definition._meta } : {}),
  }
  const list = definition.list
  return {
    ...fields,
    ...(definition.uri === undefined ? { uriTemplate: definition.uriTemplate } : { uri: definition.uri }),
    ...(list
      ? {
          list: async () => {
            try {
              return (await list(await scope.context())).map(resource => ({ ...resource, name: resource.name ?? resource.uri }))
            }
            catch (error) {
              throw methodFailure("resource", name, error)
            }
          },
        }
      : {}),
    async read(uri, variables) {
      try {
        return toMcpResourceContents(uri, definition, await definition.handler(uri, { ...await scope.context(), variables }))
      }
      catch (error) {
        throw methodFailure("resource", name, error)
      }
    },
  }
}

function resolveServerInfo(info: McpServerInfo, request: Request): McpServerInfo {
  const relative = (value: string | undefined) => value?.startsWith("/") && !value.startsWith("//")
  if (!relative(info.websiteUrl) && !info.icons?.some(icon => relative(icon.src))) return info
  const origin = applicationRequestOrigin(request)
  const absolute = (value: string) => relative(value) ? `${origin}${value}` : value
  return {
    ...info,
    ...(info.websiteUrl ? { websiteUrl: absolute(info.websiteUrl) } : {}),
    ...(info.icons ? { icons: info.icons.map(icon => ({ ...icon, src: absolute(icon.src) })) } : {}),
  }
}

function resourceMetadata(request: Request, route: string): string {
  return `${applicationRequestOrigin(request)}/.well-known/oauth-protected-resource${route}`
}

function quoted(value: string): string {
  return value.replace(/["\\\r\n]/g, "'")
}

function scopeChallenge(request: Request, route: string, description: string, scopes: readonly string[]): string {
  return `Bearer resource_metadata="${resourceMetadata(request, route)}", error="insufficient_scope", error_description="${quoted(description)}"${scopes.length ? `, scope="${scopes.join(" ")}"` : ""}`
}

function signInResult(request: Request, route: string, text: string, scopes: readonly string[]): McpToolResult {
  return { content: [{ type: "text", text }], isError: true, _meta: { "mcp/www_authenticate": [scopeChallenge(request, route, text, scopes)] } }
}

function refusal(request: Request, route: string, caller: McpToolCaller | undefined, tool: string, definition: McpToolDefinition): (() => McpToolResult) | undefined {
  if (definition.access === "public") return undefined
  const scopes = definition.scopes ?? []
  if (!caller) return () => signInResult(request, route, `Sign in to call ${tool}. Ask the user to connect their account.`, scopes)
  const missing = scopes.filter(entry => !caller.scopes.includes(entry))
  if (missing.length) return () => signInResult(request, route, `Sign in again and approve ${missing.join(" ")} to call ${tool}. Ask the user to reconnect their account.`, scopes)
  return undefined
}

function bearerToken(request: Request): string | undefined {
  return /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]
}

async function cancelRequestBodyQuietly(request: Request): Promise<void> {
  await request.body?.cancel().catch(() => undefined)
}

function unauthorized(request: Request, route: string, error: { code: string, message: string }): Response {
  const metadata = resourceMetadata(request, route)
  const invalid = error.code === "AUTH_MCP_TOKEN_INVALID"
  const challenge = `Bearer resource_metadata="${metadata}"${invalid ? `, error="invalid_token", error_description="${quoted(error.message)}"` : ""}`
  return Response.json({
    code: error.code,
    fix: "Sign in with your MCP client. It starts the OAuth flow from the resource metadata.",
    message: error.message,
  }, { headers: { "cache-control": "no-store", "www-authenticate": challenge }, status: 401 })
}

/**
 * The handler of the app MCP server. Nitro calls it for each request to the route. `serveInProcess()` serves a request
 * that the app made in the same process, such as the calls of an Agent through `appMcp()` of `vite-hub/mcp/agent`.
 */
export interface McpHandler {
  (event: H3Event): Promise<Response>
  /** The route of the server, with the base URL, such as `/mcp`. */
  readonly route: string
  /**
   * Serves the request of the event as `caller`, without a token check. A defined caller is signed in with every scope
   * that the tools declare. An `undefined` caller is anonymous: when the server checks tokens, it gets only the
   * definitions with `access: "public"`. `resolveCaller` of `server/mcp.ts` still maps the caller.
   */
  serveInProcess(event: H3Event, caller: McpToolCaller | undefined): Promise<Response>
}

interface McpServeAs {
  caller: McpToolCaller | undefined
}

/**
 * The handler of the app MCP server: stateless Streamable HTTP with JSON answers, one tool, prompt, or resource per
 * file. With `verify`, a request without a valid access token gets a `401` that names the protected resource metadata.
 * With `optional`, a request without a token is anonymous instead, and only an invalid token gets the `401`.
 */
export function createMcpHandler(options: McpHandlerOptions): McpHandler {
  const optional = Boolean(options.verify && options.optional)
  const publicOnly = options.route === options.publicRoute
  if (!options.publicRoute && !optional) {
    const named = Object.entries(options.tools).filter(([, definition]) => definition.access !== undefined).map(([name]) => name)
    if (named.length) {
      throw mcpErrorDiagnostics.MCP_R0001({ message: `[vitehub] The MCP tools ${named.map(name => JSON.stringify(name)).join(", ")} set access, but the MCP server at ${JSON.stringify(options.route)} has no publicRoute and its auth is not "optional".` })
    }
  }
  const { icons, ...info } = options.serverInfo ?? {}
  const name = info.name ?? options.name
  const serverInfo: McpServerInfo = { ...info, name, title: info.title ?? name, version: info.version ?? "1", ...(icons?.length ? { icons } : {}) }
  const instructions = options.instructions ?? defaultInstructions
  const listedCache = new WeakMap<McpToolDefinition, CachedListedTool>()
  const cachedListedTool = (name: string, definition: McpToolDefinition): McpTool => {
    const cached = listedCache.get(definition)
    if (
      cached
      && cached.name === name
      && cached.title === definition.title
      && cached.description === definition.description
      && cached.input === definition.input
      && cached.output === definition.output
      && cached.annotations === definition.annotations
      && cached._meta === definition._meta
      && cached.access === definition.access
      && cached.scopes === definition.scopes
      && Boolean(cached.tool.scopes) === Boolean(definition.scopes?.length)
    ) {
      const schemes = cached.tool.securitySchemes
      if (schemes && definition._meta) return { ...cached.tool, _meta: { ...definition._meta, securitySchemes: schemes } }
      return cached.tool
    }
    const tool = listedTool(name, definition, options.verify ? securitySchemes(definition, optional) : undefined)
    listedCache.set(definition, {
      name,
      title: definition.title,
      description: definition.description,
      input: definition.input,
      output: definition.output,
      annotations: definition.annotations,
      _meta: definition._meta,
      access: definition.access,
      scopes: definition.scopes,
      tool,
    })
    return tool
  }
  const isPublic = (entry: { definition: { access?: "public" } }) => entry.definition.access === "public"
  const staticTools = Object.entries(options.tools).map(([name, definition]) => ({ definition, name }))
  const staticToolMap = new Map(staticTools.map(entry => [entry.name, entry.definition]))
  const allPrompts = Object.entries(options.prompts ?? {}).map(([name, definition]) => ({ definition, listed: listedPrompt(name, definition) }))
  const allPromptsMap = new Map(allPrompts.map(entry => [entry.listed.name, entry]))
  const allListedPrompts: readonly McpPrompt[] = allPrompts.map(entry => ({ ...entry.listed, get: unlistedPromptGet }))
  const allResources = Object.entries(options.resources ?? {}).map(([name, definition]) => ({ definition, name }))
  const fixedResources = new Map<string, Array<typeof allResources[number]>>()
  const templateResources: Array<typeof allResources[number]> = []
  const allListedResources: McpResource[] = []
  let hasDynamicResourceList = false
  for (const entry of allResources) {
    if (entry.definition.uri !== undefined) {
      const bucket = fixedResources.get(entry.definition.uri)
      if (bucket) bucket.push(entry)
      else fixedResources.set(entry.definition.uri, [entry])
    }
    else {
      templateResources.push(entry)
    }
    if (entry.definition.list) hasDynamicResourceList = true
    allListedResources.push(listedResource(entry.name, entry.definition))
  }
  const declaredScopes = [...new Set(staticTools.flatMap(tool => tool.definition.scopes ?? []))]
  const hooks = options.hooks
  const resolveTools = hooks?.resolveTools?.bind(hooks)
  const onRequest = hooks?.onRequest?.bind(hooks)
  const perRequest = options.verify || resolveTools || hooks?.resolveCaller
  const cache = options.cacheTtlMs ? { cacheScope: perRequest ? "private" as const : "public" as const, ttlMs: options.cacheTtlMs } : undefined
  const serve = async (event: H3Event, inProcess?: McpServeAs): Promise<Response> => {
    const request = event.req
    let caller: McpToolCaller | undefined
    let anonymous = false
    if (inProcess) {
      caller = inProcess.caller && { ...inProcess.caller, scopes: [...new Set([...inProcess.caller.scopes, ...declaredScopes])] }
      anonymous = !caller && Boolean(options.verify)
    }
    else if (options.verify) {
      const [error, verified] = await options.verify(request)
      caller = verified
      anonymous = optional && error?.code === "AUTH_MCP_TOKEN_MISSING"
      if (error && !anonymous) {
        const verifyToken = hooks?.verifyToken
        const token = error.code === "AUTH_MCP_TOKEN_INVALID" && verifyToken ? bearerToken(request) : undefined
        caller = token ? await verifyToken?.({ event, token }) : undefined
        if (!caller) {
          await cancelRequestBodyQuietly(request)
          return unauthorized(request, options.route, token ? { code: "AUTH_MCP_TOKEN_INVALID", message: "The token is not an access token of this server, and verifyToken did not accept it." } : error)
        }
      }
    }
    const { forward, rpc } = await peekRpcRequest(request)
    if (forward !== request) setApplicationRequestOrigin(forward, applicationRequestOrigin(request))
    const calledToolName = rpc?.method === "tools/call" && typeof rpc.params?.name === "string" ? rpc.params.name : undefined
    const signedIn = caller
    let context: Promise<McpToolContext> | undefined
    let resolved: { caller: McpToolContext["caller"] } | undefined
    const scope: McpRequestScope = {
      event,
      hooks,
      elicitationUnsupportedHost: options.elicitationUnsupportedHost,
      context: () => context ??= (async () => {
        // SAFETY: `McpCaller` is the type that `resolveCaller` returns, or the signed-in caller without it.
        const resolvedCaller = (hooks?.resolveCaller ? await hooks.resolveCaller({ caller, event }) : caller) as McpToolContext["caller"]
        resolved = { caller: resolvedCaller }
        return { event, caller: resolvedCaller }
      })(),
      ...(optional && !inProcess ? { refuse: (tool: string, definition: McpToolDefinition) => refusal(request, options.route, signedIn, tool, definition) } : {}),
    }
    const onlyPublic = anonymous || publicOnly
    const filterPublicTools = publicOnly || Boolean(inProcess && anonymous)
    const requestTools: McpToolsResolver = resolveTools
      ? async (method) => {
          try {
            const { caller: resolved } = await scope.context()
            const definitions = await resolveTools({ caller: resolved, event, method, tools: options.tools })
            if (method === "tools/call" && calledToolName !== undefined) {
              if (!Object.hasOwn(definitions, calledToolName)) return []
              const definition = definitions[calledToolName]!
              if (filterPublicTools && definition.access !== "public") return []
              return [toCallableTool(calledToolName, definition, scope)]
            }
            const result: McpTool[] = []
            for (const [name, definition] of Object.entries(definitions)) {
              if (filterPublicTools && definition.access !== "public") continue
              result.push(method === "tools/list" ? cachedListedTool(name, definition) : toCallableTool(name, definition, scope))
            }
            return result
          }
          catch (error) {
            throw isClientError(error) ? mcpArgumentsInvalid(error.message, error) : error
          }
        }
      : async (method) => {
          if (method === "tools/call" && calledToolName !== undefined) {
            const definition = staticToolMap.get(calledToolName)
            if (!definition || (filterPublicTools && definition.access !== "public")) return []
            return [toCallableTool(calledToolName, definition, scope)]
          }
          const selected = filterPublicTools ? staticTools.filter(isPublic) : staticTools
          return method === "tools/list"
            ? selected.map(({ name, definition }) => cachedListedTool(name, definition))
            : selected.map(({ name, definition }) => toCallableTool(name, definition, scope))
        }
    let requestPrompts: readonly McpPrompt[] | undefined
    if (allPrompts.length) {
      if (rpc?.method === "prompts/get") {
        const promptName = typeof rpc.params?.name === "string" ? rpc.params.name : undefined
        const candidate = promptName !== undefined ? allPromptsMap.get(promptName) : undefined
        const match = candidate && (!onlyPublic || candidate.definition.access === "public") ? candidate : undefined
        if (match) {
          requestPrompts = [toMcpPrompt(match.listed, match.definition, scope)]
        }
        else if (!onlyPublic || allPrompts.some(isPublic)) {
          requestPrompts = [{ get: unlistedPromptGet, name: `${promptName ?? ""}\0` }]
        }
      }
      else if (rpc) {
        const listed = onlyPublic ? allListedPrompts.filter((_, index) => allPrompts[index]!.definition.access === "public") : allListedPrompts
        if (listed.length) requestPrompts = listed
      }
      else {
        const visible = onlyPublic ? allPrompts.filter(isPublic) : allPrompts
        if (visible.length) requestPrompts = visible.map(prompt => toMcpPrompt(prompt.listed, prompt.definition, scope))
      }
    }
    let requestResources: readonly McpResource[] | undefined
    if (allResources.length) {
      if (rpc?.method === "resources/read") {
        const uri = typeof rpc.params?.uri === "string" ? rpc.params.uri : undefined
        const fixedCandidates = uri !== undefined ? fixedResources.get(uri) : undefined
        let match = fixedCandidates?.find(entry => !onlyPublic || entry.definition.access === "public")
        if (!match && uri !== undefined) {
          match = templateResources.find(entry => (!onlyPublic || entry.definition.access === "public") && matchMcpUriTemplate(entry.definition.uriTemplate!, uri) !== undefined)
        }
        if (match) {
          requestResources = [toMcpResource(match.name, match.definition, scope)]
        }
        else if (!onlyPublic || allResources.some(isPublic)) {
          requestResources = emptyResourceSentinel
        }
      }
      else if (rpc?.method === "resources/list") {
        if (!onlyPublic && !hasDynamicResourceList) {
          requestResources = allListedResources
        }
        else {
          const listed: McpResource[] = []
          for (let index = 0; index < allResources.length; index += 1) {
            const entry = allResources[index]!
            if (onlyPublic && entry.definition.access !== "public") continue
            listed.push(entry.definition.list ? toMcpResource(entry.name, entry.definition, scope) : allListedResources[index]!)
          }
          if (listed.length) requestResources = listed
        }
      }
      else if (rpc) {
        const listed = onlyPublic ? allListedResources.filter((_, index) => allResources[index]!.definition.access === "public") : allListedResources
        if (listed.length) requestResources = listed
      }
      else {
        const visible = onlyPublic ? allResources.filter(isPublic) : allResources
        if (visible.length) requestResources = visible.map(({ name, definition }) => toMcpResource(name, definition, scope))
      }
    }
    return serveMcp(forward, {
      instructions,
      ...(options.allowedOrigins ? { allowedOrigins: options.allowedOrigins } : {}),
      ...(onRequest ? { observe: (observed: McpObservedRequest) => onRequest({ ...observed, event, caller: hooks?.resolveCaller ? resolved?.caller : caller }) } : {}),
      serverInfo: resolveServerInfo(serverInfo, request),
      ...(cache ? { cache } : {}),
      tools: requestTools,
      ...(caller ? { principal: JSON.stringify([caller.user.id, caller.clientId]) } : {}),
      ...(requestPrompts ? { prompts: requestPrompts } : {}),
      ...(requestResources ? { resources: requestResources } : {}),
      ...(hooks?.skills ? { skills: hooks.skills } : {}),
      ...(caller && !optional && !inProcess ? { scopes: caller.scopes, challenge: async (missing: readonly string[]) => scopeChallenge(request, options.route, `Sign in again and approve ${missing.join(" ")}.`, missing) } : {}),
    })
  }
  return Object.assign((event: H3Event) => serve(event), {
    route: options.route,
    serveInProcess: (event: H3Event, caller: McpToolCaller | undefined) => serve(event, { caller }),
  })
}

/** The middleware that answers the OAuth discovery documents of `mcpOAuth()` at the origin root. */
export function createMcpOAuthDiscoveryHandler(serve: (request: Request) => Promise<Response | undefined>): (event: H3Event) => Promise<Response | undefined> {
  return async (event) => {
    if (!event.url.pathname.startsWith("/.well-known/")) return undefined
    return await serve(event.req)
  }
}

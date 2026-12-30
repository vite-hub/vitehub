import { isRecord } from "@vite-hub/internal/object"
import { abortable } from "@vite-hub/internal/abort"
import { isLocalHostname } from "@vite-hub/internal/loopback"
import { privateDestination } from "@vite-hub/runtime/internal/egress"

import { isApiKeyProvider } from "./api-key.ts"
import { isBlueskyProvider } from "./bluesky.ts"
import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { providerApis } from "./catalog.ts"
import { isFederatedProvider } from "./federated.ts"

import { isConnectionReadMethod } from "./types.ts"
import type { RequestScheduler } from "./requests.ts"
import type { ConnectionApproval, ConnectionDefinition, ConnectionFederatedProvider } from "./types.ts"

type SendRequest = Awaited<ReturnType<ConnectionFederatedProvider["connect"]>>

const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

const MCP_READ_METHODS = new Set([
  "initialize", "notifications/initialized", "ping", "tools/list",
  "resources/list", "resources/templates/list", "resources/read",
  "prompts/list", "prompts/get", "completion/complete",
  "tasks/list", "tasks/get", "tasks/result",
])

function mcpMessage(method: string, body: unknown) {
  if (method !== "POST" || typeof body !== "string") return
  try {
    const message: unknown = JSON.parse(body)
    if (isRecord(message) && message.jsonrpc === "2.0") return message
  }
  catch {
    return undefined
  }
}

export function isMcpRead(method: string, body: unknown): boolean {
  const message = mcpMessage(method, body)
  return typeof message?.method === "string" && MCP_READ_METHODS.has(message.method)
}

export function mcpToolName(method: string, body: unknown): string | undefined {
  const message = mcpMessage(method, body)
  if (message?.method === "tools/call" && isRecord(message.params) && typeof message.params.name === "string") return message.params.name
}

function redirectMethod(method: string, status: number): string | undefined {
  if (isConnectionReadMethod(method)) return status === 303 && method === "OPTIONS" ? "GET" : method
  if (status === 303 || ((status === 301 || status === 302) && method === "POST")) return "GET"
}

export type StartProviderAttempt = (start: () => Promise<Response>, signal: RequestInit["signal"]) => Promise<Response>

interface ParsedMcpEndpoint {
  origin: string
  pathname: string
}

function parseMcpEndpoint(endpoint: string): ParsedMcpEndpoint {
  const parsed = new URL(endpoint)
  return { origin: parsed.origin, pathname: parsed.pathname.replace(/\/+$/, "") }
}

function matchesParsedMcp(declared: ParsedMcpEndpoint | undefined, url: string | URL): boolean {
  if (!declared) return false
  const target = url instanceof URL ? url : new URL(url)
  return target.origin === declared.origin && target.pathname.replace(/\/+$/, "") === declared.pathname
}

/** Whether `url` is the provider's `mcp` endpoint. Trailing slashes and the query do not count. */
export function isMcpEndpoint(endpoint: string | undefined, url: string): boolean {
  return endpoint ? matchesParsedMcp(parseMcpEndpoint(endpoint), url) : false
}

/** The origins that a Connection may send its credential to. */
export function connectionOrigins(definition: ConnectionDefinition): Set<string> {
  const { provider } = definition
  const origins = new Set(Object.values(providerApis(definition)).map(catalog => new URL(catalog.rootUrl).origin))
  if (isApiKeyProvider(provider) || isFederatedProvider(provider)) {
    for (const origin of provider.origins) origins.add(origin)
  }
  if (provider.mcp) origins.add(new URL(provider.mcp).origin)
  return origins
}

/** Own credential destinations and headers for both catalog and raw requests. */
export function createConnectionTransport(name: string, definition: ConnectionDefinition, request: typeof fetch, scheduler: RequestScheduler) {
  const provider = definition.provider
  const header = isApiKeyProvider(provider) ? provider.header : "authorization"
  const policy = provider.requests ? scheduler.resolve(name, provider.requests) : undefined
  const mcpEndpoint = provider.mcp ? parseMcpEndpoint(provider.mcp) : undefined
  const allowedOrigins = connectionOrigins(definition)

  function prepare(url: string | URL, input?: RequestInit["headers"]): Record<string, string> {
    const { origin, username, password } = url instanceof URL ? url : new URL(url)
    if (username || password) {
      const cause = connectionsErrorDiagnostics.CONNECTIONS_INVALID_URL_CREDENTIALS()
      throw Object.assign(new TypeError(cause.message, { cause }), { code: cause.code })
    }
    if (!allowedOrigins.has(origin)) {
      throw connectionsErrorDiagnostics.CONNECTIONS_ORIGIN_NOT_ALLOWED({ connection: name, origin })
    }
    const headers = new Headers(input)
    headers.delete("authorization")
    headers.delete(header)
    headers.delete("set-cookie")
    if (isFederatedProvider(provider)) {
      headers.delete("x-amz-content-sha256")
      headers.delete("x-amz-date")
      headers.delete("x-amz-security-token")
    }
    return Object.fromEntries(headers)
  }

  async function send(url: string, token: { accessToken: string, address?: { mcp?: string }, tokenType: string } | undefined, init: RequestInit & { writeState?: { approved: boolean, redirected: boolean }, json?: boolean, prepared?: boolean }, startAttempt?: StartProviderAttempt): Promise<Response> {
    const { writeState, json, prepared, ...requestInit } = init
    const headers = new Headers(prepared ? requestInit.headers : prepare(url, requestInit.headers))
    if (!headers.has("accept")) headers.set("accept", "application/json")
    if (token) {
      const scheme = isApiKeyProvider(provider) ? provider.scheme : token.tokenType === "bearer" ? "Bearer" : token.tokenType
      headers.set(header, scheme ? `${scheme} ${token.accessToken}` : token.accessToken)
    }
    if (json && init.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json")
    const write = !isConnectionReadMethod(requestInit.method ?? "GET")
    const state = writeState ?? (write ? { approved: false, redirected: false } : undefined)
    const authenticated = { ...requestInit, headers }
    const isMcp = matchesParsedMcp(mcpEndpoint, url)
    const dispatch = async (attempt: RequestInit) => {
      const signed = isFederatedProvider(provider)
        ? await abortable(attempt.signal ?? undefined, "The provider request was aborted.", () => provider.connect(request))
        : undefined
      if (isMcp) return await sendMcp(url, attempt, signed ?? request, state, startAttempt)
      const excludeMcp = mcpEndpoint && token?.address && !token.address.mcp ? mcpEndpoint : undefined
      const start = () => excludeMcp || write || signed || isApiKeyProvider(provider) || isBlueskyProvider(provider) ? followRedirects(url, attempt, state, signed, excludeMcp) : request(url, attempt)
      return await (startAttempt ? startAttempt(start, attempt.signal) : start())
    }
    return await (policy && !isMcp ? scheduler.send(state?.approved ? { ...policy, methods: [] } : policy, authenticated, dispatch, state) : dispatch(authenticated))
  }

  async function sendMcp(url: string, init: RequestInit, sendOwn: SendRequest, state: { redirected: boolean } | undefined, startAttempt?: StartProviderAttempt): Promise<Response> {
    const target = new URL(url)
    if (privateDestination(target) && !(target.protocol === "http:" && isLocalHostname(target.hostname))) throw connectionsErrorDiagnostics.CONNECTIONS_ORIGIN_NOT_ALLOWED({ connection: name, origin: target.origin })
    const deadline = AbortSignal.timeout(30_000)
    const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline
    const start = () => followMcp(url, { ...init, signal }, sendOwn, state)
    const response = await abortable(signal, "The MCP request was aborted.", () => startAttempt ? startAttempt(start, signal) : start())
    if (!response.body) return response
    let bytes = 0
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength
        if (bytes > 8 * 1024 * 1024) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "size" })
        controller.enqueue(chunk)
      },
    }), { signal })
    const limited = new Response(body, response)
    Object.defineProperties(limited, { url: { value: response.url }, redirected: { value: response.redirected } })
    return limited
  }

  async function followMcp(url: string, init: RequestInit, sendOwn: SendRequest, state: { redirected: boolean } | undefined): Promise<Response> {
    if (init.redirect && init.redirect !== "follow") return await sendOwn(url, init)
    let target = new URL(url)
    let current = init
    for (let hop = 0; ; hop += 1) {
      const response = await sendOwn(target.toString(), { ...current, redirect: "manual" })
      const location = response.headers.get("location")
      if (!REDIRECT_STATUSES.has(response.status) || !location || hop === MAX_REDIRECTS) return response
      const next = new URL(location, target)
      if (next.username || next.password || !matchesParsedMcp(mcpEndpoint, next)) return response
      const method = (current.method ?? "GET").toUpperCase()
      const nextMethod = (response.status === 307 || response.status === 308) && isMcpRead(method, current.body) ? method : redirectMethod(method, response.status)
      if (!nextMethod) return response
      await response.body?.cancel().catch(() => undefined)
      if (state) state.redirected = true
      if (nextMethod !== method) {
        const headers = new Headers(current.headers)
        headers.delete("content-type")
        headers.delete("content-length")
        current = { ...current, body: undefined, headers, method: "GET" }
      }
      target = next
    }
  }

  async function followRedirects(url: string, init: RequestInit, state: { redirected: boolean } | undefined, sendOwn: SendRequest = request, excludeMcp?: ParsedMcpEndpoint): Promise<Response> {
    if (init.redirect && init.redirect !== "follow") return await sendOwn(url, init)
    const origin = new URL(url).origin
    let target = new URL(url)
    let current = init
    let crossed = false
    for (let hop = 0; ; hop += 1) {
      crossed ||= target.origin !== origin
      if (!crossed && matchesParsedMcp(excludeMcp, target)) {
        throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey: isApiKeyProvider(provider), connection: name, problem: "address" })
      }
      const headers = new Headers(current.headers)
      if (crossed) {
        headers.delete(header)
        for (const credentialHeader of ["authorization", "cookie", "proxy-authorization", "set-cookie"]) headers.delete(credentialHeader)
      }
      const response = await (crossed ? request : sendOwn)(target.toString(), { ...current, headers, redirect: "manual" })
      const location = response.headers.get("location")
      if (!REDIRECT_STATUSES.has(response.status) || !location || hop === MAX_REDIRECTS) return response
      const next = new URL(location, target)
      if (next.username || next.password || (privateDestination(next) && !(isLocalHostname(new URL(origin).hostname) && isLocalHostname(next.hostname)))) return response
      const method = (current.method ?? "GET").toUpperCase()
      const nextMethod = redirectMethod(method, response.status)
      if (!nextMethod) return response
      await response.body?.cancel().catch(() => undefined)
      if (nextMethod !== method) {
        if (state) state.redirected = true
        headers.delete("content-type")
        headers.delete("content-length")
        current = { ...current, body: undefined, headers, method: "GET" }
      }
      else {
        current = { ...current, headers }
      }
      target = next
    }
  }

  return { prepare, send }
}

export function legacyToolMatcher(definition: (name: string) => Promise<ConnectionDefinition>) {
  return async ({ input, name }: ConnectionApproval) => {
    if (!isRecord(input) || input.kind !== "fetch" || typeof input.url !== "string" || typeof input.method !== "string") return false
    if (mcpToolName(input.method, input.body) === undefined) return false
    const loaded = await definition(name).catch(() => undefined)
    return loaded && isMcpEndpoint(loaded.provider.mcp, input.url)
  }
}

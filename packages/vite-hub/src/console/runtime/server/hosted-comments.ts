import { consolePublicKeyPrefix, readConsolePublicKey } from "@vite-hub/internal/console-signature"
import { isLocalHostname } from "@vite-hub/internal/loopback"
import { injectViteHubPageScript, stripViteHubPageConditions } from "@vite-hub/internal/runtime/page-tools"
import { hostedCommentsLoader, viteHubBasePath } from "@vite-hub/internal/runtime/page-tools-shared"
import { forwardedRequestOrigin, matchesPublicOrigin } from "@vite-hub/internal/runtime/request-origin"
import { configuredConsoleOrigin } from "@vite-hub/runtime/internal/console"
import { configuredPublicOrigins } from "@vite-hub/runtime/internal/public-url"

import { consoleRequestEnv } from "./console-signature.ts"

declare const __VITEHUB_APP_BASE_URL__: string | undefined

const hostedCommentsKeyPrefix = `${consolePublicKeyPrefix}CONSOLE_`
const hostedCommentsKeyLength = hostedCommentsKeyPrefix.length + 8
const viteHubPathPattern = /\/_vitehub(?=\/|$)/
const validatedPublicKeys = new Map<string, boolean>()

function isUpperHex8(value: string, start: number): boolean {
  for (let index = start; index < start + 8; index++) {
    const code = value.charCodeAt(index)
    if (!((code >= 48 && code <= 57) || (code >= 65 && code <= 70))) return false
  }
  return true
}

function isValidConsolePublicKey(value: string): boolean {
  const cached = validatedPublicKeys.get(value)
  if (cached !== undefined) return cached
  const valid = readConsolePublicKey(value) !== undefined
  if (validatedPublicKeys.size >= 128) validatedPublicKeys.clear()
  validatedPublicKeys.set(value, valid)
  return valid
}

/**
 * The Console public keys of the app: the values of its `VITEHUB_CONSOLE_KEY_<NAME>` variables. An app with none, or
 * with a malformed one, is not linked, and gets no Hosted Comments.
 */
export function hostedCommentsKeys(env: Readonly<Record<string, unknown>>): string[] {
  const isProcessEnv = env === globalThis.process?.env
  const names = isProcessEnv ? Object.getOwnPropertyNames(env) : Object.keys(env)
  let matches: Array<[string, string]> | undefined
  let singleName: string | undefined
  let singleValue: string | undefined
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!
    if (name.length !== hostedCommentsKeyLength || !name.startsWith(hostedCommentsKeyPrefix)) continue
    if (!isUpperHex8(name, hostedCommentsKeyPrefix.length)) continue
    if (isProcessEnv && !Object.prototype.propertyIsEnumerable.call(env, name)) continue
    const raw: unknown = Reflect.get(env, name)
    if (typeof raw !== "string") continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (!isValidConsolePublicKey(trimmed)) return []
    if (matches) {
      matches.push([name, trimmed])
    }
    else if (singleName === undefined) {
      singleName = name
      singleValue = trimmed
    }
    else {
      matches = [[singleName, singleValue!], [name, trimmed]]
    }
  }
  if (matches) {
    matches.sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)
    return matches.map(entry => entry[1])
  }
  return singleValue === undefined ? [] : [singleValue]
}

function isPagePath(url: string): boolean {
  if (!url.includes("/_vitehub")) return true
  return !viteHubPathPattern.test(new URL(url).pathname)
}

function isLoopback(request: Request): boolean {
  return isLocalHostname(new URL(forwardedRequestOrigin(request)).hostname)
}

export interface HostedCommentsConfig {
  keys: string[]
  consoleOrigin: string
  base: string
}

export interface PreparedHostedCommentsRequest {
  config: HostedCommentsConfig
  request: Request
  ifNoneMatch: string | null
}

function resolveHostedCommentsConfig(request: Request): HostedCommentsConfig | undefined {
  if (!isPagePath(request.url)) return undefined
  if (!request.headers.has("x-nitro-prerender") && (isLoopback(request) || !matchesPublicOrigin(request, configuredPublicOrigins()))) return undefined
  const keys = hostedCommentsKeys(consoleRequestEnv(request))
  if (!keys.length) return undefined
  return {
    keys,
    consoleOrigin: configuredConsoleOrigin(),
    base: viteHubBasePath(typeof __VITEHUB_APP_BASE_URL__ === "undefined" ? undefined : __VITEHUB_APP_BASE_URL__),
  }
}

/**
 * Checks whether Hosted Comments applies to a conditional HTML request and strips upstream revalidation headers only
 * when it does, preserving the caller's `If-None-Match` for derived ETag revalidation after the upstream fetch.
 */
export function prepareHostedCommentsRequest(request: Request): PreparedHostedCommentsRequest | undefined {
  const config = resolveHostedCommentsConfig(request)
  if (!config) return undefined
  const { request: stripped, ifNoneMatch } = stripViteHubPageConditions(request)
  return { config, request: stripped, ifNoneMatch }
}

/**
 * Applies a previously resolved Hosted Comments configuration to a `200 text/html` response, deriving a weak ETag and
 * short-circuiting `304 Not Modified` when `ifNoneMatch` matches.
 */
export function applyHostedComments(
  request: Request,
  response: Response,
  config: HostedCommentsConfig,
  ifNoneMatch?: string | null,
): Promise<Response> {
  if (response.status !== 200 || !(response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")) return Promise.resolve(response)
  return injectViteHubPageScript(
    response,
    nonce => hostedCommentsLoader(config.consoleOrigin, config.keys, config.base, nonce),
    { request, ifNoneMatch },
  )
}

/**
 * Adds the Hosted Comments loader to an HTML page of an app without app Comments, on the public origins of the app and
 * for the prerenderer. In the browser, the loader loads `<console>/hosted-comments.js` only when the page asks for the
 * pill. That script finds the Console project from the public keys of the app, and the Console keeps the comments. Other responses, and every response of an app without Console keys, return unchanged. The Console
 * frame opens only on the project origin, so a page on this computer, such as on a development server, gets no loader.
 */
export async function withHostedComments(request: Request, response: Response, ifNoneMatch?: string | null): Promise<Response> {
  if (response.status !== 200 || !(response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")) return response
  const config = resolveHostedCommentsConfig(request)
  if (!config) return response
  return injectViteHubPageScript(
    response,
    nonce => hostedCommentsLoader(config.consoleOrigin, config.keys, config.base, nonce),
    { request, ifNoneMatch },
  )
}

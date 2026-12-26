import { consolePublicKeyPrefix, readConsolePublicKey } from "@vite-hub/internal/console-signature"
import { isLocalHostname } from "@vite-hub/internal/loopback"
import { injectViteHubPageScript } from "@vite-hub/internal/runtime/page-tools"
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

/**
 * Adds the Hosted Comments loader to an HTML page of an app without app Comments, on the public origins of the app and
 * for the prerenderer. In the browser, the loader loads `<console>/hosted-comments.js` only when the page asks for the
 * pill. That script finds the Console project from the public keys of the app, and the Console keeps the comments. Other responses, and every response of an app without Console keys, return unchanged. The Console
 * frame opens only on the project origin, so a page on this computer, such as on a development server, gets no loader.
 */
export function withHostedComments(request: Request, response: Response): Response {
  if (response.status !== 200 || !(response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")) return response
  if (!isPagePath(request.url)) return response
  if (!request.headers.has("x-nitro-prerender") && (isLoopback(request) || !matchesPublicOrigin(request, configuredPublicOrigins()))) return response
  const keys = hostedCommentsKeys(consoleRequestEnv(request))
  if (!keys.length) return response
  const consoleOrigin = configuredConsoleOrigin()
  const base = viteHubBasePath(typeof __VITEHUB_APP_BASE_URL__ === "undefined" ? undefined : __VITEHUB_APP_BASE_URL__)
  return injectViteHubPageScript(response, nonce => hostedCommentsLoader(consoleOrigin, keys, base, nonce))
}

import { signConsoleRequest } from "@vite-hub/internal/console-signature"
import { operationRpcBase } from "@vite-hub/internal/operation-rpc"

import { operationOfPath, operationRefusal } from "./operation-refusal.ts"

import type { ConsoleCaller, ConsoleSigningKey } from "@vite-hub/internal/console-signature"
import type { OperationRefusalInit } from "./operation-refusal.ts"

const forwardedPath = /^\/_vitehub\/rpc\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const forwardedMethods = new Set(["POST"])
const requestHeaders = ["accept", "content-type", "if-none-match", "x-vitehub-console"]
const responseHeaders = ["cache-control", "etag", "last-modified", "www-authenticate"]

/** Largest file of one call. Files travel as base64 in the JSON body, such as in `media.upload` and `blob.put`. */
export const maxForwardFileBytes = 9 * 1024 * 1024
/** Base64 makes a file a third larger. The other 64 KiB hold the rest of the JSON envelope. */
export const maxForwardBodyBytes = Math.ceil(maxForwardFileBytes / 3) * 4 + 64 * 1024
const tooLarge = (operation: string) => problem(operation, 413, "CONSOLE_FORWARD_TOO_LARGE", "The request body is too large. The Console sends files of up to 9 MiB.")

export interface ForwardTarget {
  /** The project URL: its origin and its application mount, such as `https://app.example.com/portal`. */
  url: string
  /** The signing key of the project link. The project keeps its public key in `VITEHUB_CONSOLE_KEY_<name>`. */
  key: ConsoleSigningKey
  /** The person who calls, and their team. The signature covers it, so the app's `console.authorize` can trust it. */
  caller: ConsoleCaller
}

function problem(operation: string, status: number, code: string, why: string, fix?: string, init?: OperationRefusalInit): Response {
  return operationRefusal(operation, { code, why, ...(fix ? { fix } : {}), status }, init)
}

function upstreamProblem(upstream: URL, status: number, code: string, message: string, fix?: string, init?: OperationRefusalInit): Response {
  if (operationRpcBase(upstream.pathname)) return problem(operationOfPath(upstream.pathname), status, code, message, fix, init)
  return Response.json({ code, ...(fix ? { fix } : {}), message, ok: false, status }, { headers: { "cache-control": "no-store" }, status })
}

function redirectProblem(response: Response, upstream: URL): Response {
  const route = `${upstream.host}${upstream.pathname}`
  const header = response.headers.get("location")
  const location = header ? URL.parse(header, upstream.href) : null
  const access = response.headers.get("www-authenticate")?.startsWith("Cloudflare-Access") || location?.hostname.endsWith(".cloudflareaccess.com")
  if (access) {
    return upstreamProblem(upstream, 502, "CONSOLE_FORWARD_REDIRECT", `Cloudflare Access protects ${route}, so it sent the Console's call to its sign-in page.`, `In Cloudflare Zero Trust, delete the Access application that covers ${route}, or add an Access application for that path with a Bypass policy. The Console signs each call, so the app checks it without Access.`)
  }
  const target = location ? ` to ${location.origin}${location.pathname}` : ""
  return upstreamProblem(upstream, 502, "CONSOLE_FORWARD_REDIRECT", `${upstream.host} answered with a redirect${target}.`, "Link the project with the URL that serves it, such as the address after the redirect.")
}

async function refusesSignatureFormat(response: Response): Promise<boolean> {
  if (response.status !== 401 || !response.headers.get("content-type")?.includes("json")) return false
  const body: unknown = await response.clone().json().catch(() => undefined)
  const failure: unknown = body instanceof Object ? Reflect.get(body, "failure") : undefined
  return failure instanceof Object && Reflect.get(failure, "code") === "CONSOLE_SIGNATURE_INVALID"
    && Reflect.get(failure, "why") === "The `x-vitehub-signature` header is malformed."
}

/**
 * Send one Console call to a project. `path` is the app path after the project prefix, with its query, such as
 * `/_vitehub/rpc/kv.get`. Only the operation RPC goes through. The project's answer comes back with its status and body,
 * and without cookies. The Console contains project content so it cannot execute on the Console origin.
 */
export async function forwardProjectRequest(request: Request, target: ForwardTarget, path: string, send: typeof fetch = fetch): Promise<Response> {
  const operation = operationOfPath(path)
  if (!forwardedMethods.has(request.method)) return problem(operation, 405, "CONSOLE_FORWARD_METHOD", `The Console does not send ${request.method} requests to a project.`)
  const base = new URL(target.url)
  const upstream = new URL(`${base.origin}${base.pathname.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`)
  const appPath = upstream.pathname.slice(base.pathname.replace(/\/+$/, "").length)
  if (upstream.origin !== base.origin || !upstream.pathname.startsWith(base.pathname.replace(/\/+$/, "")) || !forwardedPath.test(appPath)) {
    return problem(operation, 404, "CONSOLE_FORWARD_PATH", "The Console sends only the Operations endpoint calls of a project.")
  }

  let body: ArrayBuffer | undefined
  if (request.method !== "GET" && request.method !== "HEAD") {
    const declared = Number(request.headers.get("content-length") ?? 0)
    if (declared > maxForwardBodyBytes) return tooLarge(operation)
    body = await request.arrayBuffer()
    if (body.byteLength > maxForwardBodyBytes) return tooLarge(operation)
  }

  const headers = new Headers(await signConsoleRequest({ body: body ?? "", caller: target.caller, key: target.key, method: request.method, url: upstream }))
  for (const name of requestHeaders) {
    const value = request.headers.get(name)
    if (value !== null) headers.set(name, value)
  }

  return sendProjectRequest(request, target, upstream, body, headers, send)
}

export async function sendProjectRequest(request: Request, target: ForwardTarget, upstream: URL, body: ArrayBuffer | undefined, headers: Headers, send: typeof fetch = fetch): Promise<Response> {
  let response: Response
  try {
    response = await send(upstream, { body, headers, method: request.method, redirect: "manual", signal: request.signal })
  }
  catch {
    return upstreamProblem(upstream, 502, "CONSOLE_FORWARD_UNREACHABLE", `The Console could not reach ${upstream.host}.`, undefined, { changed: "unknown" })
  }
  if (response.status >= 300 && response.status < 400 && response.status !== 304) return redirectProblem(response, upstream)
  if (target.caller.via === "console" && target.caller.sections && await refusesSignatureFormat(response)) {
    return upstreamProblem(upstream, 502, "CONSOLE_FORWARD_SECTIONS_UNSUPPORTED", `${upstream.host} refused the call: its vite-hub version does not know the section limits of members.`, "Upgrade vite-hub in the app, or remove this member's section limits for the app in Members.")
  }

  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
  const out = new Headers({
    "content-disposition": "attachment",
    "content-security-policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
    "content-type": type === "application/json" ? "application/json" : "application/octet-stream",
    "x-content-type-options": "nosniff",
  })
  for (const name of responseHeaders) {
    const value = response.headers.get(name)
    if (value !== null) out.set(name, value)
  }
  return new Response(request.method === "HEAD" || response.status === 304 ? null : response.body, { headers: out, status: response.status, statusText: response.statusText })
}

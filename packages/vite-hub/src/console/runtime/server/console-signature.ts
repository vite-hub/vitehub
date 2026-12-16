import { readBoundedHttpBody } from "@vite-hub/internal/http-request"
import { consoleBodySha256, consoleContentRoute, consoleContentStateBytes, consoleSignatureHeader, readConsolePublicKeys, verifyConsoleSignature } from "@vite-hub/internal/console-signature"
import { operationRpcPath } from "@vite-hub/internal/operation-rpc"
import { resolvePublicUrl } from "@vite-hub/runtime"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { formatDiagnostic } from "nostics"

import { consoleDiagnostic, consoleDiagnosticBody } from "../diagnostics.ts"

import type { ConsoleCaller, ConsoleSignatureCode } from "@vite-hub/internal/console-signature"
import type { ConsoleRequestEvent } from "./request.ts"

/** The outcome of `checkConsoleSignature()`. Only `withConsoleAccess()` turns `ok: true` into a Console access grant. */
export type ConsoleSignatureCheck =
  | { ok: true, caller: ConsoleCaller, key: string, bodySha256: string }
  | { ok: false, response: Response }

/** The `401` or `500` of a refused signature, with the Console diagnostic fields. */
export function consoleSignatureRejection(status: 401 | 500, code: ConsoleSignatureCode, message: string): Response {
  return Response.json({ ...consoleDiagnosticBody(code, message), ok: false, status }, {
    headers: {
      "cache-control": "no-store",
      ...(status === 401 ? { "www-authenticate": "VitehubSignature realm=\"vitehub-console\"" } : {}),
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow",
    },
    status,
  })
}

function logSetupFailure(code: ConsoleSignatureCode, message: string): void {
  globalThis.console.error(formatDiagnostic(consoleDiagnostic(code, message)))
}

/** The host environment of this request: the Cloudflare `env`, then `process.env` for the names it does not set. */
export function consoleRequestEnv(event: Request | ConsoleRequestEvent): Record<string, unknown> {
  return { ...globalThis.process?.env, ...getStandardContext(event).runtime?.cloudflare?.env }
}

/**
 * Whether the host env of this request has no `VITEHUB_CONSOLE_KEY_<NAME>` variable, so no signature can pass. A
 * malformed key counts as a key: the check then answers `CONSOLE_KEY_MALFORMED`.
 */
export function consoleKeysMissing(event: ConsoleRequestEvent): boolean {
  const keys = readConsolePublicKeys(consoleRequestEnv(event))
  return !(keys instanceof Map) && keys.code === "CONSOLE_KEY_NOT_CONFIGURED"
}

/** Whether a path is the Console RPC route, below any application mount. */
export function isConsoleRpcPath(pathname: string): boolean {
  const route = pathname.indexOf(operationRpcPath)
  return route !== -1 && pathname.slice(route) === operationRpcPath
}

/**
 * Check the signature of a request to an app with `console: true`, before its body is read. The public keys come from
 * the `VITEHUB_CONSOLE_KEY_<NAME>` variables of the host env on each request, so a deploy or a Worker secret change
 * takes effect without a build.
 *
 * The signed origin must be the origin of this app: `vitehub({ publicUrl })` or `VITEHUB_PUBLIC_URL` when one is set,
 * else the URL of the request as the host routed it. Node adapters build that URL from the caller's Host header, so they
 * require a configured public URL. Forwarding headers never supply the deployment identity.
 *
 * A match carries the signed body digest. The RPC route compares it with the bytes that it reads before it runs a call.
 * Only Content room access can opt in to a signed WebSocket handshake or a bounded document save.
 */
export async function checkConsoleSignature(request: Request, event: ConsoleRequestEvent, contentRoom = false): Promise<ConsoleSignatureCheck> {
  const keys = readConsolePublicKeys(consoleRequestEnv(event))
  if (!(keys instanceof Map)) {
    logSetupFailure(keys.code, keys.message)
    return { ok: false, response: consoleSignatureRejection(keys.status, keys.code, keys.message) }
  }
  const url = new URL(request.url)
  const live = contentRoom && consoleContentRoute(url, request.method, request.headers)
  if (!live && (request.method !== "POST" || !isConsoleRpcPath(url.pathname))) {
    return { ok: false, response: consoleSignatureRejection(401, "CONSOLE_SIGNATURE_INVALID", `Signed requests reach only POST ${operationRpcPath}.`) }
  }
  const nodeRequest = "runtime" in request && typeof request.runtime === "object" && request.runtime !== null && "node" in request.runtime
  const origin = resolvePublicUrl({ configuredOnly: nodeRequest, request })
  if (!origin) {
    if (!request.headers.has(consoleSignatureHeader)) return { ok: false, response: consoleSignatureRejection(401, "CONSOLE_SIGNATURE_MISSING", "This request is not signed.") }
    const message = "Signed requests on Node require VITEHUB_PUBLIC_URL or vitehub({ publicUrl }) to identify this deployment. The request Host cannot supply its identity."
    logSetupFailure("CONSOLE_SIGNATURE_ORIGIN", message)
    return { ok: false, response: consoleSignatureRejection(500, "CONSOLE_SIGNATURE_ORIGIN", message) }
  }
  const verified = await verifyConsoleSignature({ headers: request.headers, keys, method: request.method, origin, url })
  if (!verified.ok) return { ok: false, response: consoleSignatureRejection(verified.status, verified.code, verified.message) }
  if (live) {
    if (verified.caller.via !== "console" || verified.caller.surface || !verified.caller.team) {
      return { ok: false, response: consoleSignatureRejection(401, "CONSOLE_SIGNATURE_INVALID", "Content rooms require a signed Console member.") }
    }
    const body = live === "save" ? await readBoundedHttpBody(request.clone(), consoleContentStateBytes) : ""
    if (body === undefined || verified.bodySha256 !== await consoleBodySha256(body)) {
      return { ok: false, response: consoleSignatureRejection(401, "CONSOLE_SIGNATURE_BODY", "The Content state does not match the signed body.") }
    }
  }
  return verified
}

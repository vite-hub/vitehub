import { validateViteHubNitroDevRequest } from "./dev-endpoint.ts"
import { isViteHubLoopbackPeer } from "./dev-peer.ts"
import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { assertOperationProject, createOperationRegistry, operationRootHeader, operationRpcBase, operationRpcHeader, operationsOf, projectRootHash, toOperationFailure } from "./operations.ts"
import { createHttpHandler } from "whocalls/http"

import type { OperationApp } from "./operations.ts"

function readPath(value: unknown, ...path: string[]): unknown {
  for (const key of path) value = value !== null && typeof value === "object" ? Reflect.get(value, key) : undefined
  return value
}

function requestEnv(request: Request): Record<string, unknown> | undefined {
  const env = readPath(request, "~standard", "runtime", "cloudflare", "env") ?? readPath(request, "runtime", "cloudflare", "env")
  // SAFETY: Nitro and srvx store the Worker bindings as an object under `runtime.cloudflare.env`.
  return env !== null && typeof env === "object" ? env as Record<string, unknown> : undefined
}

function requestWaitUntil(request: Request): ((task: Promise<unknown>) => void) | undefined {
  for (const owner of [readPath(request, "~standard"), request, readPath(request, "runtime", "cloudflare", "context")]) {
    const waitUntil = readPath(owner, "waitUntil")
    // SAFETY: Hosts expose waitUntil(promise) on the Standard Context, the Request, or the ExecutionContext.
    if (typeof waitUntil === "function") return (waitUntil as (task: Promise<unknown>) => void).bind(owner)
  }
  return undefined
}

function localHost(host: string): boolean {
  try {
    const name = new URL(`http://${host}`).hostname
    return name === "localhost" || name.endsWith(".localhost") || name === "127.0.0.1" || name === "[::1]"
  }
  catch { return false }
}

function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { code: "OPERATION_DEV_REQUEST", status })
}

/**
 * Bundled into owner packages and used only by their serve-only generated Nitro route. Operations get the Request as
 * `context.event`, so owner hooks such as `identify` of Comments read its Standard Context.
 */
export function createStandaloneOperationHandler(sources: { operations: unknown, plugin: string }[], root: string): { fetch(request: Request): Promise<Response> } {
  const registry = createOperationRegistry(sources.map(source => ({ ...source, operations: operationsOf(source.operations) })), {
    unknown: name => ({ why: internalErrorDiagnostics.INTERNAL_R0021({ message: `No operation is named ${JSON.stringify(name)}.` }).message }),
  })
  return {
    async fetch(request) {
      const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff", [operationRootHeader]: projectRootHash(root) }
      try {
        const address = [readPath(request, "ip"), readPath(request, "context", "clientAddress"), readPath(request, "runtime", "node", "req", "socket", "remoteAddress")].find((value): value is string => typeof value === "string" && value !== "")
        const forwarded = request.headers.get("x-forwarded-host")
        if (!localHost(request.headers.get("host") ?? new URL(request.url).host) || (forwarded && !localHost(forwarded)) || !await isViteHubLoopbackPeer(request, address)) reject(403, "Standalone development operations accept only local requests.")
        const site = request.headers.get("sec-fetch-site")
        if (site === "cross-site" || site === "same-site") reject(403, "Cross-origin operation requests are not allowed.")
        const checked = await validateViteHubNitroDevRequest(request, { header: operationRpcHeader, headerValue: "1", label: "Operation RPC" })
        if (checked.rejection) reject(checked.rejection.status, await checked.rejection.text())
        assertOperationProject(request, root)
        const base = operationRpcBase(new URL(request.url).pathname)
        if (!base || request.method !== "POST") reject(404, "Operation RPC endpoint not found.")
        const app: OperationApp = {
          access: { mode: "local", sections: "all" }, development: true, projectRoot: root, user: null, request, event: request,
          env: requestEnv(request), waitUntil: requestWaitUntil(request),
        }
        const answer = await createHttpHandler(registry, { base, caller: () => "http", context: () => ({ app }), maxBytes: 64 * 1_024 }).fetch(request)
        for (const [name, value] of Object.entries(headers)) answer.headers.set(name, value)
        return answer
      }
      catch (error) {
        const { code, message: why, fix, docs, details, status } = toOperationFailure(error)
        return Response.json({ ok: false, operation: "", changed: "no", failure: { code, why, ...(fix ? { fix } : {}), ...(docs ? { docs } : {}), ...(details ? { details } : {}), status }, durationMs: 0 }, { headers, status })
      }
    },
  }
}

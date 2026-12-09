import { isViteHubLoopbackPeer } from "@vite-hub/internal/dev-peer"
import { invariant } from "@vite-hub/internal/invariant"
import { consoleBodySha256, hasConsoleSignature, readConsolePublicKeys, verifyConsoleSignature } from "@vite-hub/internal/console-signature"
import { getStandardContext, resolvePublicUrl } from "@vite-hub/runtime"
import * as v from "valibot"

import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import { readBodyBytes } from "./http-body.ts"
import { managementErrorBody } from "./http-diagnostics.ts"

import type { ConnectionsRuntime } from "../runtime.ts"

/**
 * Authenticates one management request and returns the manager as `user:<id>`.
 * Return `undefined` to deny the request with `403`, or a `Response` to deny it with that response.
 * In a ViteHub app, the request carries the Standard Context of the event: pass it to helpers such as `getStandardContext(request)`.
 */
export type ConnectionsActor = (request: Request) => string | Response | undefined | Promise<string | Response | undefined>

/**
 * Access policy of the Connections management routes.
 *
 * - A {@link ConnectionsActor} function checks every request.
 * - `"development"` allows a request from this machine as `user:local` on a development server
 *   (`NODE_ENV=development`). A request from another machine, such as a LAN address of `vite --host` or a tunnel, gets
 *   `403`. Any other runtime gets `500` with `CONNECTIONS_AUTH_REQUIRED`.
 * - `"console-key"` accepts a request that a holder of a Console key signed, the way operations do. The key is a
 *   `VITEHUB_CONSOLE_KEY_<NAME>` variable of the app. The manager is `user:<id>` of the signed Console user, or
 *   `user:cli:<NAME>` for a signature of the CLI.
 */
export type ConnectionsAccessPolicy = ConnectionsActor | "console-key" | "development"

const connectionsAccessBrand: unique symbol = Symbol("vitehub.connectionsAccess")

/**
 * Proof that one request passed the Connections access check. Only {@link checkConnectionsAccess}
 * creates it. It is frozen, bound to its request, and valid only while that request runs. Never store it.
 */
export interface ConnectionsAccess {
  readonly [connectionsAccessBrand]: true
  /** The manager that the policy accepted, as `user:<id>`. */
  readonly actor: string
  readonly request: Request
  readonly agentName?: string
  readonly signedBody?: Uint8Array
}

/** Result of the access check: the access of the request, or the rejection response. */
export type ConnectionsAccessCheck =
  | { readonly access: ConnectionsAccess, readonly rejection?: undefined }
  | { readonly access?: undefined, readonly rejection: Response }

const grants = new WeakMap<ConnectionsAccess, () => ConnectionsRuntime>()

function reject(status: number, code: string, message: string, fix?: string): { rejection: Response } {
  return {
    rejection: new Response(JSON.stringify({ error: managementErrorBody(code, message, undefined, undefined, fix) }), {
      headers: { "cache-control": "no-store", "content-type": "application/json" },
      status,
    }),
  }
}

const signKeyFix = "Set a `VITEHUB_CONSOLE_KEY_<NAME>` public key on the app, and sign the request with its private key: set `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>` for the CLI. `vitehub secret console-key` prints a pair. Or set `connections: { management: { actor } }`."

async function consoleKeyManager(request: Request, agentName?: string): Promise<{ actor: string, signedBody: Uint8Array } | { rejection: Response }> {
  const env = { ...globalThis.process?.env, ...getStandardContext(request).runtime?.cloudflare?.env }
  const keys = readConsolePublicKeys(env)
  if (!(keys instanceof Map)) return reject(keys.status, keys.code, keys.message, signKeyFix)
  if (!hasConsoleSignature(request.headers)) return reject(403, "CONNECTIONS_FORBIDDEN", "Sign this request with a Console key.", signKeyFix)
  const origin = resolvePublicUrl({ agentName, configuredOnly: "runtime" in request && typeof request.runtime === "object" && request.runtime !== null && "node" in request.runtime, request })
  if (!origin) return reject(500, "CONSOLE_SIGNATURE_ORIGIN", "A signed request on Node requires VITEHUB_PUBLIC_URL or vitehub({ publicUrl }) to identify this deployment.")
  const verified = await verifyConsoleSignature({ headers: request.headers, keys, method: request.method, origin, url: request.url })
  if (!verified.ok) return reject(verified.status, verified.code, verified.message)
  const signedBody = await readBodyBytes(request)
  if (!signedBody) return reject(400, "CONNECTIONS_INVALID_REQUEST", "Invalid Connections request.")
  if (await consoleBodySha256(signedBody) !== verified.bodySha256) return reject(401, "CONSOLE_SIGNATURE_BODY", "The body does not match the signed digest.")
  const actor = verified.caller.via === "console" ? `user:${verified.caller.user.id}` : `user:cli:${verified.key}`
  return { actor, signedBody }
}

const managerSchema = v.pipe(v.string(), v.regex(/^user:[^\s]{1,256}$/))
const developmentProcessSchema = v.looseObject({ env: v.looseObject({ NODE_ENV: v.literal("development") }) })

/**
 * Runs the access policy for one request. Only a granted access can reach the Connections runtime
 * through {@link connectionsRuntimeFor}.
 */
export async function checkConnectionsAccess(
  policy: ConnectionsAccessPolicy | undefined,
  request: Request,
  runtime: () => ConnectionsRuntime,
  agentName?: string,
): Promise<ConnectionsAccessCheck> {
  let actor: unknown
  let signedBody: Uint8Array | undefined
  if (policy === "development") {
    if (!v.is(developmentProcessSchema, globalThis.process)) {
      return reject(500, "CONNECTIONS_AUTH_REQUIRED", "Connections management requires an actor module outside local development.", connectionsErrorDiagnostics.CONNECTIONS_AUTH_REQUIRED({ problem: "development" }).fix)
    }
    if (!await isViteHubLoopbackPeer(request, getStandardContext(request).runtime?.clientAddress)) {
      return reject(403, "CONNECTIONS_FORBIDDEN", "The development policy allows Connections management only from this machine.")
    }
    actor = "user:local"
  }
  else if (policy === "console-key") {
    const manager = await consoleKeyManager(request, agentName)
    if ("rejection" in manager) return manager
    actor = manager.actor
    signedBody = manager.signedBody
  }
  else if (v.is(v.function(), policy)) {
    actor = await policy(request)
    if (actor instanceof Response) return { rejection: actor }
  }
  else {
    return reject(500, "CONNECTIONS_AUTH_REQUIRED", "createConnectionsHandler() requires an actor policy.", connectionsErrorDiagnostics.CONNECTIONS_AUTH_REQUIRED({ problem: "actor-policy" }).fix)
  }
  const manager = v.safeParse(managerSchema, actor)
  if (!manager.success) {
    return reject(403, "CONNECTIONS_FORBIDDEN", "The management route found no signed-in manager for this request.")
  }
  const access: ConnectionsAccess = Object.freeze({ [connectionsAccessBrand]: true as const, actor: manager.output, request, agentName, signedBody })
  grants.set(access, runtime)
  return { access }
}

/**
 * Returns the Connections runtime factory for a checked request. Throws for a missing or forged access,
 * so a route body cannot read or change Connection state without the check.
 */
export function connectionsRuntimeFor(access: ConnectionsAccess): () => ConnectionsRuntime {
  const runtime = grants.get(access)
  invariant(runtime, "the Connections owner routes pass the access of the request that they checked")
  return runtime
}

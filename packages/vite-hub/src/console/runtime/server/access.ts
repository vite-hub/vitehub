import { bindConsoleContentAccess } from "@vite-hub/internal/console"
import { operationAccessAllows, operationListed } from "@vite-hub/internal/operations"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { defineGrant } from "@vite-hub/runtime/internal/grant"
import { isRuntimeResponse } from "@vite-hub/runtime/internal/runtime-type"

import { consoleAuthorizedGrants, consoleAuthorizedSections, installedConsoleAccessPolicy, narrowConsoleSections } from "./access-policy.ts"
import { consoleDiagnosticBody, type ConsoleDiagnosticCode } from "../diagnostics.ts"
import { viteHubErrorDiagnostics } from "../../../error-diagnostics.ts"
import { consoleSignatureHeader } from "@vite-hub/internal/console-signature"

import { checkConsoleSignature, consoleKeysMissing } from "./console-signature.ts"
import { isConsoleDevelopmentBuild } from "./development.ts"
import { consoleRequestError, isConsoleDevelopmentRuntime, type ConsoleRequestEvent } from "./request.ts"
import { isConsoleLoopbackRequest } from "./loopback.ts"
import { loadConsoleRuntime, loadConsoleRuntimeParts, type ConsoleRuntimePart } from "./runtime.ts"

import type { AnyOperation, OperationApp, OperationRunContext } from "@vite-hub/internal/operations"
import type { ConsoleAuthorize, ConsoleUser } from "../../auth-types.ts"
import type { AgentInvoker } from "@vite-hub/agent"
import type { ConsoleSectionId } from "../sections.ts"

export { consoleOpenAccessWarning, installConsoleAccess } from "./access-policy.ts"

/**
 * How the Console checks each request. Generated host output installs one policy for each server process.
 * - `token`: a request signed with a key whose public key is in a `VITEHUB_CONSOLE_KEY_<NAME>` variable. See
 *   `checkConsoleSignature()`. The default.
 * - `open`: no signature, `console: { auth: false }`. Development only. `authorize` runs when it is set.
 * - `local`: the development server without Console options. Production requests fail closed.
 * `impersonation: true` is `console.impersonation`. The Auth section can then start and stop impersonation.
 */
export type ConsoleAccessPolicy =
  | { mode: "open", authorize?: ConsoleAuthorize, impersonation?: boolean }
  | { mode: "local" }
  | { mode: "token", authorize?: ConsoleAuthorize, impersonation?: boolean }

export type ConsoleAccessMode = ConsoleAccessPolicy["mode"]

/** The checked Console access that a guarded handler receives. Only `withConsoleAccess()` creates it. */
export interface ConsoleAccess {
  readonly mode: ConsoleAccessMode
  /**
   * The sections that this request may use. `"all"` when `console.authorize` is not set or returns `true`. An entry is a
   * section id, or `"<section>:read"` for a section that the request may only read. A signed caller with `sections`
   * narrows this list: it never adds a section that `console.authorize` does not give.
   */
  readonly sections: "all" | readonly string[]
  /** The page tool roles that Site access gives the person, from `grants` of `console.authorize`. Not set: every role. */
  readonly grants?: readonly string[]
  /** The person who called: the signed Console user, or the local developer on a development server. */
  readonly user?: ConsoleUser
  /** Who signed the request: the ViteHub Console or the CLI. Not set for an open Console. */
  readonly via?: "console" | "cli"
  /** The Console team of a signed request from the Console, and the role of the user in it. */
  readonly team?: { readonly id: string, readonly role?: string }
  /**
   * `"mcp"` when the ViteHub MCP of the Console signed the request for the user. The RPC then refuses operations with
   * `exclude.mcp`, runs the others as the `mcp` caller, and refuses a destructive call that is not `confirmed`.
   */
  readonly surface?: "mcp" | "cli"
  /** The person agreed to this destructive MCP call. The signature covers it. */
  readonly confirmed?: boolean
  /** The signed caller limits this request to operations that only read. The RPC refuses a write or destructive call. */
  readonly readOnly?: boolean
  /**
   * The signed request: the name of its key, and the SHA-256 of the body that the signature covers. The reader of the
   * body compares the digest before it acts on the body.
   */
  readonly signature?: { readonly key: string, readonly bodySha256: string }
}

/** The context of a Console operation handler: `ctx.app` has the checked Console access. */
export type ConsoleOperationContext = Omit<OperationRunContext, "app"> & { app: Omit<OperationApp, "access"> & { access: ConsoleAccess } }

/**
 * The Console section that a guarded route belongs to.
 * - `section`: a section id, or a function that reads it from the request. A request outside the allowed sections gets `403`.
 * - `anySection: true`: the route serves every Console user, such as the section list and the RPC transport.
 * - `write: true`: the route changes state, so a read-only grant (`"<section>:read"`) is refused.
 */
export type ConsoleRouteScope =
  | { section: ConsoleSectionId | ((event: ConsoleRequestEvent) => ConsoleSectionId | undefined), write?: boolean, runtime?: "none" | readonly ConsoleRuntimePart[] }
  | { anySection: true, runtime?: "none" | readonly ConsoleRuntimePart[] }

/** A Console server handler that runs only after `withConsoleAccess()` accepts the request. */
export type ConsoleGuardedHandler<TEvent, TResult> = (event: TEvent, access: ConsoleAccess) => TResult | Promise<TResult>

/** The route that `withConsoleAccess()` returns for a handler. Route files use it to type their default export. */
export type ConsoleAccessRoute<THandler extends (event: never, access: ConsoleAccess) => unknown> = (event: Parameters<THandler>[0]) => Promise<Awaited<ReturnType<THandler>> | Response>

type LocalConsoleUser = { id: string, name: string }

const consoleAccessGrant = defineGrant("vitehub.console.access", (mode: ConsoleAccessMode) => mode)
const checkedRequests = new WeakMap<Request, ConsoleAccess>()
const localDevelopers = new WeakMap<ConsoleAccess, LocalConsoleUser>()
const routeScopes = new WeakMap<object, ConsoleRouteScope>()

function rejection(status: number, code: ConsoleDiagnosticCode, message?: string): Response {
  return Response.json({ ...consoleDiagnosticBody(code, message), ok: false, status }, {
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex, nofollow" },
    status,
  })
}

/** Whether `console.impersonation` is on. Without it, the Console has no impersonation route or action. */
export function consoleImpersonation(): boolean {
  const policy = installedConsoleAccessPolicy()
  return Boolean(policy && "impersonation" in policy && policy.impersonation === true)
}

/**
 * The Fetch request passed to Console authorization and runtime contexts: the request in the event's Standard Context.
 * For the Request of a Console route, it is the same Request.
 */
export function consoleRequest(event: ConsoleRequestEvent | Request): Request {
  return getStandardContext(event).req
}

function assertRouteScope(routeScope: unknown): asserts routeScope is ConsoleRouteScope {
  if (!(routeScope instanceof Object)) throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_ACCESS_SCOPE_INVALID()
  if ("section" in routeScope) {
    const section = routeScope.section
    if (typeof section === "function" || (typeof section === "string" && section.length > 0)) return
  }
  if ("anySection" in routeScope && routeScope.anySection === true) return
  throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_ACCESS_SCOPE_INVALID()
}

function requestAccessMode(policy: ConsoleAccessPolicy, event: ConsoleRequestEvent): ConsoleAccessMode {
  if (policy.mode !== "token" || !isConsoleDevelopmentBuild()) return policy.mode
  if (consoleRequest(event).headers.has(consoleSignatureHeader)) return "token"
  return consoleKeysMissing(event) ? "open" : "token"
}

async function checkConsoleAccess(event: ConsoleRequestEvent, contentRoom = false): Promise<ConsoleAccess | Response> {
  const policy = installedConsoleAccessPolicy()
  if (!policy) return rejection(500, "CONSOLE_ACCESS_NOT_CONFIGURED", "Console access is not configured. The generated Console output did not install an access policy.")
  const mode = requestAccessMode(policy, event)
  if (!await isConsoleLoopbackRequest(consoleRequest(event), { access: mode, remoteAddress: getStandardContext(event).runtime?.clientAddress })) {
    return rejection(403, "CONSOLE_LOOPBACK_ONLY")
  }
  let user: ConsoleUser | undefined
  let via: ConsoleAccess["via"]
  let team: ConsoleAccess["team"]
  let surface: ConsoleAccess["surface"]
  let confirmed: ConsoleAccess["confirmed"]
  let readOnly: ConsoleAccess["readOnly"]
  let signature: ConsoleAccess["signature"]
  let requested: readonly string[] | undefined
  if (mode === "local") {
    if (!isConsoleDevelopmentRuntime()) return rejection(403, "CONSOLE_DEVELOPMENT_ONLY")
  }
  else if (mode === "token") {
    const signed = await checkConsoleSignature(consoleRequest(event), event, contentRoom)
    if (!signed.ok) return signed.response
    via = signed.caller.via
    signature = { key: signed.key, bodySha256: signed.bodySha256 }
    if (signed.caller.via === "console") {
      user = { ...signed.caller.user }
      team = signed.caller.team
      surface = signed.caller.surface
      confirmed = signed.caller.confirmed
      readOnly = signed.caller.readOnly
      requested = signed.caller.sections
    }
  }
  let sections: ConsoleAccess["sections"] = "all"
  let grants: readonly string[] | undefined
  if (policy.mode !== "local" && policy.authorize) {
    const request = consoleRequest(event)
    const result: unknown = await policy.authorize(
      signature && via === "cli"
        ? { key: signature.key, request, via }
        : signature && via === "console" && user
          ? { key: signature.key, request, user, via, ...(team ? { team } : {}), ...(surface ? { surface } : {}) }
          : { request },
    )
    if (isRuntimeResponse(result)) return result
    if (result === false) return rejection(403, "CONSOLE_ACCESS_DENIED")
    if (result !== true) {
      const allowed = consoleAuthorizedSections(result)
      if (!allowed) return rejection(500, "CONSOLE_REQUEST_FAILED", "console.authorize must return true, false, a Response, or { sections: string[] }.")
      if (!allowed.length) return rejection(403, "CONSOLE_ACCESS_DENIED")
      const roles = consoleAuthorizedGrants(result)
      if (roles === false) return rejection(500, "CONSOLE_REQUEST_FAILED", "The grants of console.authorize must be a list of page tool roles, such as [\"comments-read\"].")
      sections = allowed
      grants = roles
    }
  }
  if (requested) {
    sections = narrowConsoleSections(sections, requested)
    if (!sections.length) return rejection(403, "CONSOLE_ACCESS_DENIED", "The sections that the Console asked for do not overlap the sections that this app gives the person.")
  }
  const access = consoleAccessGrant.issue(mode, { mode, sections, ...(grants ? { grants } : {}), ...(user ? { user } : {}), ...(via ? { via } : {}), ...(team ? { team } : {}), ...(surface ? { surface } : {}), ...(confirmed ? { confirmed } : {}), ...(readOnly ? { readOnly } : {}), ...(signature ? { signature } : {}) })
  if ((mode === "local" || mode === "open") && isConsoleDevelopmentRuntime()) {
    const developer = { id: "local", name: "You" }
    localDevelopers.set(access, developer)
    user = developer
  }
  if (user && consoleAccessAllows(access, "content")) {
    const edit = consoleAccessWrites(access, "content:edit")
    bindConsoleContentAccess(user, !edit ? "read" : consoleAccessWrites(access, "content") ? "write" : "edit")
  }
  return access
}

/** Identify the local developer only when they can write to every requested Console section. */
export async function localConsoleUser(event: ConsoleRequestEvent, section: ConsoleSectionId, ...others: ConsoleSectionId[]): Promise<LocalConsoleUser | null> {
  if (!installedConsoleAccessPolicy()) await import("#vitehub/console/app")
  const policy = installedConsoleAccessPolicy()
  if (!policy || !isConsoleDevelopmentBuild() || requestAccessMode(policy, event) === "token") return null
  const access = await checkConsoleAccess(event)
  if (isRuntimeResponse(access) || ![section, ...others].every(name => consoleAccessWrites(access, name))) return null
  const user = localDevelopers.get(access)
  return user ? { ...user } : null
}

/** The page tool roles of a checked access, from `grants` of `console.authorize`, or `undefined` for every role. */
export function readConsoleAccessGrants(access: ConsoleAccess): readonly string[] | undefined {
  return consoleAccessGrant.isValid(access) ? access.grants : undefined
}

/** The person of a checked access, or `undefined` for an access that the check did not create. */
export function readConsoleAccessUser(access: ConsoleAccess): ConsoleUser | undefined {
  return consoleAccessGrant.isValid(access) ? access.user : undefined
}

/** The person of a checked access as plain text fields: the signed Console user, or `undefined` without one. */
export function consolePerson(access: ConsoleAccess): { id: string, email?: string, name?: string } | undefined {
  const user = readConsoleAccessUser(access)
  if (!user?.id) return undefined
  const email: unknown = user.email
  const name: unknown = user.name
  return {
    id: user.id,
    ...(typeof email === "string" && email ? { email } : {}),
    ...(typeof name === "string" && name ? { name } : {}),
  }
}

/**
 * The user that an operation sees. A development server without sign-in (`local` access, or `open` with
 * `console.auth: false`) has no accounts, so the person is the local developer: `{ id: "local", name: "You" }`.
 * Production servers never invent a user.
 */
export async function readConsoleOperationUser(access: ConsoleAccess): Promise<ConsoleUser | undefined> {
  return readConsoleAccessUser(access) ?? localDevelopers.get(access)
}

/** Whether the access includes the section, with a read-only grant (`"<section>:read"`) too. */
export function consoleAccessAllows(access: ConsoleAccess, section: ConsoleSectionId | undefined): boolean {
  if (!consoleAccessGrant.isValid(access)) return false
  return operationAccessAllows(access, section)
}

/** Whether the access may change the section: it has the full grant, not `"<section>:read"`, and the caller is not `readOnly`. */
export function consoleAccessWrites(access: ConsoleAccess, section: ConsoleSectionId | undefined): boolean {
  if (!consoleAccessGrant.isValid(access) || access.readOnly) return false
  return operationAccessAllows(access, section, { kind: "write" })
}

/**
 * Whether the section grants of the access allow the kind of the operation, for a list of what it may call. An operation
 * with `readOnlyWhen` shows with a read-only grant, because some of its calls only read. Each call checks again.
 */
export function consoleOperationGranted(access: ConsoleAccess, operation: AnyOperation): boolean {
  return operationListed(access, operation, operation.readOnlyWhen ? undefined : operation)
}

export function allowedConsoleSections(access: ConsoleAccess, available: readonly ConsoleSectionId[]): ConsoleSectionId[] {
  return available.filter(section => consoleAccessAllows(access, section) || (section === "webhooks" && consoleAccessAllows(access, "webhooks:personal")))
}

/** Map the verified Console user to the Agent Invoker used by invocations and replay. */
export function consoleAccessInvoker(user: ConsoleUser | undefined): AgentInvoker | undefined {
  if (!user?.id) return undefined
  const label = "email" in user && typeof user.email === "string" && user.email
    ? user.email
    : "name" in user && typeof user.name === "string" && user.name
      ? user.name
      : user.id
  return { id: user.id, kind: "authUser", label, meta: { authUserId: user.id } }
}

/** The person in a Realtime room that the Console opened. */
export interface ConsoleRealtimeUser {
  id: string
  name?: string
  email?: string
  image?: string
}

/** Identity and access of Realtime rooms that a Console section opens, such as Content live editing. */
export interface ConsoleRealtimeAccess {
  /** The Console user, or a guest of an open Console. Null without Console access. */
  identify(context: { event: unknown }): Promise<ConsoleRealtimeUser | null>
  /** Whether the request includes the section. `mode: "write"` requires its full grant instead of a read-only grant. */
  authorize(context: { event: unknown, mode: "read" | "write" }): Promise<boolean>
  /** The Console user that owner policies, such as `content.can()`, get: the same user as Console actions, or null. */
  user(context: { event: unknown }): Promise<ConsoleUser | null>
}

function text(value: unknown): string | undefined {
  return String(value) === value && value ? value : undefined
}

/**
 * Identity and access of the Realtime rooms that one Console section opens, from the installed Console access policy.
 * Content live editing uses it, so a room trusts the same session, Cloudflare Access token, or open mode as the
 * Console, and checks the same section access.
 */
export function consoleRealtimeAccess(section: ConsoleSectionId): ConsoleRealtimeAccess {
  const checked = new WeakMap<object, Promise<ConsoleAccess | undefined>>()
  function access(event: unknown): Promise<ConsoleAccess | undefined> {
    if (!(event instanceof Object)) return Promise.resolve(undefined)
    let pending = checked.get(event)
    if (!pending) {
      // SAFETY: Realtime passes the H3 event of the WebSocket or HTTP request, which has the members the check reads.
      const consoleEvent = event as ConsoleRequestEvent
      pending = import("#vitehub/console/app").then(() => checkConsoleAccess(consoleEvent, section === "content")).then(result => isRuntimeResponse(result) || !consoleAccessAllows(result, section) ? undefined : result)
      checked.set(event, pending)
    }
    return pending
  }
  return {
    async identify({ event }) {
      const allowed = await access(event)
      if (!allowed) return null
      const user = readConsoleAccessUser(allowed)
      const id = text(user?.id) ?? text(user?.email)
      if (user && id) {
        const person: ConsoleRealtimeUser = { id }
        const name = text(user.name) ?? text(user.email)
        if (name) person.name = name
        if (text(user.email)) person.email = text(user.email)
        if (text(user.image)) person.image = text(user.image)
        return person
      }
      return { id: `guest-${crypto.randomUUID()}`, name: "Guest" }
    },
    async authorize({ event, mode }) {
      const allowed = await access(event)
      return Boolean(allowed && (mode === "read" || consoleAccessWrites(allowed, section === "content" ? "content:edit" : section)))
    },
    async user({ event }) {
      const allowed = await access(event)
      return allowed ? await readConsoleOperationUser(allowed) ?? null : null
    },
  }
}

/**
 * Wraps a Console server handler so it runs only after the installed access policy accepts the request, and after the
 * Console runtime has loaded. Otherwise the wrapper returns the rejection `Response`. Without an installed policy, it returns `500`.
 */
export function withConsoleAccess<TEvent extends ConsoleRequestEvent, TResult>(
  handler: ConsoleGuardedHandler<TEvent, TResult>,
  routeScope: ConsoleRouteScope,
): (event: TEvent) => Promise<TResult | Response> {
  if (typeof handler !== "function") throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_ACCESS_HANDLER_INVALID()
  assertRouteScope(routeScope)
  const declared = Object.freeze({ ...routeScope }) as ConsoleRouteScope
  const route = async (event: TEvent) => {
    const request = consoleRequest(event)
    let access = checkedRequests.get(request)
    if (!access || !consoleAccessGrant.isValid(access)) {
      const checked = await checkConsoleAccess(event)
      if (isRuntimeResponse(checked)) return checked
      access = checked
      checkedRequests.set(request, access)
    }
    if ("section" in declared) {
      const section = typeof declared.section === "function" ? declared.section(event) : declared.section
      if (section === undefined || !consoleAccessAllows(access, section)) return rejection(403, "CONSOLE_ACCESS_DENIED")
      if (declared.write === true && !consoleAccessWrites(access, section)) return rejection(403, "CONSOLE_ACCESS_DENIED")
    }
    if (declared.runtime === "none") {
      return handler(event, access)
    }
    if (declared.runtime) await loadConsoleRuntimeParts(declared.runtime)
    else await loadConsoleRuntime()
    return handler(event, access)
  }
  routeScopes.set(route, declared)
  return route
}

export function consoleRouteScope(route: unknown): ConsoleRouteScope | undefined {
  return typeof route === "function" ? routeScopes.get(route) : undefined
}

/** Adapt an in-process agent call by checking the installed policy for its user. HTTP callers still need a Console grant. */
export async function consoleOperationAccess({ app, caller }: Pick<OperationRunContext, "app" | "caller">): Promise<ConsoleAccess> {
  // SAFETY: The private grant registry proves this access came from the Console check.
  if (consoleAccessGrant.isValid(app.access)) return app.access as ConsoleAccess
  const policy = installedConsoleAccessPolicy()
  if (!policy || caller !== "agent" || app.access.mode !== "agent") {
    throw consoleRequestError(403, "This Console access was not created by the access check.")
  }
  let allowed: ConsoleAccess["sections"] = "all"
  if (policy.mode !== "local" && policy.authorize) {
    const request = new Request("http://vitehub.local/_vitehub/rpc", { method: "POST" })
    const result = await policy.authorize({ request, via: "agent", ...(app.user ? { user: app.user } : {}) })
    if (result !== true) {
      const sections = consoleAuthorizedSections(result)
      if (!sections?.length) throw consoleRequestError(403, "This user cannot use Console operations.")
      allowed = sections
    }
  }
  const candidates = app.access.sections === "all" ? allowed : app.access.sections
  const checked = { mode: policy.mode, sections: allowed }
  const sections = candidates === "all" ? "all" : candidates.flatMap((entry) => {
    const section = entry.endsWith(":read") ? entry.slice(0, -5) : entry
    if (!operationAccessAllows(checked, section)) return []
    return [entry.endsWith(":read") || !operationAccessAllows(checked, section, { kind: "write" }) ? `${section}:read` : section]
  })
  return consoleAccessGrant.issue(policy.mode, { mode: policy.mode, sections, ...(app.user ? { user: app.user } : {}) })
}

/**
 * Bind a checked Console access to an internal event, such as one Console RPC operation, through the Request of its
 * Standard Context. A guarded handler that receives this event uses the bound access. Rejects an access that
 * `withConsoleAccess()` did not create.
 */
export function bindConsoleAccess<TEvent extends ConsoleRequestEvent>(access: ConsoleAccess, event: TEvent): TEvent {
  if (!consoleAccessGrant.isValid(access)) throw consoleRequestError(403, "This Console access was not created by the access check.")
  const request = consoleRequest(event)
  if (checkedRequests.has(request)) throw consoleRequestError(500, "Console access is already bound to this request.")
  checkedRequests.set(request, access)
  return event
}

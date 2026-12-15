import { installOperationSectionResolver } from "@vite-hub/internal/operation-registry"
import { readOnlySectionSuffix } from "@vite-hub/internal/operations"
import { invariant, invariantError } from "@vite-hub/internal/invariant"
import { isRuntimeResponse } from "@vite-hub/runtime/internal/runtime-type"

import { isConsoleDevelopmentBuild } from "./development.ts"
import { viteHubErrorDiagnostics } from "../../../error-diagnostics.ts"

import type { ConsoleUser } from "../../auth-types.ts"
import type { ConsoleSectionId } from "../sections.ts"
import type { ConsoleAccessMode, ConsoleAccessPolicy } from "./access.ts"

const policyKey: unique symbol = Symbol.for("vitehub.console.access")
const openWarningKey: unique symbol = Symbol.for("vitehub.console.access.open-warning")
// SAFETY: This module owns the process slot shared by separately bundled generated plugins and Console routes.
const scope = globalThis as typeof globalThis & { [policyKey]?: ConsoleAccessPolicy, [openWarningKey]?: true }
const modes = new Set<ConsoleAccessMode>(["local", "open", "token"])

export const consoleOpenAccessWarning = "[vitehub] console: { auth: false } takes Console calls without a signature. Anyone who can reach /_vitehub/rpc can use the Console. Remove console.auth so the app takes only signed calls."

/** Install the Console access policy. Generated Console output calls this before it serves a request. */
export function installConsoleAccess(policy: ConsoleAccessPolicy): void {
  invariant(policy instanceof Object && modes.has(policy.mode), "generated Console output passes an access mode that resolveConsoleOptions() derived from checked options")
  if ("authorize" in policy && policy.authorize !== undefined && typeof policy.authorize !== "function") {
    throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_AUTHORIZE_NOT_FUNCTION({ site: "file" })
  }
  if ("impersonation" in policy && policy.impersonation !== undefined && typeof policy.impersonation !== "boolean") {
    throw invariantError("generated Console output passes console.impersonation after resolveConsoleOptions() checked it")
  }
  if (policy.mode === "open" && !policy.authorize && !isConsoleDevelopmentBuild() && !scope[openWarningKey]) {
    scope[openWarningKey] = true
    globalThis.console?.warn(consoleOpenAccessWarning)
  }
  scope[policyKey] = Object.freeze({ ...policy })
  installOperationSectionResolver(async ({ user }) => {
    if (policy.mode === "local" || !policy.authorize) return "all"
    const request = new Request("http://vitehub.local/_vitehub/rpc", { method: "POST" })
    const result: unknown = await policy.authorize(user ? { request, user: user as ConsoleUser, via: "agent" } : { request, via: "agent" })
    if (result === true) return "all"
    return isRuntimeResponse(result) ? [] : consoleAuthorizedSections(result) ?? []
  })
}

export function installedConsoleAccessPolicy(): ConsoleAccessPolicy | undefined {
  return scope[policyKey]
}

function isSectionId(value: unknown): value is ConsoleSectionId {
  return typeof value === "string" && value.length > 0
}

/** The `sections` of a `console.authorize` result, or `undefined` when the result names no valid list. */
export function consoleAuthorizedSections(result: unknown): readonly ConsoleSectionId[] | undefined {
  if (result === null || typeof result !== "object") return
  const sectionsValue = Reflect.get(result, "sections")
  if (!Array.isArray(sectionsValue)) return
  const sections: unknown[] = sectionsValue
  if (!sections.every(isSectionId)) return
  return Object.freeze([...new Set(sections.flatMap(section => section === "content:edit" ? ["content:read", section] : [section]))])
}

/**
 * The `grants` of a `console.authorize` result: the page tool roles that Site access gives. `undefined` without the
 * field, and `false` when the field is not a list of role ids.
 */
export function consoleAuthorizedGrants(result: unknown): readonly string[] | undefined | false {
  if (result === null || typeof result !== "object" || !("grants" in result)) return undefined
  const value: unknown = Reflect.get(result, "grants")
  if (!Array.isArray(value)) return false
  const grants: unknown[] = value
  if (!grants.every((grant): grant is string => typeof grant === "string" && grant.length > 0)) return false
  return Object.freeze([...new Set(grants)])
}

/**
 * The sections of `console.authorize` (`allowed`) inside the sections that a signed caller asks for (`requested`). A
 * grant stays only when the caller names its section, and becomes `"<grant>:read"` when either side only reads. A
 * scoped grant, such as `"blob:media"`, follows the caller's `"blob"` or `"blob:read"`. The caller never adds a
 * section or a scope that the app does not grant.
 */
export function narrowConsoleSections(allowed: "all" | readonly string[], requested: readonly string[]): readonly string[] {
  const edit = requested.includes("content:edit") && !requested.includes("content:read")
  const modes = new Map<string, "read" | "write">()
  for (const entry of requested) {
    if (entry === "content:edit") {
      modes.set("content", "read")
      continue
    }
    const read = entry.endsWith(readOnlySectionSuffix)
    const section = read ? entry.slice(0, -readOnlySectionSuffix.length) : entry
    if (read || !modes.has(section)) modes.set(section, read ? "read" : "write")
  }
  const grants: readonly string[] = allowed === "all" ? [...modes.keys()] : allowed
  return Object.freeze([...new Set(grants.flatMap((grant) => {
    const read = grant.endsWith(readOnlySectionSuffix)
    const base = read ? grant.slice(0, -readOnlySectionSuffix.length) : grant
    if (edit && (grant === "content" || grant === "content:edit")) return ["content:read", "content:edit"]
    const separator = base.indexOf(":")
    const mode = modes.get(separator === -1 ? base : base.slice(0, separator))
    if (!mode) return []
    return [read || mode === "read" ? `${base}${readOnlySectionSuffix}` : base]
  }))])
}

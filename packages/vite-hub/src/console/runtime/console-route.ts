import { consoleBootErrorDiagnostics } from "../../console-client-diagnostics.ts"
import { decodeRouteSegment, encodeRouteSegment } from "@vite-hub/runtime/internal/console"
export const consoleDatabasesSchemaPath = "/databases/:database/schema/diagram"
export const consoleDatabasesTablePath = "/databases/:database?/:table?"

/** Return the application mount prefix before the Console route marker. */
export function consoleMountBase(pathname: string): string {
  const marker = "/_vitehub"
  let markerIndex = pathname.lastIndexOf(marker)
  while (markerIndex > 0 && pathname.length > markerIndex + marker.length && pathname[markerIndex + marker.length] !== "/") {
    markerIndex = pathname.lastIndexOf(marker, markerIndex - 1)
  }
  return markerIndex > 0
    ? pathname.slice(0, markerIndex).replace(/\/+$/, "")
    : ""
}

/** Prefix an internal Console route with an application mount path. */
export function consoleMountPath(base: string, path: string): string {
  return `${base}${path}`
}

const consoleRouteNamePattern = /^vitehub-console(?:-[a-z0-9]+)*(?:--[a-z0-9]+(?:-[a-z0-9]+)*)?/

export function routableAgentName(name?: string): string | undefined {
  return name && name.trim() === name && name.length <= 512 ? name : undefined
}

export function encodeAgentRouteParam(name: string): string {
  if (!routableAgentName(name)) {
    throw consoleBootErrorDiagnostics.VITE_HUB_R0045({ message: `[vitehub] Agent name ${JSON.stringify(name)} must be a non-empty trimmed string of at most 512 characters.` })
  }
  return encodeRouteSegment(name)
}

export function decodeAgentRouteParam(value: string | string[] | undefined): string | undefined {
  const segment = Array.isArray(value) ? value[0] : value
  const name = segment ? decodeRouteSegment(segment) : undefined
  return name && name.trim() === name && name.length <= 512 ? name : undefined
}

/** Prefer the Usage filter when opening sessions, then return to the originating Agent. */
export function resolveUsageSessionsAgent(
  query: { agent?: string | null | (string | null)[]; returnAgent?: string | null | (string | null)[] },
  selectedAgent?: string,
): string | undefined {
  if (query.agent === "") return ""
  for (const value of [query.agent, selectedAgent, query.returnAgent]) {
    if (typeof value !== "string") continue
    const name = value.trim()
    if (name && name.length <= 512) return name
  }
}

/**
 * The Connections section, filtered to one Connection. A path rather than a route name, because the Console adds the
 * routes of contributed sections only after its navigation loads, and the pending-section guard resolves the path.
 */
export function consoleConnectionLocation(connection: string): { path: string, query: { q: string } } {
  return { path: "/connections", query: { q: connection } }
}

export function resolveConsoleRouteName(currentRouteName: string | symbol | null | undefined, targetRouteName: string): string {
  if (typeof currentRouteName !== "string") return targetRouteName

  const consoleRouteName = consoleRouteNamePattern.exec(currentRouteName)?.[0]

  return `${targetRouteName}${consoleRouteName ? currentRouteName.slice(consoleRouteName.length) : ""}`
}

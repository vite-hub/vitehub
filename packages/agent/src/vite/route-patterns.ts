import { normalizeAgentRoute } from "../internal/routes.ts"

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function routeRegexSource(route: false | string | undefined, captureParams: string[] = []): string {
  if (!route) return "(?!)"
  const captured = new Set(captureParams)
  return `^${normalizeAgentRoute(route).split("/").map((part) => {
    if (!part.startsWith(":")) return escapeRegExp(part)
    const param = part.slice(1)
    return captured.has(param) ? `(?<${param}>[^/]+)` : "[^/]+"
  }).join("/")}$`
}

export function routeSuffixRegexSource(route: false | string | undefined, captureParams: string[] = []): string {
  const source = routeRegexSource(route, captureParams)
  return source.startsWith("^") ? source.slice(1) : source
}

export function agentRoutesOverlap(left: string, right: string): boolean {
  const leftSegments = normalizeAgentRoute(left).split("/")
  const rightSegments = normalizeAgentRoute(right).split("/")
  return leftSegments.length === rightSegments.length && leftSegments.every((segment, index) => {
    const other = rightSegments[index]!
    return segment === other || segment.startsWith(":") || other.startsWith(":")
  })
}

export function generatedWebhookRoute(route: false | string | undefined): string {
  return route ? normalizeAgentRoute(route) : ""
}

/*
 * The section ids that a Vite plugin cannot take for `vitehub.consoleSections`. It runs in the build only; the server
 * trusts the ids that the build checked.
 */
import { consoleContributedSections } from "./contributions.ts"
import { consoleBuiltinSectionIds, consolePrimitives, resolveConsoleSectionGroup } from "./runtime/sections.ts"

const consoleRouteIds = [
  "agent", "api", "app-settings", "auth", "databases-schema", "env-values", "home", "invocation", "mcp-client",
  "mcp-client-callback", "pending-section", "rpc", "settings", "team", "team-settings", "trash",
]

/**
 * Whether ViteHub uses the section id: a built-in, primitive, or owner section, whether or not this app installs its owner
 * package, or a Console route, such as the app settings, the Auth pages, the MCP client callback, the account pages of a
 * hosted Console, and `/_vitehub/api` and `/_vitehub/rpc`.
 */
export function isReservedConsoleSectionId(id: string): boolean {
  return consoleBuiltinSectionIds.some(section => section === id)
    || resolveConsoleSectionGroup(id) !== "more"
    || consolePrimitives.some(primitive => primitive.id === id)
    || consoleContributedSections.has(id)
    || consoleRouteIds.includes(id)
}

/*
 * Per-Invocation registry of loaded Agent Plugins.
 *
 * Keeps the WeakMap store separate from `./plugin-loader.ts` so callers that only read loaded plugins (such as
 * `provider-agent.ts` and `plugin-mcp.ts`) do not import the plugin loader or frontmatter parser on cold start.
 *
 * Does not load plugins, parse manifests, or connect MCP servers.
 */
import type { LoadedPlugin } from "./plugin-loader.ts"

const loadedByInvocation = new WeakMap<object, LoadedPlugin[]>()

/** Record the plugins that `agentPlugins()` loaded for one Invocation, by the context store of the Invocation. */
export function setLoadedPlugins(invocationContext: object, plugins: LoadedPlugin[]): void {
  loadedByInvocation.set(invocationContext, plugins)
}

/** The plugins that `agentPlugins()` loaded for the Invocation with this context store. */
export function getLoadedPlugins(invocationContext: object): LoadedPlugin[] {
  return loadedByInvocation.get(invocationContext) ?? []
}

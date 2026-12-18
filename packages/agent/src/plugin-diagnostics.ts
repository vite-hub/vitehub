import { defineDiagnostics } from "nostics"
import { agentDiagnosticOptions } from "./agent-diagnostic-options.ts"

export const pluginDiagnostics = /*#__PURE__*/ defineDiagnostics({
  ...agentDiagnosticOptions,
  codes: {
    AGENT_PLUGIN_ARCHIVE_INTEGRITY_MISMATCH: {
      why: ({ actual, plugin, url }: { actual: string, plugin: string, url: string }) => `[vitehub] The archive of plugin "${plugin}" at ${url} has the digest ${actual}, which is not the configured integrity.`,
      fix: "Check that the URL serves the archive that you reviewed. Then set `pluginArchive({ integrity })` to the digest in the message.",
    },
    AGENT_PLUGIN_ARCHIVE_UNAVAILABLE: {
      why: ({ plugin, status, url }: { plugin: string, status: number, url: string }) => `[vitehub] The archive of plugin "${plugin}" at ${url} answered ${status}.`,
      fix: "Check that the URL of `pluginArchive({ url })` serves the `.tar.gz` archive of the plugin without authentication.",
    },
    AGENT_PLUGIN_HOOKS_HOST_UNSUPPORTED: {
      why: ({ plugin }: { plugin: string }) => `[vitehub] Plugin "${plugin}" has a hooks.json, but this host cannot start the hook processes.`,
      fix: "Run the Agent on a host that can start processes, or set `components: { hooks: false }` for this plugin in `agentPlugins()`.",
    },
    AGENT_PLUGIN_MANIFEST_INVALID: {
      why: ({ plugin, problem }: { plugin: string, problem: string }) => `[vitehub] The plugin.json of plugin "${plugin}" is not valid: ${problem}`,
      fix: "Fix the root `plugin.json` of the plugin so it matches the Agent Plugins manifest schema that its `$schema` names.",
    },
    AGENT_PLUGIN_PATH_ESCAPES_ROOT: {
      why: ({ path, plugin }: { path: string, plugin: string }) => `[vitehub] The path "${path}" of plugin "${plugin}" resolves outside the plugin root.`,
      fix: "Keep every file of the plugin inside its root directory. Replace a link that leaves the root with a copy of its target.",
    },
    AGENT_PLUGIN_SANDBOX_UNSUPPORTED: {
      why: ({ problem }: { problem: string }) => `[vitehub] The Sandbox that runs the plugin processes ${problem}.`,
      fix: "Run plugin hooks and stdio MCP servers in a Sandbox whose driver supports `fs.realpath()`, `spawn()`, and stdin, such as the trusted-host driver.",
    },
    AGENT_PLUGIN_SOURCE_INVALID: {
      why: ({ plugin, problem }: { plugin: string, problem: string }) => `[vitehub] The source of plugin "${plugin}" in agentPlugins() is not valid: ${problem}`,
      fix: "Pass a local directory path, a Workspace Source such as `github()`, or `pluginArchive()` for each plugin, and a key of letters, digits, `.`, `_`, or `-`.",
    },
    AGENT_PLUGIN_SOURCE_UNPINNED: {
      why: ({ plugin }: { plugin: string }) => `[vitehub] The remote source of plugin "${plugin}" is not pinned, so its content can change without a review.`,
      fix: "Pin the source: set `ref` of `github()` to a full commit SHA, or set `integrity` of `pluginArchive()` to the `sha256-` digest of the archive.",
    },
    AGENT_PLUGIN_VERSION_UNSUPPORTED: {
      why: ({ plugin }: { plugin: string }) => `[vitehub] The plugin.json of plugin "${plugin}" names an Agent Plugins schema version that ViteHub does not support.`,
      fix: "Set `$schema` of `plugin.json` to the 1.0.0 or 1.1.0 manifest schema identifier, or update ViteHub.",
    },
  },
})

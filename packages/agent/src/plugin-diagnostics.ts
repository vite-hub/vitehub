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
    AGENT_PLUGIN_CODEX_HOME_REQUIRED: {
      why: "[vitehub] codexDriver({ plugins }) requires a private Codex Home and a direct Codex launch.",
      fix: "Set `isolated: true` on codexDriver(), and remove `launch`, `credentials`, `driver.env.CODEX_HOME`, `providerSettings.homePath`, the `chatgpt()` gateway, and the Sandbox from the Driver.",
    },
    AGENT_PLUGIN_CODEX_HOOKS_UNLISTED: {
      why: ({ problem }: { problem: string }) => `[vitehub] The Codex app server did not list the hooks: ${problem}`,
      fix: "Update the Codex CLI to a version whose `codex app-server` answers `hooks/list`.",
    },
    AGENT_PLUGIN_CODEX_INSTALL_FAILED: {
      why: ({ plugin, problem }: { plugin: string, problem: string }) => `[vitehub] Codex could not install plugin "${plugin}": ${problem}`,
      fix: "Check that the Codex CLI supports `codex plugin add` and that the plugin name in plugin.json is a valid Codex plugin name.",
    },
    AGENT_PLUGIN_CODEX_NOT_LOADED: {
      why: ({ plugin }: { plugin: string }) => `[vitehub] codexDriver({ plugins }) names plugin "${plugin}", but agentPlugins() did not load it for this Invocation.`,
      fix: "Add the plugin under this key to `agentPlugins({ plugins })` of the same Agent, or remove the key from `codexDriver({ plugins })`.",
    },
    AGENT_PLUGIN_CODEX_SELECTION_INVALID: {
      why: "[vitehub] codexDriver({ plugins }) requires an array of non-empty string keys.",
      fix: "Pass an array of plugin keys from `agentPlugins()`.",
    },
    AGENT_PLUGIN_COMMAND_INVALID: {
      why: "[vitehub] The plugin command contains `=`, so `env` would read it as an environment variable assignment.",
      fix: "Remove `=` from the executable name and its resolved path. Put command arguments in `args`.",
    },
    AGENT_PLUGIN_DRIVER_UNKNOWN: {
      why: ({ driver, plugin }: { driver: string, plugin: string }) => `[vitehub] ${driver}({ plugins }) names plugin "${plugin}", but no agentPlugins() Capability of the Agent loaded a plugin with that key.`,
      fix: "Add the plugin to `agentPlugins({ plugins })` of the same Agent under that key, or remove the name from the `plugins` of the Driver.",
    },
    AGENT_PLUGIN_DRIVER_UNSUPPORTED: {
      why: ({ driver, problem }: { driver: string, problem: string }) => `[vitehub] ${driver}({ plugins }) cannot load plugins natively here: ${problem}`,
      fix: "Run the Agent without a Sandbox and without `CLAUDE_CONFIG_DIR` in `driver.env`, or remove `plugins` from the Driver so ViteHub loads the plugins itself.",
    },
    AGENT_PLUGIN_HOOKS_HOST_UNSUPPORTED: {
      why: ({ plugin }: { plugin: string }) => `[vitehub] Plugin "${plugin}" has a hooks.json, but this host cannot start the hook processes.`,
      fix: "Run the Agent on a host that can start processes, or set `components: { hooks: false }` for this plugin in `agentPlugins()`.",
    },
    AGENT_PLUGIN_HOOKS_UNMEDIATED: {
      why: ({ event, plugin, provider }: { event: string, plugin: string, provider: string }) => `[vitehub] The ${event} hooks of plugin "${plugin}" run only for the Agent tools that ViteHub serves to ${provider}, not for the tools of ${provider} itself, such as its shell and file edits.`,
      fix: "Run the Agent with a model Driver. For Codex or local Claude Code, you can also name the plugin in the Driver’s `plugins` option.",
    },
    AGENT_PLUGIN_MANIFEST_INVALID: {
      why: ({ plugin, problem }: { plugin: string, problem: string }) => `[vitehub] The plugin.json of plugin "${plugin}" is not valid: ${problem}`,
      fix: "Fix the root `plugin.json` of the plugin so it matches the Agent Plugins manifest schema that its `$schema` names.",
    },
    AGENT_PLUGIN_MCP_MESSAGE_TOO_LARGE: {
      why: "[vitehub] A plugin MCP server wrote more than 16 Mi UTF-16 code units on one line.",
      fix: "Send one JSON-RPC message per line and reduce the size of each response.",
    },
    AGENT_PLUGIN_MCP_ORIGIN_REFUSED: {
      why: ({ from, kind, to }: { from: string, kind: string, to: string }) => `[vitehub] Refused a cross-origin ${kind} from ${from} to ${to}: configured headers stay on the origin of the server URL.`,
      fix: "Set the `url` of the MCP server in the `mcp.json` of the plugin to the origin that serves it, so that no request or redirect leaves that origin.",
    },
    AGENT_PLUGIN_MCP_PROCESS_STOPPED: {
      why: "[vitehub] The MCP server process is not running.",
      fix: "Read the report of the MCP server for how its process exited, then fix its `command` in the `mcp.json` of the plugin.",
    },
    AGENT_PLUGIN_MCP_REDIRECT_LIMIT: {
      why: ({ max, url }: { max: number, url: string }) => `[vitehub] Refused to follow more than ${max} redirects from ${url}.`,
      fix: "Set the `url` of the MCP server in the `mcp.json` of the plugin to the address that answers without a redirect.",
    },
    AGENT_PLUGIN_PATH_ESCAPES_ROOT: {
      why: ({ path, plugin }: { path: string, plugin: string }) => `[vitehub] The path "${path}" of plugin "${plugin}" resolves outside the plugin root.`,
      fix: "Keep every file of the plugin inside its root directory. Replace a link that leaves the root with a copy of its target.",
    },
    AGENT_PLUGIN_PROMPT_DENIED: {
      why: ({ reasons }: { reasons: string }) => `[vitehub] A plugin hook denied the request: ${reasons}`,
      fix: "Change the request so that it meets the reason, or remove the plugin whose UserPromptSubmit hook denied it.",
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
      fix: "Pin the source: set `ref` of `github()` to a full commit SHA, or set `integrity` of `pluginArchive()` to the digest of the archive, such as the `digest` of the `index.json` that `servePlugin()` serves.",
    },
    AGENT_PLUGIN_TOOL_DENIED: {
      why: ({ reasons, tool }: { reasons: string, tool: string }) => `[vitehub] A plugin hook denied the call of tool "${tool}": ${reasons}`,
      fix: "Do not call the tool this way again. Follow the reason, or answer without the tool.",
    },
    AGENT_PLUGIN_TOOL_FAILED: {
      why: "An Agent tool failed and a PostToolUse hook returned additional context.",
      fix: "Check the tool error and the context returned by the hook before retrying the call.",
      data: ({ context }: { context: string[] }) => ({ context }),
    },
    AGENT_PLUGIN_VERSION_UNSUPPORTED: {
      why: ({ plugin }: { plugin: string }) => `[vitehub] The plugin.json of plugin "${plugin}" names an Agent Plugins schema version that ViteHub does not support.`,
      fix: "Set `$schema` of `plugin.json` to the 1.0.0 or 1.1.0 manifest schema identifier, or update ViteHub.",
    },
  },
})

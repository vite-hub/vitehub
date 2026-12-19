---
title: Agent Plugins
description: Load Agent Plugins 1.0 and 1.1 packages into an Agent, run their Skills, MCP servers, and portable hooks, or opt Codex and Claude Code into native loading.
navigation.title: Agent Plugins
navigation.order: 221
navigation.group: Capabilities
icon: i-lucide-package
navigation.kind: Guide
---

`agentPlugins()` loads packages that follow the Agent Plugins 1.0.0 and 1.1.0 specification into an Agent. A package holds a root `plugin.json` manifest and optional `skills/`, `mcp.json`, and `hooks.json` (1.1.0). To package and serve your own ViteHub app as a plugin, see [Publish an Agent Plugin](/docs/agents/publish-a-plugin).

## Load plugins

Import `agentPlugins` and `pluginArchive` from `vite-hub/agent/capabilities`. Each entry in `plugins` maps a plugin key to a source or an options object.

```ts [server/agents/releaser.ts]
import { defineAgent } from 'vite-hub/agent'
import { agentPlugins, pluginArchive } from 'vite-hub/agent/capabilities'
import { github } from 'vite-hub/workspace'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  workspace: { name: 'releaser' },
  capabilities: [
    agentPlugins({
      plugins: {
        local: './plugins/release-tools',
        served: pluginArchive({
          url: 'https://app.example.com/.well-known/agent-plugin/release-tools.tar.gz',
          integrity: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        }),
        shared: {
          source: github({
            repo: 'acme/agent-plugins',
            ref: '0123456789abcdef0123456789abcdef01234567',
          }),
          components: { hooks: false },
          mcp: {
            billing: { connection: 'billing' },
          },
        },
      },
    }),
  ],
})
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `plugins` | `Record<string, AgentPluginSource \| AgentPluginOptions>` | required | Plugins keyed by name (letters, digits, `_`, `-`, `.`, not starting with `.`). The key names the plugin in diagnostics, reports, tool names, and its data directory. |
| `plugins.<key>.source` | `AgentPluginSource` | required | Local directory path, pinned `github()` or local Workspace Source, or `pluginArchive()`. |
| `plugins.<key>.components` | `{ skills?, mcp?, hooks? }` | all `true` | Set a component type to `false` to skip it for this plugin. |
| `plugins.<key>.mcp` | `Record<string, { connection: string }>` | none | Bind an HTTP or SSE MCP server of the plugin to a [Connection](/docs/connections), keyed by server name in `mcp.json`. |
| `dataDir` | `string` | `".vitehub/data"` | Directory that holds materialized remote plugin roots and persistent `PLUGIN_DATA` directories. |

`pluginArchive({ url, integrity })` from `vite-hub/agent/capabilities` defines a remote archive source for loading. To build a `.tar.gz` archive when publishing an app, use `pluginArchive(plugin, options)` from `vite-hub/agent-plugins`.

## Plugin sources

Remote sources must be pinned when the Agent is defined so plugin code cannot change without a review.

| Source | Pinning rule | Notes |
| --- | --- | --- |
| Local directory path (`string`) | Local only | Loads in place. Needs a filesystem host; fails on Cloudflare Workers with [`AGENT_PLUGIN_SOURCE_INVALID`](/docs/agents/diagnostics/agent_plugin_source_invalid). |
| `pluginArchive({ url, integrity })` | Required `integrity` (`sha256-<base64>` or `sha256:<64-hex>`) | Copy `digest` from `/.well-known/agent-plugin/index.json`. Strips one top-level wrapper folder if every entry shares it. Decompresses up to 64 MiB. |
| `github({ repo, ref })` | Required full 40-character commit SHA in `ref` | Branch or tag refs fail at definition time with [`AGENT_PLUGIN_SOURCE_UNPINNED`](/docs/agents/diagnostics/agent_plugin_source_unpinned). |
| `file()`, `glob()`, `files()` | Local only | Accepted as local Workspace Sources. `fetch()`, `mcpResources()`, and custom sources are refused with [`AGENT_PLUGIN_SOURCE_UNPINNED`](/docs/agents/diagnostics/agent_plugin_source_unpinned). |

## Skills and MCP servers

### Skills

`agentPlugins()` scans `skills/<name>/SKILL.md` inside each plugin root. Each `SKILL.md` must start with a YAML frontmatter mapping whose `name` matches its folder name (lowercase letters, digits, and single hyphens, up to 64 characters) and whose `description` has 1 to 1024 non-whitespace characters. Valid Skills mount into the run Workspace at `.agents/skills/<name>/`.

### MCP servers

`agentPlugins()` parses `mcp.json` and connects valid `stdio`, `streamable-http`, and `sse` servers. Each tool is exposed to the Agent as `plugin_<plugin>_<server>_<tool>`, with non-word characters replaced by `_`.

- **`stdio` servers** run through a trusted-host Sandbox session opened once per Invocation and closed when the Invocation ends. `cwd` defaults to `PLUGIN_ROOT` and must start with `./`, `${PLUGIN_ROOT}`, or `${PLUGIN_DATA}`. Hosts that cannot start processes skip stdio servers with an `mcp.transport-unsupported` report.
- **`streamable-http` and `sse` servers** accept HTTPS URLs, or HTTP only for `localhost` and loopback IP literals (`127.x.x.x`, `[::1]`). Pass `mcp: { <server>: { connection } }` to authenticate through a Connection. Configured headers from `mcp.json` are sent only to the origin of `url`: any cross-origin request or redirect fails with [`AGENT_PLUGIN_MCP_ORIGIN_REFUSED`](/docs/agents/diagnostics/agent_plugin_mcp_origin_refused), and more than 5 redirects fail with [`AGENT_PLUGIN_MCP_REDIRECT_LIMIT`](/docs/agents/diagnostics/agent_plugin_mcp_redirect_limit).

## Portable hooks

Plugins that declare Agent Plugins 1.1.0 can ship `hooks.json` with handlers for five lifecycle events. Loading a plugin with `hooks.json` on a host that cannot start processes fails with [`AGENT_PLUGIN_HOOKS_HOST_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_hooks_host_unsupported) unless `components: { hooks: false }` is set.

| Event | When it runs | Allowed stdout JSON | Effect |
| --- | --- | --- | --- |
| `SessionStart` | Once per new root session (not resumed sessions, not child Invocations). | `{ "additional_context": "..." }` | Adds context to the first request via steering. If `UserPromptSubmit` denies, the context waits for the next prompt without re-running `SessionStart`. |
| `UserPromptSubmit` | Before the first model request and on steering input. | `{ "additional_context": "..." }` or `{ "decision": "deny", "reason": "..." }` | Adds context, or stops the run with [`AGENT_PLUGIN_PROMPT_DENIED`](/docs/agents/diagnostics/agent_plugin_prompt_denied). Any `deny` wins over context. |
| `PreToolUse` | Before each tool call (`tool_use_id`, `tool_name`, `tool_input`, optional `tool_profile`). | `{ "decision": "allow" }` or `{ "decision": "deny", "reason": "..." }` | Fails the call with [`AGENT_PLUGIN_TOOL_DENIED`](/docs/agents/diagnostics/agent_plugin_tool_denied) when any handler denies. `deny` wins over `allow`. |
| `PostToolUse` | After each tool call (`tool_result`, optional `tool_profile` with `result`). | `{ "additional_context": "..." }` | Injects context into the next step. |
| `Stop` | On root Invocations after a normal `generate` finish (`finishReason === "stop"`). Not run in stream mode or child Invocations. | `{ "decision": "continue", "reason": "..." }` | Continues the run with the reasons as steering, up to 4 times in a row (`continuation_active: true` after the first), then reports `hooks.continuation-limit` and stops. |

Each handler runs as a fresh process in a trusted-host Sandbox session with `PLUGIN_ROOT` as its working directory and the event JSON written to stdin. Handlers run with concurrency 4, a 60-second timeout, a 1 MiB stdout cap, and 8 KiB of trailing stderr kept for reports. Exit status `0` with empty or whitespace-only stdout means no opinion. Returning `{}` or exiting nonzero fails that handler with a `hooks.invocation-failed` report and never stops the turn.

On a provider Driver (`codexDriver()`, `claudeCodeDriver()`, and other harness Drivers) without native opt-in, ViteHub mediates `SessionStart`, `UserPromptSubmit`, `Stop`, and `PreToolUse`/`PostToolUse` for Agent Capability tools served over MCP. ViteHub cannot mediate the harness's own built-in tools (such as its shell and file edits) and records [`AGENT_PLUGIN_HOOKS_UNMEDIATED`](/docs/agents/diagnostics/agent_plugin_hooks_unmediated) in the plugin reports.

## Tool profiles

`PreToolUse` and `PostToolUse` accept an optional `tool_profile` so portable hooks can inspect tool calls without matching client-specific tool names.

- **MCP tools** get `tool_profile` with `name: "mcp"` automatically from `metadata.mcpServer` and `metadata.originalName` (`input: { name, arguments }`, plus `result` in `PostToolUse`).
- **Built-in ViteHub tools** declare profiles directly: Workspace `shell` (`"shell"`), Workspace `writeFile` and `appendFile` (`"file.modify"`), `fetch()` GET tools (`"web.fetch"`), and `webSearch({ mode: "tool" })` tools `web_read` (`"web.fetch"`) and `web_search` (`"web.search"`).
- **Custom tools** opt in by setting `pluginProfile` on the tool definition. ViteHub never infers a profile from a tool name.

```ts [server/capabilities/docs-reader.ts]
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineCapability } from 'vite-hub/agent'
import * as v from 'valibot'

export function docsReader(root: string) {
  return defineCapability({
    id: 'docs-reader',
    tools: {
      read_doc: {
        name: 'read_doc',
        description: 'Read a documentation file by relative path.',
        inputSchema: v.object({ path: v.string() }),
        pluginProfile: {
          name: 'file.read',
          input: (input: unknown) => {
            const path = (input as { path?: unknown }).path
            return typeof path === 'string' ? { path: resolve(root, path) } : undefined
          },
          result: (output: unknown) => typeof output === 'string'
            ? { content: [{ type: 'text', text: output }] }
            : undefined,
        },
        execute: async ({ path }) => await readFile(resolve(root, path), 'utf8'),
      },
    },
  })
}
```

Supported profile names are `"file.read"`, `"file.modify"`, `"shell"`, `"web.fetch"`, and `"web.search"`. If `input` or `result` returns `undefined`, throws, or produces a shape that fails the profile schema, ViteHub omits `tool_profile` and continues the call.

## Plugin variables and path containment

ViteHub sets two variables for every plugin process:

- `PLUGIN_ROOT`: the absolute, symlink-resolved root directory of the plugin. Remote sources materialize once to `<dataDir>/plugins/<agent>/<key>/root@<digest>`.
- `PLUGIN_DATA`: `<dataDir>/plugins/<agent>/<key>/data`. It does not depend on the digest, so data persists when you update the plugin pin. ViteHub creates it before starting the first plugin process.

Placeholders `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` expand once in stdio MCP `args`, `env` values, and `cwd`, and in hook `args`. `command` is never expanded. Both variables are added to the process environment after configured `env`, and `mcp.json` cannot declare `PLUGIN_ROOT` or `PLUGIN_DATA` in `env`.

Every path read or started from a plugin is checked both lexically and after symlink resolution (`realpath`):

- A `plugin.json` or archive entry that resolves outside the plugin root rejects the plugin with [`AGENT_PLUGIN_PATH_ESCAPES_ROOT`](/docs/agents/diagnostics/agent_plugin_path_escapes_root).
- A component location (`skills`, `mcp.json`, `hooks.json`), Skill file, `./` command, or stdio `cwd` that resolves outside its base directory is skipped and reported without stopping the rest of the plugin.

## Failure isolation and reports

`agentPlugins()` applies the narrowest failure boundary defined by Agent Plugins:

1. Missing, invalid, or escaping `plugin.json`, or an unsupported `$schema` version, rejects the plugin and stops the Invocation with an `AGENT_PLUGIN_*` error.
2. An invalid fixed location or top-level error in `mcp.json` or `hooks.json` disables only that component type.
3. An invalid Skill, an invalid or unreachable MCP server, or a failed hook handler is skipped and recorded in reports while other Skills, servers, hooks, and the turn continue.

Read recorded reports from the Invocation input with `getPluginReports()` from `vite-hub/agent/capabilities`, or open the **Plugins** panel in the Console.

```ts [server/lib/inspect-plugin-reports.ts]
import { getPluginReports } from 'vite-hub/agent/capabilities'
import type { AgentRunInput } from 'vite-hub/agent'

export function listPluginIssues(input: AgentRunInput) {
  return getPluginReports(input).map(report => `${report.plugin} ${report.code}: ${report.message}`)
}
```

## Run plugins natively in Codex or Claude Code

By default, ViteHub loads every plugin component itself and cannot mediate the built-in shell or file-edit tools of a provider harness. To hand a plugin to the harness instead, name its `agentPlugins()` key in `codexDriver({ isolated: true, plugins })` or `claudeCodeDriver({ plugins })`.

```ts [server/agents/codex-reviewer.ts]
import { codexDriver, defineAgent } from 'vite-hub/agent'
import { agentPlugins } from 'vite-hub/agent/capabilities'
import { openai } from 'vite-hub/gateways'

export default defineAgent({
  driver: codexDriver({
    gateway: openai(),
    isolated: true,
    model: 'gpt-5.5',
    plugins: ['guard'],
  }),
  capabilities: [
    agentPlugins({ plugins: { guard: './plugins/guard' } }),
  ],
})
```

```ts [server/agents/claude-reviewer.ts]
import { claudeCodeDriver, defineAgent } from 'vite-hub/agent'
import { agentPlugins } from 'vite-hub/agent/capabilities'
import { anthropic } from 'vite-hub/gateways'

export default defineAgent({
  driver: claudeCodeDriver({
    gateway: anthropic(),
    plugins: ['guard'],
  }),
  capabilities: [
    agentPlugins({ plugins: { guard: './plugins/guard' } }),
  ],
})
```

Neither Codex nor Claude Code reads Agent Plugins 1.1.0 packages unchanged. ViteHub stages a native wrapper per Invocation and starts hook handlers (and Claude Code stdio MCP servers) through a shim (`vitehub-plugin-shim.mjs`) that maps native input and output to the portable format, sets `PLUGIN_ROOT` and `PLUGIN_DATA`, enforces the 60-second timeout and 1 MiB stdout cap, and exits `1` on failure (never `2`, which blocks natively). Native hook input omits `tool_profile`.

| Behavior | `codexDriver({ isolated: true, plugins })` | `claudeCodeDriver({ plugins })` |
| --- | --- | --- |
| Parts loaded by the harness | **Hooks only.** Skills and MCP servers stay with `agentPlugins()`. | **Skills, MCP servers, and hooks** through `--plugin-dir`. ViteHub skips loading them itself. |
| Staging | Copies plugin files without `skills/` or `mcp.json`, writes `.codex-plugin/plugin.json` and `hooks/hooks.json`, installs via a staged local marketplace (`codex plugin marketplace add` and `codex plugin add`), and trusts each hook hash via `codex app-server` `hooks/list`. | Writes a wrapper with `.claude-plugin/plugin.json`, `.claude-plugin/mcp.json`, `.claude-plugin/hooks.json`, and `skills/` without copying the full root. |
| Isolation and auth | Requires `isolated: true`. Rejects `credentials`, `driver.env.CODEX_HOME`, `providerSettings.homePath`, `chatgpt()`, emulator, and Sandboxes with [`AGENT_PLUGIN_CODEX_HOME_REQUIRED`](/docs/agents/diagnostics/agent_plugin_codex_home_required). Sign in with a `gateway` such as `openai()`. | Creates a private empty `CLAUDE_CONFIG_DIR` and disables the five built-in plugins (`cc-plugin-*@builtin`). Rejects Sandboxes and `driver.env.CLAUDE_CONFIG_DIR` with [`AGENT_PLUGIN_DRIVER_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_driver_unsupported). Sign in with `gateway` or `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` in `driver.env`. |
| Duplicate `manifest.name` | Refused with [`AGENT_PLUGIN_CODEX_INSTALL_FAILED`](/docs/agents/diagnostics/agent_plugin_codex_install_failed). | Staged per plugin key. |
| `PreToolUse` `allow` | Maps `{ decision: "allow" }` to native `permissionDecision: "allow"`. | Exits `0` silently so Claude Code's permission rules still apply. |

Naming a key not present in `agentPlugins({ plugins })` fails with [`AGENT_PLUGIN_DRIVER_UNKNOWN`](/docs/agents/diagnostics/agent_plugin_driver_unknown). Other provider Drivers reject `plugins` with `AGENT_R0454`.

## Diagnostics

Each error carries a stable code and links to its diagnostics page.

| Code | When it is raised |
| --- | --- |
| [`AGENT_PLUGIN_SOURCE_INVALID`](/docs/agents/diagnostics/agent_plugin_source_invalid) | Invalid plugin key, missing directory, or local directory on a host without a filesystem. |
| [`AGENT_PLUGIN_SOURCE_UNPINNED`](/docs/agents/diagnostics/agent_plugin_source_unpinned) | Remote source has no full commit SHA (`github()`) or no SHA-256 `integrity` (`pluginArchive()`). |
| [`AGENT_PLUGIN_ARCHIVE_UNAVAILABLE`](/docs/agents/diagnostics/agent_plugin_archive_unavailable) | `pluginArchive()` URL answered with a non-2xx HTTP status. |
| [`AGENT_PLUGIN_ARCHIVE_INTEGRITY_MISMATCH`](/docs/agents/diagnostics/agent_plugin_archive_integrity_mismatch) | Downloaded archive SHA-256 digest does not match `integrity`. |
| [`INTERNAL_TAR_INVALID`](/docs/development/diagnostics/internal_tar_invalid) | Archive is not valid gzip, exceeds 64 MiB decompressed, or has a malformed tar entry size. |
| [`AGENT_PLUGIN_MANIFEST_INVALID`](/docs/agents/diagnostics/agent_plugin_manifest_invalid) | Missing or invalid root `plugin.json`. |
| [`AGENT_PLUGIN_VERSION_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_version_unsupported) | `plugin.json` declares a `$schema` version other than 1.0.0 or 1.1.0. |
| [`AGENT_PLUGIN_PATH_ESCAPES_ROOT`](/docs/agents/diagnostics/agent_plugin_path_escapes_root) | `plugin.json` or an archive/source path resolves outside the plugin root. |
| [`AGENT_PLUGIN_HOOKS_HOST_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_hooks_host_unsupported) | Plugin has `hooks.json` on a host that cannot spawn processes. |
| [`AGENT_PLUGIN_HOOKS_UNMEDIATED`](/docs/agents/diagnostics/agent_plugin_hooks_unmediated) | Recorded in reports when a provider Driver without native opt-in runs a plugin with `PreToolUse` or `PostToolUse` hooks. |
| [`AGENT_PLUGIN_SANDBOX_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_sandbox_unsupported) | Sandbox session lacks `fs.realpath()`, `spawn()`, or stdin forwarding for plugin processes. |
| [`AGENT_PLUGIN_MCP_ORIGIN_REFUSED`](/docs/agents/diagnostics/agent_plugin_mcp_origin_refused) | Remote plugin MCP request or redirect left the origin of the server URL. |
| [`AGENT_PLUGIN_MCP_REDIRECT_LIMIT`](/docs/agents/diagnostics/agent_plugin_mcp_redirect_limit) | Remote plugin MCP server exceeded 5 redirects. |
| [`AGENT_PLUGIN_MCP_PROCESS_STOPPED`](/docs/agents/diagnostics/agent_plugin_mcp_process_stopped) | Attempted to send a message to a plugin stdio MCP process that already stopped. |
| [`AGENT_PLUGIN_PROMPT_DENIED`](/docs/agents/diagnostics/agent_plugin_prompt_denied) | A `UserPromptSubmit` hook returned `{ decision: "deny", reason }`. |
| [`AGENT_PLUGIN_TOOL_DENIED`](/docs/agents/diagnostics/agent_plugin_tool_denied) | A `PreToolUse` hook returned `{ decision: "deny", reason }`. |
| [`AGENT_PLUGIN_DRIVER_UNKNOWN`](/docs/agents/diagnostics/agent_plugin_driver_unknown) | `codexDriver({ plugins })` or `claudeCodeDriver({ plugins })` named a key not in `agentPlugins()`. |
| [`AGENT_PLUGIN_DRIVER_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_driver_unsupported) | `claudeCodeDriver({ plugins })` used with a Sandbox or `driver.env.CLAUDE_CONFIG_DIR`. |
| [`AGENT_PLUGIN_CODEX_HOME_REQUIRED`](/docs/agents/diagnostics/agent_plugin_codex_home_required) | `codexDriver({ plugins })` used without `isolated: true`, or with a conflicting Home, `chatgpt()`, emulator, or Sandbox. |
| [`AGENT_PLUGIN_CODEX_INSTALL_FAILED`](/docs/agents/diagnostics/agent_plugin_codex_install_failed) | `codex plugin marketplace add` / `codex plugin add` failed, or two native plugins share one `manifest.name`. |
| [`AGENT_PLUGIN_CODEX_HOOKS_UNLISTED`](/docs/agents/diagnostics/agent_plugin_codex_hooks_unlisted) | `codex app-server` did not answer `hooks/list` when trusting native plugin hooks. |

## Known limits

- **Native hook firing in Codex and Claude Code**: Staging, installation, hook listing and trust, and shim translation are tested, but hooks firing inside real Codex or Claude Code requires a live model turn and was not verified end to end (including `PLUGIN_ROOT` and `PLUGIN_DATA` inside harness hook environments and relative MCP command resolution during a live turn).
- **Stream mode**: `streamAgent()` does not run `Stop` hooks because a closed stream cannot continue. Only `generate` runs `Stop` continuation.
- **Windows `.cmd` launchers**: ViteHub starts plugin hook and stdio MCP processes through POSIX `sh` (`sh -c 'exec "$0" "$@"'`), so Windows `.cmd` and `.bat` launchers are not supported.
- **Hosts without processes**: On Cloudflare Workers, local directory sources fail, `hooks.json` fails unless `components: { hooks: false }`, and stdio MCP servers are skipped. Skills and HTTP or SSE MCP servers work.

## Related pages

- [Publish an Agent Plugin](/docs/agents/publish-a-plugin)
- [Skills capability](/docs/agents/capabilities/skills)
- [MCP capability](/docs/agents/capabilities/mcp)
- [Agent Drivers](/docs/agents/agent-drivers)
- [Official capabilities](/docs/agents/capabilities/official)

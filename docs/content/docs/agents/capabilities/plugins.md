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
| `dataDir` | `string` | `".vitehub/data"` | Directory that holds materialized plugin roots and the `PLUGIN_DATA` directories. |

## Plugin sources

Remote sources must be pinned, so plugin code cannot change without a review.

| Source | Pinning rule | Notes |
| --- | --- | --- |
| Local directory path (`string`) | Local only | Loads in place. Needs a filesystem host; fails on Cloudflare Workers with [`AGENT_PLUGIN_SOURCE_INVALID`](/docs/agents/diagnostics/agent_plugin_source_invalid). |
| `pluginArchive({ url, integrity })` | Required `integrity` (`sha256-<base64>` or `sha256:<64-hex>`) | Copy `digest` from the app's `/.well-known/agent-plugin/index.json`. One top-level folder shared by every entry is stripped. Up to 64 MiB decompressed. This is not the `pluginArchive()` of `vite-hub/agent-plugins`, which builds an archive. |
| `github({ repo, ref })` | Required full 40-character commit SHA in `ref` | Branch or tag refs fail at definition time with [`AGENT_PLUGIN_SOURCE_UNPINNED`](/docs/agents/diagnostics/agent_plugin_source_unpinned). |
| `file()`, `glob()`, `files()` | Local only | Local Workspace Sources. `fetch()`, `mcpResources()`, and custom sources fail with [`AGENT_PLUGIN_SOURCE_UNPINNED`](/docs/agents/diagnostics/agent_plugin_source_unpinned). |

An archive or pinned `github()` plugin is loaded once per Agent and reused by later Invocations. A local directory is read again on every Invocation, so edits show up on the next run.

## Skills

`agentPlugins()` reads `skills/<name>/SKILL.md` in each plugin root. The YAML frontmatter needs a `name` equal to the folder name (lowercase letters, digits, and single hyphens, up to 64 characters) and a `description` of 1 to 1024 characters that is not blank. Valid Skills mount into the run Workspace at `.agents/skills/<name>/`.

## MCP servers

`agentPlugins()` connects the valid `stdio`, `streamable-http`, and `sse` servers in `mcp.json`. Each tool reaches the Agent as `plugin_<key>_<server>_<tool>`, with non-word characters replaced by `_`.

- **`stdio` servers** run in a trusted-host Sandbox session that opens once per Invocation and closes with it. `cwd` defaults to `PLUGIN_ROOT` and must start with `./`, `${PLUGIN_ROOT}`, or `${PLUGIN_DATA}`. Hosts that cannot start processes skip them with an `mcp.transport-unsupported` report.
- **`streamable-http` and `sse` servers** need an HTTPS URL. HTTP works only for `localhost`, `127.x.x.x`, and `[::1]`. Set `mcp: { <server>: { connection } }` to authenticate through a Connection. Headers from `mcp.json` go only to the origin of `url`: a cross-origin request or redirect fails with [`AGENT_PLUGIN_MCP_ORIGIN_REFUSED`](/docs/agents/diagnostics/agent_plugin_mcp_origin_refused), and a sixth redirect fails with [`AGENT_PLUGIN_MCP_REDIRECT_LIMIT`](/docs/agents/diagnostics/agent_plugin_mcp_redirect_limit).

## Portable hooks

Agent Plugins 1.1.0 packages can ship `hooks.json` with handlers for five events. On a host that cannot start processes, a plugin with `hooks.json` fails with [`AGENT_PLUGIN_HOOKS_HOST_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_hooks_host_unsupported) unless `components: { hooks: false }` is set.

| Event | When it runs | Allowed stdout JSON | Effect |
| --- | --- | --- | --- |
| `SessionStart` | Once per new root session (not resumed sessions, not child Invocations). | `{ "additional_context": "..." }` | Adds context to the first request via steering. If `UserPromptSubmit` denies, the context waits for the next prompt without re-running `SessionStart`. |
| `UserPromptSubmit` | Before the first model request and on steering input. | `{ "additional_context": "..." }` or `{ "decision": "deny", "reason": "..." }` | Adds context, or stops the run with [`AGENT_PLUGIN_PROMPT_DENIED`](/docs/agents/diagnostics/agent_plugin_prompt_denied). Any `deny` wins over context. |
| `PreToolUse` | Before each tool call (`tool_use_id`, `tool_name`, `tool_input`, optional `tool_profile`). | `{ "decision": "allow" }` or `{ "decision": "deny", "reason": "..." }` | Fails the call with [`AGENT_PLUGIN_TOOL_DENIED`](/docs/agents/diagnostics/agent_plugin_tool_denied) when any handler denies. `deny` wins over `allow`. |
| `PostToolUse` | After each tool call (`tool_result`, optional `tool_profile` with `result`). | `{ "additional_context": "..." }` | Injects context into the next step. |
| `Stop` | On root Invocations after a normal `generate` finish (`finishReason === "stop"`). Not run in stream mode or child Invocations. | `{ "decision": "continue", "reason": "..." }` | Continues the run with the reasons as steering, up to 4 times in a row (`continuation_active: true` after the first), then reports `hooks.continuation-limit` and stops. |

Each handler runs as a new process in a trusted-host Sandbox session, in `PLUGIN_ROOT`, with the event JSON on stdin. Up to 4 handlers run at once, each with a 60-second timeout and a 1 MiB stdout limit. Exit `0` with empty or whitespace-only stdout means no opinion. Output the event does not allow, such as `{}`, or a nonzero exit fails that handler with a `hooks.invocation-failed` report. The turn goes on.

On a provider Driver such as `codexDriver()` or `claudeCodeDriver()`, ViteHub runs `SessionStart`, `UserPromptSubmit`, and `Stop` itself, and runs `PreToolUse` and `PostToolUse` around the Agent tools it serves to the harness over MCP. It cannot see the harness's own tools, such as its shell and file edits. For a plugin with `PreToolUse` or `PostToolUse` hooks, it adds a `hooks.unmediated` report whose message comes from [`AGENT_PLUGIN_HOOKS_UNMEDIATED`](/docs/agents/diagnostics/agent_plugin_hooks_unmediated). To have the harness run the hooks, see [Run plugins natively](#run-plugins-natively-in-codex-or-claude-code).

## Tool profiles

`PreToolUse` and `PostToolUse` input can carry a `tool_profile`, so a hook can check a tool call without knowing client-specific tool names.

- **MCP tools** get `name: "mcp"` with `input: { name, arguments }`, plus `result` in `PostToolUse`.
- **ViteHub tools** declare their own: Workspace `shell` (`"shell"`), Workspace `writeFile` and `appendFile` (`"file.modify"`), `fetch()` GET tools (`"web.fetch"`), and the `webSearch({ mode: "tool" })` tools `web_read` (`"web.fetch"`) and `web_search` (`"web.search"`).
- **Custom tools** set `pluginProfile`. ViteHub never guesses a profile from a tool name.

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

Profile names are `"file.read"`, `"file.modify"`, `"shell"`, `"web.fetch"`, and `"web.search"`. If `input` or `result` returns `undefined`, throws, or returns a shape the profile does not allow, the hook gets no `tool_profile` and the call goes on.

## Plugin variables and path containment

Every plugin process gets two variables:

- `PLUGIN_ROOT`: the absolute plugin root, with symlinks resolved. Remote sources materialize to `<dataDir>/plugins/<agent>/<key>/root@<digest>`.
- `PLUGIN_DATA`: `<dataDir>/plugins/<agent>/<key>/data`. The path has no digest, so data survives a new pin. ViteHub creates it before the first plugin process starts.

`${PLUGIN_ROOT}` and `${PLUGIN_DATA}` expand once in stdio MCP `args`, `env` values, and `cwd`, and in hook `args`. `command` never expands. Both variables override the configured `env`, and `mcp.json` may not set them.

Paths are checked as written and again after symlinks are resolved:

- A `plugin.json` or archive entry outside the plugin root rejects the plugin with [`AGENT_PLUGIN_PATH_ESCAPES_ROOT`](/docs/agents/diagnostics/agent_plugin_path_escapes_root).
- A component location (`skills`, `mcp.json`, `hooks.json`), Skill file, `./` command, or stdio `cwd` outside its base directory is skipped with a report. The rest of the plugin still loads.

## Failure isolation and reports

A failure stops only the smallest part it touches:

1. A missing, invalid, or escaping `plugin.json`, or an unsupported `$schema` version, rejects the plugin and stops the Invocation with an `AGENT_PLUGIN_*` error.
2. An invalid location or a top-level error in `mcp.json` or `hooks.json` turns off only that component.
3. An invalid Skill, a broken MCP server, or a failed hook handler is skipped with a report. Everything else keeps running.

Read the reports with `getPluginReports()` from `vite-hub/agent/capabilities`, or in the **Plugins** view of the Console's **Capabilities** tab.

```ts [server/lib/inspect-plugin-reports.ts]
import { getPluginReports } from 'vite-hub/agent/capabilities'
import type { AgentRunInput } from 'vite-hub/agent'

export function listPluginIssues(input: AgentRunInput) {
  return getPluginReports(input).map(report => `${report.plugin} ${report.code}: ${report.message}`)
}
```

## Run plugins natively in Codex or Claude Code

To hand a plugin to the harness, so its hooks also see the harness's own tools, name its `agentPlugins()` key in `codexDriver({ isolated: true, plugins })` or `claudeCodeDriver({ plugins })`.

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

Neither harness reads an Agent Plugins package as it is, so ViteHub stages a native copy per Invocation. Hook handlers, and Claude Code's stdio MCP servers, start through a shim (`vitehub-plugin-shim.mjs`). It translates native input and output, sets `PLUGIN_ROOT` and `PLUGIN_DATA`, applies the same 60-second and 1 MiB limits, and exits `1` on failure, never `2`, which would block. Native hook input has no `tool_profile`.

| Behavior | `codexDriver({ isolated: true, plugins })` | `claudeCodeDriver({ plugins })` |
| --- | --- | --- |
| Run by the harness | Hooks only. Skills and MCP servers stay with `agentPlugins()`. | Skills, MCP servers, and hooks, through `--plugin-dir`. ViteHub does not load them itself. |
| Staging | Copies the plugin without `skills/` and `mcp.json`, adds `.codex-plugin/plugin.json` and `hooks/hooks.json`, installs it with `codex plugin marketplace add` and `codex plugin add`, and trusts the hooks that `codex app-server` lists. | Writes `.claude-plugin/` manifest, MCP, and hooks files plus the valid Skills. The plugin root is not copied. |
| Home and sign-in | Needs `isolated: true`. `credentials`, `driver.env.CODEX_HOME`, `providerSettings.homePath`, `chatgpt()`, the emulator, and Sandboxes fail with [`AGENT_PLUGIN_CODEX_HOME_REQUIRED`](/docs/agents/diagnostics/agent_plugin_codex_home_required). Sign in with a `gateway` such as `openai()`. | Runs with a private, empty `CLAUDE_CONFIG_DIR` and the built-in plugins off. Sandboxes and `driver.env.CLAUDE_CONFIG_DIR` fail with [`AGENT_PLUGIN_DRIVER_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_driver_unsupported). Sign in with `gateway`, or `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` in `driver.env`. |
| Two plugins with one `manifest.name` | Fails with [`AGENT_PLUGIN_CODEX_INSTALL_FAILED`](/docs/agents/diagnostics/agent_plugin_codex_install_failed). | Allowed. Each is staged under its key. |
| `PreToolUse` `allow` | Becomes a native allow. | Ignored, so Claude Code's permission rules still apply. |

A key that `agentPlugins({ plugins })` does not have fails with [`AGENT_PLUGIN_DRIVER_UNKNOWN`](/docs/agents/diagnostics/agent_plugin_driver_unknown). Other provider Drivers reject `plugins` with [`AGENT_R0454`](/docs/agents/diagnostics/agent_r0454).

## Other diagnostics

Besides the codes above, a run can fail with these. [Agent diagnostics](/docs/agents/diagnostics) lists every code.

| Code | When it is raised |
| --- | --- |
| [`AGENT_PLUGIN_SOURCE_INVALID`](/docs/agents/diagnostics/agent_plugin_source_invalid) | Invalid plugin key, a source root that is not a directory, or a local directory on a host without a filesystem. |
| [`AGENT_PLUGIN_ARCHIVE_UNAVAILABLE`](/docs/agents/diagnostics/agent_plugin_archive_unavailable) | The `pluginArchive()` URL answered with a non-2xx status. |
| [`AGENT_PLUGIN_ARCHIVE_INTEGRITY_MISMATCH`](/docs/agents/diagnostics/agent_plugin_archive_integrity_mismatch) | The downloaded archive does not match `integrity`. |
| [`INTERNAL_TAR_INVALID`](/docs/development/diagnostics/internal_tar_invalid) | The archive is not gzip, is over 64 MiB decompressed, or has a bad tar entry size. |
| [`AGENT_PLUGIN_MANIFEST_INVALID`](/docs/agents/diagnostics/agent_plugin_manifest_invalid) | The root `plugin.json` is missing or invalid. |
| [`AGENT_PLUGIN_VERSION_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_version_unsupported) | `plugin.json` declares a `$schema` version other than 1.0.0 or 1.1.0. |
| [`AGENT_PLUGIN_SANDBOX_UNSUPPORTED`](/docs/agents/diagnostics/agent_plugin_sandbox_unsupported) | The Sandbox session cannot resolve real paths or start processes. |
| [`AGENT_PLUGIN_MCP_PROCESS_STOPPED`](/docs/agents/diagnostics/agent_plugin_mcp_process_stopped) | A message was sent to a stdio MCP process that already stopped. |
| [`AGENT_PLUGIN_CODEX_HOOKS_UNLISTED`](/docs/agents/diagnostics/agent_plugin_codex_hooks_unlisted) | `codex app-server` did not answer `hooks/list` while ViteHub trusted the plugin hooks. |

## Known limits

- **Native loading**: tests cover staging, install, hook trust, and the shim, but not hooks firing in a live Codex or Claude Code turn.
- **Stream mode**: `streamAgent()` never runs `Stop`, because a closed stream cannot continue.
- **POSIX shell**: hook handlers and stdio MCP servers start as `exec <command> <args>` shell text, so the host needs a POSIX `sh`.
- **Hosts without processes**: on Cloudflare Workers, local directory sources fail, `hooks.json` fails unless `components: { hooks: false }`, and stdio MCP servers are skipped. Skills and HTTP or SSE MCP servers work.

## Related pages

- [Publish an Agent Plugin](/docs/agents/publish-a-plugin)
- [Skills capability](/docs/agents/capabilities/skills)
- [MCP capability](/docs/agents/capabilities/mcp)
- [Agent Drivers](/docs/agents/agent-drivers)
- [Official capabilities](/docs/agents/capabilities/official)

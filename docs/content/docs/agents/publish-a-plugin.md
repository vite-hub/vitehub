---
title: Publish an Agent Plugin
description: Package a ViteHub app's Skills, MCP server, and hooks as an Agent Plugins 1.1.0 package, serve it over HTTP, and emit or validate it with the CLI.
navigation.title: Publish a plugin
navigation.order: 34
navigation.group: Define
icon: i-lucide-package-plus
navigation.kind: Guide
---

`vite-hub/agent-plugins` packages a ViteHub app's Skills, MCP server, and hooks as an Agent Plugins 1.1.0 package. It uses web APIs only, so it runs on Node.js, Cloudflare Workers, and Vercel. To load plugins inside a ViteHub Agent, see [Agent Plugins](/docs/agents/capabilities/plugins).

## Define a plugin

Call `definePlugin()` once and export the frozen `Plugin`. It checks the manifest, Skills, routes, files, icon, and hooks at definition time and throws `PLUGIN_*` errors before a request runs.

```ts [server/plugin.ts]
import { definePlugin, remoteHook } from 'vite-hub/agent-plugins'
import { defineSkills } from 'vite-hub/skills'

export const plugin = definePlugin({
  name: 'release-tools',
  version: '1.0.0',
  description: 'Ship releases of this app.',
  skills: defineSkills(
    import.meta.glob<string>('../skills/**', { query: '?raw', import: 'default', eager: true }),
  ),
  mcp: {},
  hooks: {
    PreToolUse: [remoteHook()],
  },
})
```

| Field | What `definePlugin()` writes | Rules |
| --- | --- | --- |
| `name` | `plugin.json` | 1 to 64 characters of `a-z`, `0-9`, `-`, and `.`, alphanumeric first and last, no `--` or `..`. |
| `displayName`, `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords`, `privacyPolicyUrl`, `termsOfServiceUrl`, `extensions` | `plugin.json` | Checked against the Agent Plugins 1.1.0 manifest schema (`$schema` is added first). |
| `skills` | `skills/<name>/**` | Array of `Skill` objects, such as from `defineSkills()`. Skill names must be unique. |
| `mcp` | `mcp.json` | `{ route?: string }` (defaults to `"/mcp"`). Publishes the app MCP server as a `streamable-http` entry named after `plugin.name`. |
| `hooks` | `hooks.json` (and `hooks/vitehub-remote-hook.mjs` for `remoteHook()`) | Keys are `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`. Each handler is `remoteHook()` or `{ command, args?, extensions? }`. A `./` command must exist in `files`. |
| `icon` | `assets/icon.png` | `Uint8Array` with a valid PNG header. |
| `files` | Package root paths | `Record<string, string \| Uint8Array>`. Relative paths without `..`, `.`, `\`, or leading `/`, max 100 bytes after the last `/`. Cannot target `plugin.json`, `mcp.json`, `hooks.json`, `hooks/vitehub-remote-hook.mjs`, `skills/`, or `assets/`. |

## Serve the package

Mount `servePlugin()` in a server middleware. It returns `undefined` for requests outside `/.well-known/agent-plugin/` so other routes keep running.

```ts [server/middleware/plugin.ts]
import { defineHandler } from 'vite-hub/server'
import { servePlugin } from 'vite-hub/agent-plugins'
import { plugin } from '../plugin'

export default defineHandler(event => servePlugin(event.req, plugin))
```

`servePlugin()` uses the request's origin for `mcp.json` and remote hook URLs, and serves three paths:

| Route | Content-Type | Body |
| --- | --- | --- |
| `/.well-known/agent-plugin/index.json` | `application/json` | `{ "name", "version", "digest" }` where `digest` is `sha256:<hex>` of the `.tar.gz`. |
| `/.well-known/agent-plugin/<name>.tar.gz` | `application/gzip` | `.tar.gz` archive with `plugin.json` at its root and mode `0o755` on `./` hook executables. |
| `/.well-known/agent-plugin/<name>/<path>` | By extension (`json`, `md`, `mjs`, `png`, else `application/octet-stream`) | Individual package file. |

Responses include `ETag` (answering `If-None-Match` with `304`), `Cache-Control` (default `public, max-age=60`), `Content-Security-Policy: default-src 'none'; sandbox`, and `X-Content-Type-Options: nosniff`. Non-`GET`/`HEAD` requests under the prefix receive `405`, and unknown paths receive `404`. Pass `{ base, cacheControl }` as the third argument to mount under a path prefix or change caching.

## Answer remote hooks

`remoteHook({ route? })` adds `hooks/vitehub-remote-hook.mjs` to the package and registers `node ${PLUGIN_ROOT}/hooks/vitehub-remote-hook.mjs <url>` in `hooks.json`. The default route is `/.well-known/agent-plugin-hooks/<name>`.

Answer those POST requests with `handlePluginHook()`:

```ts [server/middleware/plugin-hooks.ts]
import { defineHandler } from 'vite-hub/server'
import { handlePluginHook } from 'vite-hub/agent-plugins'
import { plugin } from '../plugin'

export default defineHandler(event => handlePluginHook(event.req, plugin, {
  PreToolUse(input) {
    if (input.tool_profile?.name === 'mcp' && input.tool_profile.input.name === 'deploy') {
      return { decision: 'deny', reason: 'Deploy from CI, not from an agent.' }
    }
    return undefined
  },
}))
```

`handlePluginHook()` returns `undefined` for unrelated paths and enforces the Agent Plugins 1.1.0 hook contract:

- Validates the JSON body against the event input schema and drops extra fields (`400` on invalid input, `404` if the plugin has no remote hook for that event at that route, `405` for methods other than `POST`).
- Returns `200` JSON with only the output fields the event allows, or `204` when the handler returns `undefined` (no opinion) or no handler is provided for that event.
- Returns `500` when a handler returns a shape the event does not allow, so the client records a failed hook.

## Build archives and digests in code

Use `pluginFiles()`, `pluginArchive()`, and `pluginDigest()` from `vite-hub/agent-plugins` when you build artifacts offline or upload archives to storage.

```ts [scripts/pack-plugin.ts]
import { pluginArchive, pluginDigest, pluginFiles } from 'vite-hub/agent-plugins'
import { plugin } from '../server/plugin'

const origin = 'https://app.example.com'
const files = pluginFiles(plugin, { origin })
const archive = await pluginArchive(plugin, { origin })
const digest = await pluginDigest(plugin, { origin })
console.log(Object.keys(files).length, archive.byteLength, digest)
```

Plugins with `mcp` or a `remoteHook()` require `origin` (scheme and host only). HTTP is allowed only for `localhost` and loopback IP literals; any other host requires HTTPS. Because gzip compression output can vary across runtimes, persist the `Uint8Array` returned by `pluginArchive()` together with any `pluginDigest()` value you store.

## Emit and validate with the CLI

The `vitehub plugin` command does not load your project config. Both subcommands accept `--json` and exit with `1` when the package has validation problems.

```bash [Terminal]
pnpm vitehub plugin emit --from https://app.example.com --out dist/plugin
pnpm vitehub plugin validate dist/plugin
pnpm vitehub plugin validate release-tools.tar.gz --json
```

- `vitehub plugin emit --from <source> --out <dir>` reads a served app origin (checking the `.tar.gz` against `index.json`'s `digest`), a `.tar.gz` URL or file, or a directory. It validates the package before writing, refuses a non-empty `--out` directory, writes nothing if invalid, and marks `./` command files executable (`0o755`).
- `vitehub plugin validate <dir|file.tar.gz|url>` checks `plugin.json`, fixed locations (`skills`, `mcp.json`, `hooks.json`), Skill frontmatter, `./` commands, `assets/`, and symlink containment against Agent Plugins 1.0.0 and 1.1.0.

```txt [Output]
release-tools 1.0.0 (Agent Plugins 1.1.0)
skills: release-notes
MCP servers: release-tools
hooks: PreToolUse
The package is valid.
```

## Diagnostics

| Code | When it is raised |
| --- | --- |
| [`PLUGIN_NAME_INVALID`](/docs/development/diagnostics/plugin_name_invalid) | `definePlugin({ name })` is not a valid portable plugin name. |
| [`PLUGIN_MANIFEST_INVALID`](/docs/development/diagnostics/plugin_manifest_invalid) | Metadata fields or `extensions` do not match the 1.1.0 manifest schema. |
| [`PLUGIN_SKILL_DUPLICATE`](/docs/development/diagnostics/plugin_skill_duplicate) | Two entries in `skills` share one `name`. |
| [`PLUGIN_FILE_PATH_INVALID`](/docs/development/diagnostics/plugin_file_path_invalid) | A path in `files` is unsafe, targets a reserved path, or exceeds ustar header limits. |
| [`PLUGIN_ICON_NOT_PNG`](/docs/development/diagnostics/plugin_icon_not_png) | `icon` bytes do not start with the PNG signature. |
| [`PLUGIN_ROUTE_INVALID`](/docs/development/diagnostics/plugin_route_invalid) | `mcp.route` or `remoteHook({ route })` is not a single-slash app path without query or fragment. |
| [`PLUGIN_HOOK_INVALID`](/docs/development/diagnostics/plugin_hook_invalid) | Hook event has an empty list, an invalid command token, or a `./` command missing from `files`. |
| [`PLUGIN_ORIGIN_INVALID`](/docs/development/diagnostics/plugin_origin_invalid) | `pluginFiles()`, `pluginArchive()`, or `pluginDigest()` called without a valid `origin` when `mcp` or a remote hook is present. |
| [`PLUGIN_MCP_URL_INSECURE`](/docs/development/diagnostics/plugin_mcp_url_insecure) | Derived MCP server URL uses HTTP on a non-loopback host. |
| [`PLUGIN_HOOK_URL_INSECURE`](/docs/development/diagnostics/plugin_hook_url_insecure) | Derived remote hook URL uses HTTP on a non-loopback host. |
| [`CLI_PLUGIN_OUT_NOT_EMPTY`](/docs/cli/diagnostics/cli_plugin_out_not_empty) | `vitehub plugin emit --out` points to a directory that already has files. |
| [`CLI_PLUGIN_SOURCE_UNAVAILABLE`](/docs/cli/diagnostics/cli_plugin_source_unavailable) | CLI could not read the source directory, archive, or `index.json`, or the archive digest did not match. |
| [`INTERNAL_TAR_INVALID`](/docs/development/diagnostics/internal_tar_invalid) | Archive is not valid gzip, exceeds 64 MiB decompressed, or has a malformed tar entry. |

## Related pages

- [Agent Plugins capability](/docs/agents/capabilities/plugins)
- [Skills capability](/docs/agents/capabilities/skills)
- [MCP server](/docs/mcp)
- [CLI command index](/docs/cli/commands)

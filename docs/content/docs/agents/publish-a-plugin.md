---
title: Publish an Agent Plugin
description: Package a ViteHub app's Skills, MCP server, and hooks as an Agent Plugins 1.1.0 package, serve it over HTTP, and emit or validate it with the CLI.
navigation.title: Publish a plugin
navigation.order: 34
navigation.group: Define
icon: i-lucide-package-plus
navigation.kind: Guide
---

`vite-hub/agent-plugins` packages a ViteHub app's Skills, MCP server, and hooks as an Agent Plugins 1.1.0 package. It uses web APIs only, so it runs on any host, Cloudflare Workers included. To load plugins in a ViteHub Agent, see [Agent Plugins](/docs/agents/capabilities/plugins).

## Define a plugin

Call `definePlugin()` once and export the result. It checks the manifest, Skills, routes, files, icon, and hooks as soon as it is called and throws `PLUGIN_*` errors, before any request.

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
| `displayName`, `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords`, `privacyPolicyUrl`, `termsOfServiceUrl`, `extensions` | `plugin.json` | Checked against the 1.1.0 manifest schema. `$schema` is added first. |
| `skills` | `skills/<name>/**` | Array of `Skill` objects, such as from `defineSkills()`. Skill names must be unique. |
| `mcp` | `mcp.json` | `{ route?: string }`, default `"/mcp"`. Lists the app MCP server as a `streamable-http` server named after the plugin. |
| `hooks` | `hooks.json` (and `hooks/vitehub-remote-hook.mjs` for `remoteHook()`) | Keys are `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`. Each handler is `remoteHook()` or `{ command, args?, extensions? }`. A `./` command must exist in `files`. |
| `icon` | `assets/icon.png` | `Uint8Array` with a valid PNG header. |
| `files` | Paths from the package root | `Record<string, string \| Uint8Array>`. Relative paths with no `.` or `..` segment, `\`, or leading `/`. A path over 100 bytes must split at a `/` into at most 155 and 100 bytes. Cannot target `plugin.json`, `mcp.json`, `hooks.json`, `hooks/vitehub-remote-hook.mjs`, `skills/`, or `assets/`. |

## Serve the package

Mount `servePlugin()` in a server middleware. It returns `undefined` for requests outside `/.well-known/agent-plugin/`, so other routes still run.

```ts [server/middleware/plugin.ts]
import { defineHandler } from 'vite-hub/server'
import { servePlugin } from 'vite-hub/agent-plugins'
import { plugin } from '../plugin'

export default defineHandler(event => servePlugin(event.req, plugin))
```

The request's origin goes into the `mcp.json` and remote hook URLs. Three paths are served:

| Route | Content-Type | Body |
| --- | --- | --- |
| `/.well-known/agent-plugin/index.json` | `application/json` | `{ "name", "version", "digest" }` where `digest` is `sha256:<hex>` of the `.tar.gz`. |
| `/.well-known/agent-plugin/<name>.tar.gz` | `application/gzip` | `.tar.gz` archive with `plugin.json` at its root and mode `0o755` on `./` hook executables. |
| `/.well-known/agent-plugin/<name>/<path>` | By extension (`json`, `md`, `mjs`, `png`, else `application/octet-stream`) | Individual package file. |

Responses carry an `ETag` (`If-None-Match` gets `304`), `Cache-Control: public, max-age=60` by default, `Content-Security-Policy: default-src 'none'; sandbox`, and `X-Content-Type-Options: nosniff`. Other methods than `GET` and `HEAD` get `405`, and unknown paths get `404`. Pass `{ base, cacheControl }` as the third argument to mount under a path prefix or change caching.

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

`handlePluginHook()` returns `undefined` for unrelated paths. For a hook route it answers:

- `400` for a body that is not valid input for the event, `404` if the plugin has no remote hook for that event at that route, and `405` for methods other than `POST`. Extra input fields are dropped.
- `200` with only the output fields the event allows, or `204` when the handler returns `undefined` or the event has no handler.
- `500` when the handler returns a shape the event does not allow, so the client records a failed hook.

## Build archives and digests in code

Use `pluginFiles()`, `pluginArchive()`, and `pluginDigest()` to build the package outside a request, for example to upload the archive to storage.

```ts [scripts/pack-plugin.ts]
import { pluginArchive, pluginDigest, pluginFiles } from 'vite-hub/agent-plugins'
import { plugin } from '../server/plugin'

const origin = 'https://app.example.com'
const files = pluginFiles(plugin, { origin })
const archive = await pluginArchive(plugin, { origin })
const digest = await pluginDigest(plugin, { origin })
console.log(Object.keys(files).length, archive.byteLength, digest)
```

A plugin with `mcp` or a `remoteHook()` needs `origin`. Use HTTPS, or HTTP only for `localhost` and loopback addresses. Gzip output can differ between runtimes, so store the archive bytes together with the digest you computed for them.

## Emit and validate with the CLI

`vitehub plugin` does not load the project config. Both subcommands accept `--json` and exit with `1` when the package has problems.

```bash [Terminal]
pnpm vitehub plugin emit --from https://app.example.com --out dist/plugin
pnpm vitehub plugin validate dist/plugin
pnpm vitehub plugin validate release-tools.tar.gz --json
```

- `vitehub plugin emit --from <source> --out <dir>` reads an app origin (checking the archive against the `digest` in `index.json`), a `.tar.gz` URL or file, or a directory. It writes nothing if the package is invalid or `--out` is not empty, and marks `./` command files executable.
- `vitehub plugin validate <dir|file.tar.gz|url>` checks `plugin.json`, the `skills`, `mcp.json`, and `hooks.json` locations, Skill frontmatter, `./` commands, `assets/`, and symlinks against Agent Plugins 1.0.0 and 1.1.0.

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
| [`PLUGIN_FILE_PATH_INVALID`](/docs/development/diagnostics/plugin_file_path_invalid) | A path in `files` is unsafe, reserved, or too long for a tar header. |
| [`PLUGIN_ICON_NOT_PNG`](/docs/development/diagnostics/plugin_icon_not_png) | `icon` bytes do not start with the PNG signature. |
| [`PLUGIN_ROUTE_INVALID`](/docs/development/diagnostics/plugin_route_invalid) | `mcp.route` or `remoteHook({ route })` is not a single-slash app path without query or fragment. |
| [`PLUGIN_HOOK_INVALID`](/docs/development/diagnostics/plugin_hook_invalid) | Hook event has an empty list, an invalid command token, or a `./` command missing from `files`. |
| [`PLUGIN_ORIGIN_INVALID`](/docs/development/diagnostics/plugin_origin_invalid) | `pluginFiles()`, `pluginArchive()`, or `pluginDigest()` called without a valid `origin` when `mcp` or a remote hook is present. |
| [`PLUGIN_MCP_URL_INSECURE`](/docs/development/diagnostics/plugin_mcp_url_insecure) | Derived MCP server URL uses HTTP on a non-loopback host. |
| [`PLUGIN_HOOK_URL_INSECURE`](/docs/development/diagnostics/plugin_hook_url_insecure) | Derived remote hook URL uses HTTP on a non-loopback host. |
| [`CLI_PLUGIN_OUT_NOT_EMPTY`](/docs/cli/diagnostics/cli_plugin_out_not_empty) | `vitehub plugin emit --out` points to a directory that already has files. |
| [`CLI_PLUGIN_SOURCE_UNAVAILABLE`](/docs/cli/diagnostics/cli_plugin_source_unavailable) | CLI could not read the source directory, archive, or `index.json`, or the archive digest did not match. |
| [`INTERNAL_TAR_INVALID`](/docs/development/diagnostics/internal_tar_invalid) | The CLI read an archive that is not gzip, is over 64 MiB decompressed, or has a bad tar entry size. |

## Related pages

- [Agent Plugins capability](/docs/agents/capabilities/plugins)
- [Skills capability](/docs/agents/capabilities/skills)
- [MCP server](/docs/mcp)
- [CLI command index](/docs/cli/commands)

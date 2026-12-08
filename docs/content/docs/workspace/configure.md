---
title: Workspace configuration
description: Configure the Workspace Vite integration, Store drivers, Workspace Definitions, and Source Bindings.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

Choose where a Workspace keeps files, what each Workspace Definition (a `defineWorkspace()` file) holds, and where Sources appear.

## Configure the Vite Integration

A file in `server/workspaces/` turns on Workspace, so you do not add a `workspace` option. An app that only creates Workspaces in code sets `workspace: true`. Set `workspace` to an object to change these options, or `workspace: false` to keep Workspace off:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `workspace` | `boolean` or `WorkspaceOptions` | on with `server/workspaces/` | `true` or an object turns Workspace on in `vitehub()`. `false` keeps it off. |
| `root` | `string` | `.vitehub/workspaces` | Runtime Workspace root directory. |
| `projectRoot` | `string` | ViteHub project root | Project root that server-side discovery starts from. |
| `assets` | `WorkspaceOptions['assets']` | package default | Which Workspace assets the build writes. `false`, `true`, or a list of asset paths. |
| `store` | `WorkspaceStoreOptions` | inferred from dev mode, host, and environment | Store for definitions that do not choose one. |

## Stores

A Store keeps the files of a Workspace. [Workspace Stores](/docs/workspace/stores) lists the drivers, their options, and the default on each host.

## Workspace Definition options

`defineWorkspace()` takes these fields. The name comes from the file path, or from the package that [contributes the Workspace](#contribute-workspace-definitions-from-a-package).

| Option | Type | Description |
| --- | --- | --- |
| `commit` | `boolean \| string` | Commit all changes automatically, with an optional message. |
| `rootDir` | `string` | Source root used by loaders. |
| `sourceRootDir` | `string` | Folder that local Source helpers such as `file()` and `glob()` read from. For application `server/workspaces/<name>.ts` files, the default is the resolved project root. For flat files in Nuxt layers, `server/workspaces/<name>/config.ts` and Agent folders, the default is the file's folder, or its `workspace/` folder when present. |
| `store` | `WorkspaceStoreOptions` | Store for this Workspace. |
| `bindings` | `Record<string, WorkspaceInstructionBinding>` | Values that Agent instructions can read: `string`, `number`, `boolean`, `null`, or a file as `{ path: string }`. |
| `sources` | `Record<string, WorkspaceSourceInput>` | Source Bindings (where each Source appears). |
| `rules` | `WorkspaceRules` | Write, media type, max size, commit, and validation rules by path pattern. Rules do not limit reads. |
| `hooks` | `WorkspaceHooks` | Write lifecycle hooks. |
| `plugins` | `WorkspacePlugin[]` | Packaged rules and hooks. |
| `loaders` | `WorkspaceLoader[]` | Build-time or runtime loaders. |

Every rule whose pattern matches a path applies, from the least to the most specific. A more specific rule changes only the fields that it sets. With `{ '**': { write: false }, 'docs/**': { maxBytes: '1mb' } }`, writes in `docs/` stay denied. Set `write: true` in the `docs/**` rule to allow them. The validators of all matching rules run. Plugin rules and your rules on the same pattern combine in the same way.

`mediaType` checks the media type that the write passes. When the write passes none, it checks the type of the file extension, or `application/octet-stream` when the extension has no type.

Rules limit writes only. A rule with `read` fails with `WORKSPACE_R0075`. To keep a file from readers, do not put it in the Workspace.

Instructions read value bindings with `{{ data.workspace.<name> }}` and file bindings with `:insert{:markdown="data.workspace.<name>"}`. Only keys in `bindings` are available. Other Workspace files stay hidden from instructions. See [Agent instructions](/docs/agents/instructions#insert-workspace-bindings).

## Contribute Workspace Definitions from a package

A package can add a Workspace from its Vite plugin, so apps do not write `server/workspaces/<name>.ts` for it. Add `vitehub.workspaces` to the plugin object. Each entry has a `name` and a `definition` that points to the module and export of a `defineWorkspace()` result:

```ts [my-package/vite.ts]
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import type { WorkspaceContributingPlugin } from '@vite-hub/workspace/vite'

export function myPackage(): Plugin & WorkspaceContributingPlugin {
  return {
    name: 'my-package/vite',
    vitehub: {
      workspaces: () => [{
        name: 'content',
        definition: {
          module: fileURLToPath(new URL('./runtime/workspace.js', import.meta.url)),
          export: 'contentWorkspace',
        },
        reason: 'Stores CMS documents.',
      }],
    },
  }
}
```

```ts [my-package/runtime/workspace.ts]
import { defineWorkspace } from '@vite-hub/workspace'

export const contentWorkspace = defineWorkspace({ /* store, rules, plugins */ })
```

| Field | Type | Description |
| --- | --- | --- |
| `name` | `string` | Workspace name for `useWorkspace(name)`. |
| `definition.module` | `string` | Absolute file path, `file:` URL, or package specifier the app can import. Relative paths fail. |
| `definition.export` | `string` | Export with the Workspace Definition. Defaults to `default`. |
| `reason` | `string` | Optional. Why the package adds the Workspace. Shown in `vitehub inspect definitions` and the Console. |

`vitehub.workspaces` takes an array or a factory. The factory can be async and receives `{ root, projectRoot, serverDirs }`, where `root` is the Vite root. The Workspace plugin can read contributions before your `config` hook runs, so compute them in the factory. It runs once per discovery pass and must return the same result each time. ViteHub sorts contributions by name.

A contributed Workspace works like a discovered file. It appears in the generated Nitro registry, the `WorkspaceName` types, `vitehub inspect definitions`, and the Console Workspaces section. The build loads its definition for asset bundling and Cloudflare Artifacts. The definition must not set `name`.

Each Workspace name has one definition. A contribution that reuses a name fails the build with `WORKSPACE_B0003`, and the message names both sources or plugins. An invalid contribution fails with `WORKSPACE_B0004`. If the export is missing at runtime, the first `useWorkspace(name)` throws a `TypeError` that names the module, export, and plugin.

When another build step needs the same list, `collectWorkspaceContributions(plugins, context)` from `@vite-hub/workspace/vite` returns the validated contributions.

## Source Binding options

Bind a Source definition with `{ source, mount, materialize }`. You can reuse
the same definition for direct reads or Content:

```ts [server/sources/docs.ts]
import { glob } from 'vite-hub/source'

export default glob({ cwd: 'docs', include: '**/*.md' })
```

```ts [server/workspaces/docs.ts] fragment
import { defineWorkspace } from 'vite-hub/workspace'
import docs from '../sources/docs'

export default defineWorkspace({
  sources: {
    docs: { source: docs, mount: 'docs', materialize: 'lazy' },
  },
})
```

The Source key `intro.md` appears at `docs/intro.md`. The Source fetches the
items. The binding decides where they appear, when they are copied in
(materialization), sync, and access rules. Open the same Source with
`useSource('docs')` for direct reads, or pass it to `defineContent({ source: docs })` for
parsed Content. Each consumer owns its reader lifecycle and revision.

For a definition used only in Workspace, the Workspace `file()`, `glob()`, and
other binding helpers still work. Standalone Source loaders use
`defineSource()` for custom retrieval. Workspace's `custom()` helper adds
binding behavior.

### Default mount

Without a `mount` path, ViteHub picks the mount from the Source kind. The
import does not change it:

- A file Source puts its one file at its own key. This applies to `file()` and
  `markdown()` from `vite-hub/workspace` or `vite-hub/source`, and to the
  `'README.md'` and `{ path }` shorthands. `readme: file('README.md')` appears
  at `README.md`.
- `url()` also puts its one file at its own path.
- Every other Source mounts under its binding key. `docs: glob({ ... })` puts
  the key `intro.md` at `docs/intro.md`.

Set `mount` to move a file Source, for example
`readme: { source: file('README.md'), mount: 'docs' }` puts it at
`docs/README.md`. A file Source in `vite-hub/source` has a `key` property, so
you can check the path in code.

For MCP Resources, install `@modelcontextprotocol/sdk` in your app. This applies
to both `mcpResources()` and inferred MCP Source Bindings. Agent apps already
have it. See [Source configuration](/docs/source/configure) for the loader options.

| Option | Type | Description |
| --- | --- | --- |
| `source` | `Source` | The Source definition to bind. Required in this form. |
| `mount` | `WorkspaceSourceMount` | Where items appear in the file tree. A path string or Mount options. |
| `materialize` | `WorkspaceMaterializeMode` | When items are copied in: `build`, `startup`, `lazy`, or `none`. Startup Sources also work through lazy reads, and `createWorkspacePreparation()` can prepare them. |
| `cache` | `false or WorkspaceCacheOptions` | `false` turns caching off. `{ maxAge }` sets a TTL. |
| `validate` | `WorkspaceValidateMode` | Request validation for API-backed Sources: `false` or `request`. |
| `sync` | `WorkspaceSourceSyncConfig` | Turns on explicit Source Sync: `true`, `false`, or a sync policy. |
| `skills` | `false` | Keeps the Skills in this Source out of a Provider Agent's skill roots. See [Give the provider its Skills](/docs/agents/agent-drivers#give-the-provider-its-skills). |
| `probeKeys` | `string[]` | Known item keys. ViteHub uses them to check that a bundled Source is complete and to match path-scoped access without listing the whole Source. File helpers infer them when possible. |

The build does not read `lazy` and `startup` Sources, but it checks that a GitHub Source can reach its repository when the build has a GitHub token. A revoked token, or a token that cannot read a private repository, fails the build with `WORKSPACE_SOURCE_ACCESS_FAILED`. A build without a token skips the check, so a token that only the deployed app has still works. A Custom Source can do the same check in `checkAccess(ctx)`.

### Prepare startup Sources

Use `createWorkspacePreparation()` when a process must copy in required Sources before it reports ready:

```ts
import { createWorkspacePreparation } from 'vite-hub/workspace/runtime'

export const preparation = createWorkspacePreparation({
  retryDelayMs: 10_000,
  workspace: 'docs',
})

await preparation.start()
```

Without `sources`, it selects every Source with `materialize: 'startup'`. A failed attempt becomes error state you can inspect, and retries in the background.

- `response()` returns a non-cacheable JSON readiness response that hides internal errors.
- `stop()` cancels the active attempt and its retry timer.

The state is readiness for this process only. It is not an ongoing upstream health or liveness signal.

### URL Sources

`url(options)` declares a Source that reads one HTTP URL. With `workspacePath`, the response appears at one read-only path. Without it, the Source is request-only, for runtime Source request integrations. `url(resolver)` receives the Source Resolution Context of the current invocation and returns the same options, or `false`, `null`, or `undefined`.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `url` | `string \| URL` | required | Request URL. |
| `workspacePath` | `string` | none | Read-only path for the response. Without it, the Source is request-only. |
| `method` | `GET \| HEAD \| POST` | `GET` | Allowed HTTP method. GET and HEAD cannot declare a body. |
| `responseType` | `json \| text` | `json` | How the response is parsed and stored. |
| `query` | `Record<string, unknown>` | URL query | Static query values. Cannot be combined with `querySchema`. |
| `querySchema` | Standard JSON Schema-compatible schema | none | Validates runtime query input and fills schema defaults. Cannot be combined with `query`. |
| `body` | `unknown` | none | Static POST body. Cannot be combined with `bodySchema`. |
| `bodySchema` | Standard JSON Schema-compatible schema | none | Validates runtime body input and fills schema defaults. Cannot be combined with `body`. |
| `headers` | `Record<string, string>` | none | Static request headers. |
| `cookies` | `Record<string, string>` | none | Static request cookies. |
| `timeout` | `number` | `30000` | Request and response-body timeout in milliseconds. |
| `maxResponseBytes` | `number` | `5242880` | Maximum decoded response size. At most 25 MiB. |
| `request` | `FetchSourceRequestOptions \| callback` | none | Adds headers, cookies, timeout, or `maxResponseBytes` per request. The callback receives request metadata, the Selected Workspace Scope, Source key, and Workspace name. |
| `transform` | `(response) => output` | identity | Changes parsed data before ViteHub stores it. |
| `cache` | `false \| { maxAge?: number }` | `false` | Response caching. |
| `materialize` | `build \| lazy \| none` | `lazy`, or `none` with sync on | When the response is written to the Store. |
| `probeKeys` | `string[]` | inferred from `workspacePath` | Overrides the known Source item keys. |
| `sync` | `boolean \| WorkspaceSourceSyncPolicy` | `false` | Allows explicit Source Sync. |

A plain object Source with `url` counts as a URL Source. In that form, `path` sets the Workspace path. Without `path` or `workspacePath`, ViteHub makes a file path from a URL with no query. For a request-only Source, use `url()`.

## Resolve custom Sources

Use `custom({ files })` when a Custom Source knows its paths before it loads content. It lists the paths without loading content, and a path-scoped read calls only that file's `content` callback.

Per-invocation resolution belongs in Source helpers and custom Source definitions, not in the binding. Use a resolver form such as `url(resolver)`, then add binding options such as `mount`, `cache`, or `sync` around it.

```ts [server/workspaces/support.ts]
import { custom, defineWorkspace } from 'vite-hub/workspace'

const guideSlugs = ['getting-started', 'inventory-planning']

export default defineWorkspace({
  sources: {
    guides: custom({
      cache: { maxAge: 3600 },
      materialize: 'lazy',
      files: guideSlugs.map(slug => ({
        path: `${slug}.md`,
        async content() {
          const response = await fetch(`https://docs.example.com/${slug}.md`)
          if (!response.ok)
            throw new Error(`Failed to load ${slug}: ${response.status}`)
          return await response.text()
        },
      })),
    }),
  },
})
```

ViteHub infers each file's media type from its path unless the file sets `mediaType`. For more than a fixed file list, write a full Custom Source with `getKeys()` and `getItem()`.

A Custom Source can read files already in the Workspace through `ctx.workspaceFiles`, such as a previous sync report or cached asset metadata. The view is read-only. It does not expose Stores, provider adapters, snapshots, diffs, or materialization.

A Source can pick its origin and mount per invocation from trusted runtime context. Use this when one Source key needs a narrower origin after Access selects a Workspace Scope.

```ts [server/workspaces/support/config.ts]
import { defineWorkspace, github } from 'vite-hub/workspace'

declare global {
  interface ViteHubWorkspaceSourceResolutionContextMap {
    'support.customerScope': { customers: string[] }
  }
}

export default defineWorkspace({
  sources: {
    ingestion: github(({ invocation }) => {
      const customer = invocation.context.get('support.customerScope')?.customers[0]
      if (!customer)
        return false

      return {
        repo: 'quiverdk/ingestion',
        root: `dbt/${customer}`,
        mount: `ingestion/${customer}`,
      }
    }),
  },
})
```

The resolver gets registered context values directly and through `invocation.context`. Register your values in `ViteHubWorkspaceSourceResolutionContextMap`. The Agent package registers `channel` for you. The resolver reads trusted invocation context and the selected Workspace Scope, never model output.

`access()` still decides authorization, and its selected scope must grant the Source key or path. Resolved Sources run at invocation time and default to lazy materialization. A resolver can return a narrower GitHub `repo`, `root`, and `mount` without build or cache options. ViteHub fingerprints the options and selected scope, so scopes never share cached data.

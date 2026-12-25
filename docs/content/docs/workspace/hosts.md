---
title: Workspace hosts
description: Generated Workspace output, types, and Cloudflare Artifacts Store behavior on deployed hosts.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

This page covers generated output and the Cloudflare Artifacts Store. A Store keeps Workspace files. [Workspace Stores](/docs/workspace/stores) lists each host's default.

## Compare the Stores

`ws.capabilities` returns these flags for the Store of a writable Workspace. You can read it before the first Workspace call. If the Store is not yet known, every flag is `false` with a reason; call `await ws.loadCapabilities()` to load the Definition and get `[error, capabilities]`.

| Capability | Local | Memory | GitHub | Cloudflare Artifacts | Vercel Blob | Blob + Database |
| --- | --- | --- | --- | --- | --- | --- |
| `persistent` | Yes, on the server disk. | No. Files go away when the process stops. | Yes | Yes | Yes | Yes |
| `retainedHistory` | No | No | Yes. Refs are branches. | No | No | Yes |
| `conditionalWrites` | Yes | Yes | Yes | Yes | No. The last write wins. | Yes |
| `deleteRef` | No | No | Yes, except `main` and the default branch. | No | No | Yes. It also deletes unshared bytes. |
| `revisionStats` | No | No | Yes | No | No | Yes |
| `gitAuthor` | No | No | Yes | Yes | No | No |
| `partitions` | No | No | No | No | No | Yes. See [partitions](/docs/workspace/stores#open-a-workspace-under-a-partition). |

## Provider output

The Workspace package finds definitions, types Workspace names, prepares build assets, and connects Stores. A Store can use Blob, but your code still uses Workspace for files.

::note
The Nuxt Workspace handoff only sets up the hosted runtime and passes the generated registry. It does not add Nitro-specific discovery, public Store constructors, or a second way to define Workspaces.
::

Add the generated types so `useWorkspace()` accepts only discovered Workspace names.

```json [tsconfig.json]
{
  "include": [
    "server/**/*.ts",
    "src/**/*.ts",
    ".vitehub/types/**/*.d.ts"
  ]
}
```

## Blob + Database history

The [Blob + Database Store](/docs/workspace/stores#blob-database-store) keeps history the same way on D1, D1 HTTP, local or hosted libSQL, and Postgres. On D1 and libSQL, it publishes with one atomic batch of conditional SQL statements, not interactive transactions, which D1 does not support. On Postgres, it publishes in one transaction that first locks the Workspace row, so commits to one Workspace run one after another across all instances. Postgres uses the schema from `vite-hub/workspace/blob-database/postgres`, with the same table names. If the Postgres Database uses Hyperdrive, disable query caching so all instances read the current head.

| Table | Stores |
| --- | --- |
| `workspace_history_workspaces` | Workspace namespace and deletion tombstone. |
| `workspace_history_refs` | One row per Workspace and ref name, with head id and sequence. |
| `workspace_history_revisions` | Immutable file manifests, their ref, parent ids, timestamps, messages, metadata, counts, and commit status. On Postgres, `file_index` holds the fields used in queries, separate from opaque file metadata. |
| `workspace_history_objects` | Digests and sizes registered before upload, including interrupted publications. |
| `workspace_history_metadata` | Workspace metadata used by Sources and lifecycle operations. |
| `workspace_history_partitions` | One row per partition, with its parent Workspace namespace and its own namespace. The row stays after the partition is deleted. |

For new Workspace identities, Blob keys for new objects are `_vitehub/workspace-history[/<prefix>]/<sha256(workspace identity)>/sha256/<file digest>-<generation>` (existing Workspace identities keep their existing namespace, such as `vitehub/workspace-history/`, for new writes, and existing digest-only keys stay readable). The digest is the SHA-256 of the full file bytes.

A partition keeps its objects under its Workspace namespace: `_vitehub/workspace-history[/<prefix>]/<sha256(workspace identity)>/partitions/<sha256(partition)>/sha256/<file digest>-<generation>`.

- Identical files at any path share one object within a workspace.
- Each workspace has its own namespace. There are no cross-workspace reference counts, so deleting one workspace cannot remove another's bytes.
- MIME types and file metadata belong to each manifest entry.

A commit uploads only missing digests. Two writers can both write the same bytes to one key. The Database batch or transaction creates the ref row on first use, inserts the candidate manifest, compares and updates the ref head, and commits only the winning revision. When two commits start from the same head, one wins and the other fails with `WORKSPACE_CONFLICT`. A failed batch or transaction rolls back the head. Losing candidates are not in `list()`, `open()`, or `usage()`.

- `open()` on a revision reads the manifest without downloading the tree.
- `readFile()` downloads one object and checks its size and hash.
- Normal staged file operations load the current folder into instance memory. Keep folders small, such as one document or a bounded app file set.
- Retained usage counts unique uncompressed file bytes, not provider billing.
- `maxBytes` limits one changed file, not retained history or account usage.

Use a Blob backend with strong read-after-write consistency and atomic file writes, such as R2 or filesystem Blob. For Netlify Blobs, select strong consistency. An eventually consistent backend can report an object missing right after publication. Each file's MIME type lives in the manifest, not the Blob, so filesystem renames cannot change old MIME types. Filesystem staging files left by a stopped process need [Blob maintenance](https://github.com/vite-hub/vitehub/tree/main/packages/blob#vite-integration).

Deletion writes a permanent Database tombstone that blocks publishers, then removes bytes with the object catalog and a paginated Blob sweep. Blob and Database do not share a transaction. A request that stops during upload can leave an unreferenced object. Stop abandoned requests, then retry deletion to remove it. Live-history pruning and cross-workspace dedupe are not implemented.

## Cloudflare Artifacts

Select Cloudflare Artifacts when a deployed Worker must keep Workspace state:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    workspace: {
      store: {
        driver: 'cloudflare',
        binding: 'WORKSPACE_ARTIFACTS',
        namespace: 'vitehub',
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'cloudflare',
      workspace: {
        store: {
          driver: 'cloudflare',
          binding: 'WORKSPACE_ARTIFACTS',
          namespace: 'vitehub',
        },
      },
    }),
  ],
})
```
:::
::

The Vite integration adds Artifacts Stores for the module and each definition to the generated Cloudflare config. It reads the `store` of a definition when it loads the definition at build time. If the build cannot load a definition, it fails with `WORKSPACE_B0005`, unless the source shows a literal object with no `store` or with a literal store whose `driver` is not `cloudflare`. Then set the store in the `workspace` config. When the provider changes, it removes only bindings that Workspace generated. One binding name for two namespaces fails the build. Each named Workspace uses the repository `<repoPrefix><encoded-workspace-name>` unless `repo` selects one, so names with unsafe characters stay isolated.

`workspace.snapshot()` commits and pushes the current file tree. The snapshot id is the pushed Git commit SHA. When another Worker instance pushed first, the snapshot loads the new head, writes your changes on it again, and pushes once more. An instance without unsaved changes checks the branch head again when it loaded it more than 5 seconds ago, so one Store can serve many requests. Unsaved changes belong to the request, Schedule run, or Queue job that made them: when one throws before `workspace.snapshot()`, the next one does not commit its changes. Two requests that run at the same time in one instance share their unsaved changes. File metadata lives in the repository with the tree, so Source write protection and media types survive a new Worker instance.

The Artifacts adapter does not implement `history.commit`, `head`, `list`, `open`, or `usage` yet. They throw the retained-history capability error. Git snapshots stay available through `history.checkpoint()`.

::warning
Cloudflare Artifacts is in open beta and is not on Workers Free, so the Cloudflare default stays the ephemeral `memory` Store. The Worker adapter clones into isolate memory, so keep these Workspaces small. The Artifacts repository limit is not a usable Worker checkout size.
::

For large repositories in a sandbox, container, or VM, use Cloudflare's [ArtifactFS](https://developers.cloudflare.com/artifacts/guides/artifact-fs/) directly.

Artifacts repositories are private Git storage. When an Agent needs a public URL, use [Blob](/docs/blob) with R2 or another provider.

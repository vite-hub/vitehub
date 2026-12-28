---
title: Workspace limits and errors
description: Workspace error codes, Local Store filesystem checks, and how to recover after a crash leaves lock markers.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Workspace discovery

Each Workspace name has one definition.

- `WORKSPACE_B0003`: a discovered file and a [contributed Workspace](/docs/workspace/configure#contribute-workspace-definitions-from-a-package) share a name, or two contributions share one.
- `WORKSPACE_B0004`: a contribution is not `{ name, definition: { module, export? }, reason? }`, or its `definition.module` is relative.
- [`WORKSPACE_STORE_IN_WORKER_MEMORY`](/docs/workspace/diagnostics/workspace_store_in_worker_memory): a notice, not an error. A Workspace uses the default Memory Store and loses written files when the Cloudflare isolate or the Vercel Function instance stops. On Cloudflare, select [Cloudflare Artifacts](/docs/workspace/hosts#cloudflare-artifacts) or GitHub. On Vercel, connect a Vercel Blob store so that the build gets `BLOB_STORE_ID`, or select `vercel` or GitHub. Set `store: { driver: 'memory' }` to keep Memory on purpose.
- `WORKSPACE_B0005`: the build cannot load a definition, and its source does not show a literal object with no `store` or with a literal store whose `driver` is not `cloudflare`. So the build cannot write the Artifacts binding that the store may need. Set the store in the `workspace` config.

## Paths and Sources

File methods, Sessions, and history commits throw these codes as a `ViteHubError`. The error also has `why` and `fix`, and `details.path` names the path.

- [`WORKSPACE_PATH_INVALID`](/docs/workspace/diagnostics/workspace_path_invalid): the path uses a reserved name, or it is not a relative path inside the Workspace root.
- [`WORKSPACE_SOURCE_READ_ONLY`](/docs/workspace/diagnostics/workspace_source_read_only): a write, removal, or move targets a path that a Source owns. `details.source` names the Source when the Workspace knows it. Write outside the Source mount, or change the file where the Source reads it. For a Source with `sync: true`, run `workspace.sync({ sources: ['handbook'] })` with its Source key in place of `handbook`. The Workspace operations answer with status 403.
- `WORKSPACE_CONFLICT`: a conditional write found another digest or head. Read the file or ref again and retry.

## Retained history

Retained-history methods need a Store with `history`.

- `WORKSPACE_OPERATION_UNSUPPORTED`: the Store does not support history, or the Workspace scope is partial.
- `WORKSPACE_R0070`: a list limit is not an integer from `1` to `100`, or a cursor comes from another ref.
- `WORKSPACE_R0071`: a ref name is not valid.
- `WORKSPACE_R0077`: the `database` of the Blob + Database Store is not a Drizzle database on SQLite, libSQL, D1, or Postgres, for example a Database Definition.
- `WORKSPACE_CONFLICT`: `ifHead` is stale. The error has the ref and the expected and actual revision ids.
- `WORKSPACE_NOT_FOUND`: a revision or workspace identity is gone, or a change commit deletes a missing file.
- [`WORKSPACE_PARTITION_INVALID`](/docs/workspace/diagnostics/workspace_partition_invalid): a `partition` is not 1 to 128 letters, numbers, `_`, `-`, and `.`, in parts joined by single `/`.
- [`WORKSPACE_PARTITION_UNSUPPORTED`](/docs/workspace/diagnostics/workspace_partition_unsupported): the Workspace was opened with a `partition`, or asked to list or delete partitions, but its Store has no partitions. Only the Blob + Database Store has them.

Blob operations keep their `BLOB_*` error codes. If workspace deletion fails, fix the storage error and retry.

The [GitHub Store](/docs/workspace/stores#github-store) uses branches as refs and commits as revisions. It has no pruning API and never deletes commits; `history.deleteRef()` deletes branches other than `main`, the Store's working branch, and the repository default branch.

- `WORKSPACE_R0072`: the repository or token is missing, at the first request.
- `WORKSPACE_R0073`: the commit message or metadata is too large, or the message has a `Vitehub-Metadata:` line.
- `history.head()` caches a branch head for 5 seconds.
- A commit that changes no file does not create a branch.

The Blob + Database Store keeps every committed revision on every ref and has no pruning API. `usage()` counts unique retained file bytes, without abandoned uploads or provider metadata, so it does not measure billed storage. `maxBytes` rules apply to changed files. Your app owns account quotas and retention policy.

## Local filesystem access

Local Stores reject symlinks when they read, write, read file metadata, create directories, or resolve a listing prefix. Directory listings skip symlinks. Removing a leaf symlink removes the link itself. Removal cannot follow a symlink in a parent directory. Empty-directory cleanup keeps symlinks.

A Local Store keeps `getMeta` and `setMeta` values, including Source sync state, in `<root>/.vitehub/metadata.json`, inside the root. If the new file does not exist, the Store migrates a regular `<root>.meta.json` file from an older release. If the Store can read but cannot remove the old file, it copies the metadata into the root and leaves the old file in place. The Store uses only the new file after migration.

To include files from another location, use [Source Bindings](/docs/workspace/configure#source-binding-options). Symlink aliases, including links into `.vitehub` metadata, are not valid Workspace paths.

::warning
These checks do not protect against another process that changes paths during an operation. When untrusted code can write to the same filesystem, use operating-system permissions or a sandbox. To keep files when the instance is replaced, put the Local Store root on a volume.
::

## Recover a Local Store after a crash

Local Store lock markers do not expire. Each marker records the process that holds it. On Linux, the Store removes a marker when it can confirm that the owner stopped and that the host, boot ID, and process ID namespace match. If the Store cannot confirm this, the marker stays. The timeout error names the marker paths.

Before you upgrade ViteHub, stop all Local Store processes. Do not use different versions of ViteHub with the same Local Store at the same time.

Stop every process that uses the Workspace. Keep the Store and its parent directories unchanged during the call. Then run `recoverLocalWorkspaceLocks()` with the exact `root` of the Local Store:

```ts
import { recoverLocalWorkspaceLocks } from 'vite-hub/workspace/runtime'

await recoverLocalWorkspaceLocks({
  root: '/srv/app/.vitehub/workspaces/docs',
  offline: true,
})
```

`offline: true` confirms that you have exclusive offline access. It does not stop other processes. Restart the Workspace processes when recovery succeeds.

An interrupted removal recovers on its own. The next operation on that path rolls the removal back: files that are still on disk, or that you restored, stay, and their old metadata is dropped, so they do not reuse deleted Source ownership. Remove the path again if you still want it gone.

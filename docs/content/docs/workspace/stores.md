---
title: Workspace Stores
description: The Store drivers of a Workspace, their options, and the default Store on each host.
navigation.title: Stores
navigation.order: 7.5
icon: i-lucide-hard-drive
---

A Store keeps the files of a Workspace. Set it with `store` on a Workspace Definition or in the `workspace` config. [Hosts](/docs/workspace/hosts#compare-the-stores) compares what each Store can do.

## Store drivers

| Store | Configure with | Nuance |
| --- | --- | --- |
| Local | `{ driver: 'local', root?: string, locks?: 'filesystem' \| 'process', ignore?: 'git' }` | Files on disk. Default in development and on hosts with no better match. |
| Memory | `{ driver: 'memory' }` | Temporary storage for tests or short-lived runtimes. |
| Cloudflare Artifacts | `{ driver: 'cloudflare', binding?, namespace?, repo?, repoPrefix?, branch? }` | Opt-in, versioned Git storage. Defaults: binding `WORKSPACE_ARTIFACTS`, namespace `vitehub`, repo prefix `vitehub-workspace-`. |
| Vercel Blob | `{ driver: 'vercel', token?, prefix?, access? }` | Files live under `_vitehub/workspaces/<workspace>/`. `prefix`, or `VITEHUB_WORKSPACE_BLOB_PREFIX`, adds a namespace below `_vitehub/workspaces/` (letters, numbers, underscores, dashes, single slashes). The Console Blob section hides these files by default. Access defaults to `private`. On Vercel, it uses OIDC when the project has `BLOB_STORE_ID`. Elsewhere, it uses `BLOB_READ_WRITE_TOKEN`. |
| GitHub | `{ driver: 'github', repo?, branch?, root?, token?, refs?, database? }` | Files in a repository, with branches as history refs. Defaults: branch `main`, root `.vitehub/workspaces/<workspace>`. See [GitHub Store](#github-store). |
| Custom | `WorkspaceStore` | Your own implementation of the Store contract. |
| Blob + Database | `{ driver: 'database', blob?, database?, prefix? }` | Folder history that works on any host, on SQLite, libSQL, D1, or Postgres. `blob` and `database` name a Blob store and a Database, and default to `default`. Instances that share them share the Workspace. See [Blob + Database Store](#blob-database-store). |

Any other `driver` fails with `WORKSPACE_UNKNOWN_STORE_DRIVER`. The former `cloudflare-artifacts` and `vercel-blob` are now `cloudflare` and `vercel`, and the former `provider` key fails with `WORKSPACE_RENAMED_STORE_PROVIDER_KEY` instead of making a local Store. Rename them by hand.

Vercel Blob keeps file bytes and JSON attributes in separate objects. In one process, writes and removals on the same path run one at a time across Store instances, including failed-write recovery. Readers can see writes in progress.

::warning
This adapter has no distributed transactions. When processes or hosts share a Workspace, coordinate their access yourself. For atomic publication across replicas, use the Blob + Database Store.
::

A [GitHub Store](#github-store) signs in with a GitHub App when `VITEHUB_GITHUB_APP_ID` is set, else with the token in `VITEHUB_GITHUB_TOKEN` or `FORGES_GITHUB_TOKEN`. Only `VITEHUB_WORKSPACE_GITHUB_REPOSITORY`, `VITEHUB_WORKSPACE_GITHUB_BRANCH`, and `VITEHUB_WORKSPACE_GITHUB_ROOT` set its location.

In one isolate, GitHub Stores and history views cache blob bytes by sha, across repositories:

- Parallel reads with the same repository and credentials share one request. A failed request does not affect readers of another repository or token.
- The cache holds up to 32 MiB, removes the oldest entries first, and skips blobs over 4 MiB.
- New isolates, and reads after removal, fetch the blob from GitHub again. You can retry failed reads.

GitHub Stores also keep other answers, so a read asks GitHub only for what changed:

- A branch head is one request. The Store keeps it for 5 seconds, then asks again with its ETag. GitHub answers `304 Not Modified` when the branch did not move, and a `304` does not count against the GitHub rate limit.
- History pages, commits, and trees are read by commit sha, so their answers never change. Each Store keeps up to 12 MiB of them in memory. When the app enables [KV](/docs/kv) and uses Content, they also go to KV for 7 days, and a new isolate reads them there instead of from GitHub.
- `history.open(id).preload(paths)` reads many files of one commit from one archive of the commit instead of one request per file. It reads 8 files or fewer one by one. The archive of a commit also goes to KV.
- `history.open(id).lastChanged(paths)` checks up to 100 paths per GraphQL request. It returns changes it can confirm on the first-parent history and omits paths it cannot confirm. Confirmed answers also go to KV.

One GitHub Store serves every request of an instance, and it keeps writes until `workspace.snapshot()`. When a request, a Schedule run, or a Queue job throws before its snapshot, the Store forgets its writes, so the next snapshot does not commit them. Two requests that run at the same time share their writes until one of them snapshots.

Without a `store`, development uses Local. In production:

- Cloudflare uses Memory. The build prints the notice [`WORKSPACE_STORE_IN_WORKER_MEMORY`](/docs/workspace/diagnostics/workspace_store_in_worker_memory), because the files that the app writes are lost when the Worker isolate stops. Set `store: { driver: 'memory' }` to keep Memory without the notice.
- Other hosts use Vercel Blob when `BLOB_STORE_ID` or `BLOB_READ_WRITE_TOKEN` exists at build time.
- Without them at build time, Vercel uses Memory, and the build prints the same notice [`WORKSPACE_STORE_IN_WORKER_MEMORY`](/docs/workspace/diagnostics/workspace_store_in_worker_memory), because the files that the app writes are lost when the Vercel Function instance stops. Connect a Vercel Blob store, or set `store: { driver: 'vercel' }` or `store: { driver: 'github' }`. Set `store: { driver: 'memory' }` to keep Memory without the notice. On the other hosts, Workspace Definitions without `root` check the same variables at runtime and use Local when they are missing. A Workspace created only in code needs `store: { driver: 'vercel' }` to use Vercel Blob.

You must select Cloudflare Artifacts or GitHub yourself.

A Custom Store can add `removeEmptyDirectory(path)` for build Source cleanup. It must remove only an empty directory, keep files and missing paths, and reject a non-empty directory inside the Store mutation boundary. Without it, cleanup keeps generated directories. Local, Memory, and Cloudflare Artifacts have it.

A Custom Store can add `writeFiles(files, meta, onWrite)` to create new files and set metadata keys in one call. Startup Sources can use it for new files from a bulk item result. The Store must not replace an existing path. Call `onWrite` with each path after creating its file, and set the metadata keys after creating all files. If the batch fails, the Workspace removes only the files the Store reported as created. Without `writeFiles`, each file and key is written on its own. The Local Store has it.

Workspace paths cannot use `.git` at any depth or `.vitehub` at the root, in any case. ViteHub also rejects, on every host, NTFS stream suffixes such as `.vitehub::$INDEX_ALLOCATION`, trailing ASCII periods or spaces such as `.vitehub.`, and NTFS short names such as `git~1`.

### Blob + Database Store

This Store keeps fixed versions of a folder on any host that [Blob](/docs/blob/hosts) and [Database](/docs/database/hosts) support. Add its schema to a Database Definition, then generate and apply migrations with the Database integration.

```ts [server/databases/history/index.ts]
import { defineDatabase } from 'vite-hub/database'
import { workspaceHistorySchema } from 'vite-hub/workspace/blob-database'

export default defineDatabase({ name: 'history', schema: workspaceHistorySchema })
```

```ts [server/workspaces/notes.ts]
import { defineWorkspace } from 'vite-hub/workspace'

export default defineWorkspace({
  store: { driver: 'database', blob: 'workspace-history', database: 'history' },
})
```

`blob` is the name of a Blob store, and `database` is the name of a Database. Both default to `default`. The Store looks them up on first use, because the build loads the Workspace Definition without your Databases. The Workspace name is the Store identity.

To set another identity, or to pass objects, use `createBlobDatabaseWorkspaceStore()` from `vite-hub/workspace/blob-database` as the `store`. It takes `{ blob, database, workspace, prefix? }`. `blob` also takes a `BlobStorage` object, and `database` takes a Drizzle database or a function that returns one, such as `() => useDatabase('history').db`. Do not pass the Database Definition: it holds options only. A value that is not a Drizzle database throws `WORKSPACE_R0077`.

```ts [server/workspaces/notes.ts]
import { defineWorkspace } from 'vite-hub/workspace'
import { createBlobDatabaseWorkspaceStore } from 'vite-hub/workspace/blob-database'

export default defineWorkspace({
  store: createBlobDatabaseWorkspaceStore({ blob: 'workspace-history', database: 'history', workspace: 'notes-123' }),
})
```

On Postgres, import the schema from `vite-hub/workspace/blob-database/postgres`. The tables and columns have the same names:

```ts [server/databases/history/index.ts]
import { defineDatabase } from 'vite-hub/database'
import { workspaceHistorySchema } from 'vite-hub/workspace/blob-database/postgres'

export default defineDatabase({ name: 'history', dialect: 'postgresql', schema: workspaceHistorySchema })
```

#### Share one Workspace across instances

Several instances can share one Workspace when they use the same Blob store, the same Database, and the same workspace identity. The Database decides which commit wins. A commit whose `ifHead` is not the current head fails with `WORKSPACE_CONFLICT` on every instance, and every instance then reads the winning head. On Postgres, each commit runs in one transaction that locks the Workspace row. On SQLite, libSQL, and D1, each commit is one batch of conditional statements.

If the Postgres Database uses Cloudflare Hyperdrive, disable query caching on its binding. The Store needs fresh reads after each commit, including reads from other Workers.

With names, the [durability report](/docs/hosts/node-self-hosted#durability-and-instances) shows this Store as `shared` only when the Blob store and the Database are both shared, such as S3 with Postgres. When either one stays on this host, as `fs` Blob or a SQLite file does, the report shows `host`, and a server with `VITEHUB_INSTANCES` above 1 does not start. With objects, ViteHub cannot see the stores, so the report trusts them as `shared`, as it does a custom Store.

`vite-hub/workspace/blob-database` exports the constructor and the SQLite schema. Both subpaths need `drizzle-orm`. Configure the Blob store and Database connection in their own integrations. The Store does not create cloud resources or apply migrations at runtime.

Give each document or folder one stable workspace identity, and keep the identity and prefix across restarts. History objects live under `_vitehub/workspace-history/`, and `prefix: 'handbook'` puts them under `_vitehub/workspace-history/handbook/`. A prefix accepts letters, numbers, underscores, dashes, and single slashes. The Console Blob section hides `_vitehub/` paths by default. Each Store owns its Blob namespace, so never write its objects with another API.

Normal `fs` writes stage changes in the Store instance on the `main` ref. Call `snapshot()` or `history.checkpoint()` to commit them to `main`.

- A successful `history.commit()` to `main` replaces the staged tree with the new head. Commits to other refs leave it alone.
- A failed commit keeps staged changes.
- Staged changes are lost when the instance stops. Committed revisions persist.
- Other instances see committed heads. A staged checkpoint fails if its base head moved.

Keep work that must survive a restart, such as editor drafts, on its own ref. Commit each save with `history.commit({ ref: 'draft', ifHead, changes })`, then copy the chosen files to `published`. See [Refs](/docs/workspace/server-api#refs).

#### Open a Workspace under a partition

A partition splits one Workspace into separate parts, such as one per tenant. Pass `partition` to `useWorkspace()` and check each returned error:

```ts [server/api/posts.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useWorkspace } from 'vite-hub/workspace'

export default defineEventHandler(async () => {
  const workspace = useWorkspace('content', { mode: 'write', partition: 'acme' })
  const [writeError] = await workspace.fs.writeFile('posts/hello.md', '# Hello')
  if (writeError) throw writeError

  const [snapshotError, snapshot] = await workspace.snapshot()
  if (snapshotError) throw snapshotError
  return snapshot
})
```

- Each partition has its own files, refs, revisions, metadata, and Blob objects. The Workspace name and the partition together make the Store identity, and each is hashed on its own, so `('content', 'a/b')` and `('content/a', 'b')` never share data.
- A partition starts empty. It mounts no Definition Sources: it does not materialize or sync them.
- Reading a partition that has no content returns empty results and writes nothing to the Database. The first commit or snapshot creates the partition.
- A partition has 1 to 128 letters, numbers, `_`, `-`, and `.`, in parts joined by single `/`. No part can be `.` or `..`. Other values fail with `WORKSPACE_PARTITION_INVALID`.
- Plugin hooks get `input.partition`. Without a partition, it is `undefined`.
- A server keeps the Stores of the 64 most recently used partitions of each Workspace in memory. The Database stays the source of truth, so a Workspace handle keeps working after its Store leaves memory.
- Only this Store has partitions. On other Stores, `capabilities.partitions` is `false` and a call with `partition` fails with `WORKSPACE_PARTITION_UNSUPPORTED`.

`listPartitions()` on a writable Workspace returns `[error, partitions]` with sorted, non-deleted partition names. Pass `ref` to list only partitions where that ref has a head:

```ts [server/api/partitions.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useWorkspace } from 'vite-hub/workspace'

export default defineEventHandler(async () => {
  const workspace = useWorkspace('content', { mode: 'write' })
  const [allError, all] = await workspace.listPartitions()
  if (allError) throw allError

  const [scheduledError, scheduled] = await workspace.listPartitions({ ref: 'schedules' })
  if (scheduledError) throw scheduledError

  return { all, scheduled }
})
```

`deletePartition(partition)` removes the files, history, metadata, and Blob objects of one partition. Deleting a partition that was never written does nothing. The delete waits for the writes that an open Workspace of that partition is running. `delete()` on the Store without a partition also deletes all its partitions, and a later commit to any partition of it fails with `WORKSPACE_NOT_FOUND`.

::warning
A deleted partition cannot be used again. Its row stays as a tombstone, so a later commit to the same partition fails with `WORKSPACE_NOT_FOUND`. Use a new partition, such as a new tenant id.
::

With `createBlobDatabaseWorkspaceStore()`, pass `partition` next to `workspace` to open one partition, or use `store.partitions.open(partition)`, `store.partitions.list()`, and `store.partitions.delete(partition)` on the Store without a partition.

#### Upgrade an existing history Database

Named refs changed the schema:

- `workspace_history_workspaces` holds the deletion tombstone.
- `workspace_history_refs` has one row per Workspace and ref.
- Revisions record their `ref`, and the `published` column is now `committed`.

For new Databases, regenerate migrations. For a Database that already has history, run this SQL once so existing heads become `main`:

```sql
CREATE TABLE workspace_history_workspaces (workspace TEXT PRIMARY KEY NOT NULL, deleted INTEGER DEFAULT 0 NOT NULL);
INSERT INTO workspace_history_workspaces (workspace, deleted) SELECT workspace, deleted FROM workspace_history_refs;
ALTER TABLE workspace_history_refs RENAME TO workspace_history_refs_old;
CREATE TABLE workspace_history_refs (workspace TEXT NOT NULL, ref TEXT NOT NULL, head TEXT, sequence INTEGER DEFAULT 0 NOT NULL, PRIMARY KEY (workspace, ref));
INSERT INTO workspace_history_refs (workspace, ref, head, sequence) SELECT workspace, 'main', head, sequence FROM workspace_history_refs_old WHERE deleted = 0 AND head IS NOT NULL;
DROP TABLE workspace_history_refs_old;
ALTER TABLE workspace_history_revisions ADD COLUMN ref TEXT NOT NULL DEFAULT 'main';
ALTER TABLE workspace_history_revisions RENAME COLUMN published TO committed;
DROP INDEX workspace_history_timeline;
CREATE INDEX workspace_history_timeline ON workspace_history_revisions (workspace, ref, committed, sequence);
```

Partitions added the `workspace_history_partitions` table. A Workspace without a partition reads it only on `delete()`, and then reads a missing table as no partitions, so an app that does not use partitions keeps working without it. Before the first partition, regenerate migrations, or create the table by hand. The statement is the same on SQLite and Postgres:

```sql
CREATE TABLE workspace_history_partitions (parent TEXT NOT NULL, partition TEXT NOT NULL, workspace TEXT NOT NULL UNIQUE, PRIMARY KEY (parent, partition));
```

To delete the workspace and all its history, check authorization in your app, then call `await notesStore.delete()`. It marks the identity with a tombstone, then removes objects and catalog rows.

::warning
Deletion is permanent. A replacement workspace needs a new identity.
::

Retry `delete()` after a storage outage or once you stop an abandoned request. The tombstone blocks late commits, and a later sweep removes bytes from an interrupted upload.

The Store keeps every committed revision on every ref and has no pruning API. Failed or conflicting uploads can leave reusable objects, outside usage counts, until workspace deletion. See [host storage behavior](/docs/workspace/hosts#blob-database-history).

### GitHub Store

The GitHub Store keeps the Workspace in a repository. It reads and writes through the GitHub API, so it needs a token and a network. It supports [retained history](/docs/workspace/server-api): each branch is a ref, and each commit is a revision.

Install the GitHub Store's peer with `pnpm add @vite-hub/forge`. Builds fail with `VITE_HUB_R0136` if the Workspace config or a discovered Workspace Definition selects the GitHub Store without it. Stores chosen only at runtime check for the peer when they first use Forge.

```ts [server/workspaces/docs.ts]
import { defineWorkspace } from 'vite-hub/workspace'

export default defineWorkspace({
  store: {
    driver: 'github',
    repo: 'acme/docs',
    branch: 'main',
    root: '',
    refs: { published: 'main', draft: 'vitehub/content' },
  },
})
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `repository`, `repo` | `string` | `VITEHUB_WORKSPACE_GITHUB_REPOSITORY` | The repository, as `owner/name`. |
| `branch` | `string` | `VITEHUB_WORKSPACE_GITHUB_BRANCH`, else `main` | The branch of the Workspace files. |
| `root` | `string` | `VITEHUB_WORKSPACE_GITHUB_ROOT`, else `.vitehub/workspaces/<workspace>` | The folder in the repository. An empty string is the repository root. |
| `token` | `string` | A GitHub App from `VITEHUB_GITHUB_APP_ID`, then `VITEHUB_GITHUB_TOKEN`, then `FORGES_GITHUB_TOKEN` | The GitHub token. |
| `refs` | `{ published?: string, draft?: string }` | none | Branches for the history refs `published` and `draft`. |
| `database` | `unknown` | none | A value the Store target carries for code that keeps its own rows, such as the Drizzle Database of [Content sessions](/docs/content/editing-together). The Store ignores it. |

A GitHub App installation has a rate limit of its own, apart from the personal tokens that share one account. Set `VITEHUB_GITHUB_APP_ID` and `VITEHUB_GITHUB_PRIVATE_KEY` (or `VITEHUB_GITHUB_PRIVATE_KEY_PATH`), and install the App on the repository with contents and pull requests write access. `VITEHUB_GITHUB_INSTALLATION_ID` with `VITEHUB_GITHUB_APP_OWNER` saves the lookup of the installation ([Installations](/docs/forge/configure#installations)). The Store mints an installation token, keeps it until a minute before it expires, and commits as the App's bot.

The Store reads the repository and token at the first request, not at creation. A missing one throws `WORKSPACE_R0072` then, so a build that loads the Workspace Definition needs no token.

#### History on branches

- **Refs.** A history ref is a branch name. With `refs`, a call on `published` or `draft` uses the branch you named, and its revisions report the ref `published` or `draft`. A branch literally named `published` or `draft` is hidden while its alias points elsewhere. Naming the aliased branch itself, such as `main` for `published`, throws `WORKSPACE_R0071`. Use the alias, so rules on `published` always apply. Calls without `ref` use `main`.
- **First commit on a missing ref.** `commit({ ref, ifHead: null })` creates the branch from the `published` branch when `refs.published` is set, else from the repository's default branch. It copies all files of that branch, then applies your changes. `startFrom: <revision id>` starts from that revision instead, so a write builds on the exact files the caller read. A commit that changes nothing creates no branch.
- **Compare and swap.** ViteHub checks `ifHead` and `ifHeads` against the GitHub branch heads right before the commit. A stale value throws `WORKSPACE_CONFLICT`. GitHub updates one branch at a time, so another branch in `ifHeads` can still change between the check and the commit.
- **Commit metadata.** `message` is the commit message. `metadata` goes in its last line as `Vitehub-Metadata: {...}` (one line of JSON). `list`, `head`, `refs`, and `open` read it back and return the message without that line. Only the last line counts. Revision author fields come from the commit, never from the metadata. A message with its own `Vitehub-Metadata:` line, a message over 16 KiB, or metadata over 64 KiB as JSON throws `WORKSPACE_R0073`. Commits made outside ViteHub have no metadata.
- **Digests.** File digests are Git blob shas, not SHA-256. `history.digest(bytes)` returns the Store's digest for those bytes, and revision views list it as `digest`. Compare digests only with that function.
- **Paths.** `history.list({ path })` returns only commits that changed that file or folder.
- **Head cache.** `history.head()` caches a branch head for 5 seconds. A commit through the same Store instance updates it at once. Another writer's commit shows within 5 seconds.

#### Limits

- GitHub rate limits apply to every request. A revision view reads the whole tree of its commit.
- With the repository root as `root`, revisions include every repository file. Limit writes with `rules`: `{ '**': { write: false } }` denies all writes, and a more specific rule such as `'content/**/*.md': { write: true }` allows one folder.
- The Store does not create pull requests. [GitHub store](/docs/cms/configure#github-store) shows what the CMS adds on top.

### Local path locks

Local Stores lock each path before they read or write it. The default, `locks: 'filesystem'`, keeps lock markers in `.vitehub/locks` inside the root, so processes that share the root stay in sync.

Set `locks: 'process'` when one process owns the root, such as a throwaway checkout for one worker. The same per-path locks then live in memory, with no lock directory, no marker polling, and parallel listing. A waiting writer goes before readers that arrive after it. Process locks do not protect the root from other processes.

### Git checkout roots

Set `ignore: 'git'` when the Local Store root is a Git checkout. Listings, snapshots, and diffs then skip `.git` and every path Git ignores, such as `node_modules` and build output. The Store asks Git on each listing, so `.gitignore` changes apply at once. The host needs Git.

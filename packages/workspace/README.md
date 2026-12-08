# @vite-hub/workspace

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Vite" src="https://img.shields.io/static/v1?label=Vite&amp;message=discovery&amp;color=blue">
</p>

`@vite-hub/workspace` gives agents and server code a file-system context they can read, diff, and, when opened in write mode, update.

Every time that a Workspace returns is a `Date`: `createdAt` of a revision, a snapshot, a checkpoint and a `lastChanged()` entry. Over JSON they are ISO strings.

## One way in

`useWorkspace(name)` is the only public entry. Each async method returns `[error, data]`, including the methods of the revision that `history.open(id)` returns. Check `error` first.

```ts
import { useWorkspace } from "@vite-hub/workspace"

export async function updateGuide() {
  const workspace = useWorkspace("docs", { mode: "write" })
  const [writeError] = await workspace.fs.writeFile("guide.md", "# Guide\n")
  if (writeError) return writeError
  const [error, snapshot] = await workspace.history.checkpoint({ message: "Update guide" })
  return error ?? snapshot
}
```

Pass `signal` in the options of `startSession()`, `exec()`, and `materializeSources()` to cancel them.

## Install

```sh
pnpm add vite-hub @vite-hub/workspace vite nitro
pnpm add -D typescript @types/node
```

Use `skipLibCheck: true` in app TypeScript configs while ViteHub depends on runtime packages with ambient provider declarations.

## Minimal API

The local Store persists file metadata inside `.vitehub` under the Workspace root. If file removal stops before metadata cleanup completes, the next operation on that path rolls the removal back: files that are still on disk or that were restored stay, and their old metadata is dropped, so a restored file cannot reuse deleted ownership.

Local Store lock markers do not expire. On Linux, the Store removes a marker when it can confirm that the owner stopped and that the host, boot ID, and process ID namespace match. If the Store cannot confirm this, the marker stays. Stop all Local Store processes before you upgrade ViteHub. Do not share a Local Store between ViteHub versions. If a lock times out, the error names the marker paths. See [Local Store recovery](https://vitehub.dev/docs/workspace/limits-and-errors#recover-a-local-store-after-a-crash) for the offline procedure.

Set `locks: "process"` on a local Store when one process owns its root, for example a disposable checkout that one worker uses. The Store then keeps the same per-path read and write locks in memory. It creates no `.vitehub/locks` directory, does not poll lock markers, and lists entries in parallel. Keep the default `locks: "filesystem"` when more than one process can access the root.

Set `ignore: "git"` when the local Store root is a Git checkout. Listings, snapshots, and diffs skip `.git` and the paths that Git ignores, such as dependencies and build output.

```text
server/
  workspaces/
    docs/
      README.md
      config.ts
routes/
  docs.get.ts
nitro.config.ts
vite.config.ts
```

```ts
// server/workspaces/docs/config.ts
import { defineWorkspace, file, github } from "@vite-hub/workspace"

export default defineWorkspace({
  store: {
    driver: "local",
    root: ".vitehub/workspaces/docs",
  },
  sources: {
    readme: file({ path: "README.md", sync: true }),
    vitehubDocs: github({
      repo: "vite-hub/vitehub",
      root: "docs/content/docs",
    }),
    guide: file({
      workspacePath: "guide.md",
      content: "# Guide\n",
    }),
  },
})
```

```ts
// routes/docs.get.ts
import { useWorkspace } from "@vite-hub/workspace"
import { defineEventHandler } from "nitro/h3"

export default defineEventHandler(async () => {
  const workspace = useWorkspace("docs", { mode: "write" })
  const [syncError, sync] = await workspace.sync({ sources: "all", details: "paths" })
  if (syncError) throw syncError
  const [globError, files] = await workspace.fs.glob("**/*.md")
  if (globError) throw globError
  const [readError, readme] = await workspace.fs.readFile("README.md", { encoding: "utf8" })
  if (readError) throw readError

  return { sync, files, readme }
})
```

`workspace.fs.glob("*.md", { cwd: "guides" })` matches Markdown files directly inside `guides`. It returns Workspace-relative paths such as `guides/start.md`. Pattern arrays and recursive patterns use the same directory.

`useWorkspace(name)` returns read access. Every async method on the Workspace, `workspace.fs`, and `workspace.history` returns `[error, data]` and does not throw. `workspace.tools` keeps its own shape. For read-only inspection of an existing Workspace, use `useWorkspace("docs", { refresh: false })` to reuse current persisted snapshots of Sources with `materialize: "startup"`. Snapshots are reused when they are ready and match the current Source configuration, even if upstream content has changed. Missing snapshots or snapshots that no longer match the configuration still materialize. Omitting `refresh`, or setting it to `true`, keeps normal startup Source refresh behavior. Custom Stores that omit `getMeta` or `setMeta` retain ownership and Source snapshots only for the lifetime of the Store instance.

Workspace shell tools exclude controlled `curl` by default. Set `sourceRequests: true` in `createWorkspaceTools(workspace, { sourceRequests: true })` or `workspace.tools.inspect({ sourceRequests: true })` to permit requests to visible Source targets. This does not grant access to other network targets. The Agent `workspaceShell()` Capability enables these scoped Source requests explicitly.

Local Store metadata reads use the persisted state. Metadata writes serialize their read and atomic replacement across Store instances that share the same root, so updates to different keys do not overwrite each other. A failed read or write can be retried on the same Store instance.

Local Stores reject symbolic links in file reads, writes, file metadata reads, directory creation, and explicit listing paths. Listings omit symbolic links. Removal can unlink a symbolic link itself, but cannot follow a linked parent directory. To expose another directory, configure a Source instead of creating a symbolic link. These checks protect against existing links, including aliases to `.vitehub` metadata. They do not isolate the filesystem from another process that can replace paths during an operation. Use an OS or container boundary when untrusted processes share the host.

Public Workspace paths reserve `.git` at any depth and `.vitehub` at the root, regardless of case. This restriction also covers NTFS stream suffixes such as `.vitehub::$INDEX_ALLOCATION` and spellings with trailing ASCII periods or spaces such as `.vitehub.`. These spellings are rejected on every host.

Build and startup overwrites persist a pending checkpoint before changing existing files. Cleanup accepts the new owner only after checkpoint completion, so failed rollback metadata cannot grant ownership of restored files after a Store reopen. If publishing completion fails after the file and owner were committed, the operation reports the error and keeps the generated output. Cleanup preserves that output unless completion was persisted. Retry the Source operation to establish ownership again.

Stores can return `revision` from `stat()` to identify a stored file version. This opaque value must change when the file is modified or recreated, even with identical bytes. A write that makes no change to the stored file can keep its revision. Memory and local Stores provide it. Cleanup uses the revision and content digest to retry interrupted file removal. If the Store cannot identify the surviving file, cleanup preserves it and reports the ambiguous removal for inspection. After inspection, remove the file explicitly if it is still generated output, then retry cleanup.

`refresh: false` applies only to read mode. It does not disable refreshes for other Sources or change explicit `sync()` and `materializeSources()` calls on a writable facade. `useWorkspace(name, { mode: "write" })` keeps normal refresh behavior.

Serve a constrained Workspace subtree without custom route plumbing:

```ts
// server/api/data/[...path].get.ts
import { defineWorkspaceFileHandler } from "@vite-hub/workspace/server"

export default defineWorkspaceFileHandler({
  base: "/api/data/",
  workspace: "docs",
  root: "data",
  allow: ["data/**/*.json", "data/**/*.md"],
  cacheControl: "public, max-age=60",
})
```

The handler is a Fetchable route, `{ fetch(request) }`. `base` is the route path. The
rest of the URL path is the file path, percent-decoded: `/api/data/my%20file.json`
serves `my file.json`. A missing file, a
path outside `root` or `allow`, or a path with `..` gets a `404` JSON Response. A path
that is not valid percent-encoding gets a `400` JSON Response. `readWorkspaceFileResponse({ workspace,
path })` returns the same Responses for a route that finds the path itself.

When Nitro has a non-root `baseURL`, pass the same value as the handler's `baseURL`.
For example, `{ baseURL: "/api/data/", base: "/api/data/", workspace: "docs" }`
serves `a.json` at `/api/data/api/data/a.json`. This also works with `base: "/"`.
With `baseURL` set, the full prefix must match the start of the request path.
The Request alone cannot distinguish overlapping application and route bases.

## Retained folder history

Use the `database` Store driver for immutable folder versions backed by ViteHub
Blob and Database. Include `workspaceHistorySchema` in a Database Definition,
apply its migrations, and set `store: { driver: "database" }`. `blob` and
`database` default to `"default"`, and the Workspace name is the Store
identity.

```ts [server/workspaces/notes.ts]
import { defineWorkspace } from "@vite-hub/workspace"

export default defineWorkspace({
  store: { driver: "database", blob: "workspace-history", database: "history" },
})
```

To set another Store identity, or to pass objects, pass
`createBlobDatabaseWorkspaceStore({ blob, database, workspace })` from
`@vite-hub/workspace/blob-database` as the `store`. The framework also exports
`vite-hub/workspace/blob-database`.

`blob` names a Blob store and `database` names a Database. The Store looks
them up on first use, because the build loads the Workspace Definition without
the app's Databases. `blob` also takes a `BlobStorage` object, and `database`
takes a Drizzle database or a function that returns one. Do not pass the
Database Definition: it holds options only.

```ts [server/databases/history/index.ts]
import { defineDatabase } from "@vite-hub/database"
import { workspaceHistorySchema } from "@vite-hub/workspace/blob-database"

export default defineDatabase({ name: "history", schema: workspaceHistorySchema })
```

```ts [server/workspaces/notes.ts]
import { defineWorkspace } from "@vite-hub/workspace"
import { createBlobDatabaseWorkspaceStore } from "@vite-hub/workspace/blob-database"

export default defineWorkspace({
  store: createBlobDatabaseWorkspaceStore({
    blob: "workspace-history",
    database: "history",
    workspace: "notes-123",
  }),
})
```

On Postgres, import `workspaceHistorySchema` from
`@vite-hub/workspace/blob-database/postgres` and set `dialect: "postgresql"`.
If the Database uses Cloudflare Hyperdrive, disable query caching so all instances
read the current head.

Instances that use the same Blob store, Database, and workspace identity share
one Workspace. The Database decides which commit wins: a commit from a stale
head fails with `WORKSPACE_CONFLICT` on every instance. Postgres runs each
commit in one transaction that locks the Workspace row. SQLite, libSQL, and D1
run it as one batch of conditional statements. With names, the durability
report shows the Store as `shared` only when the Blob store and the Database
are both shared. With objects, it trusts them, as it does a custom Store.

```ts
import { useWorkspace } from "@vite-hub/workspace"

const workspace = useWorkspace("notes", { mode: "write" })
const [, head] = await workspace.history.head()
const [commitError, revision] = await workspace.history.commit({
  ifHead: head?.id ?? null,
  files: { "index.html": "<h1>Hello</h1>" },
  message: "Publish",
  metadata: { author: "ada" },
})
if (commitError) throw commitError
const [openError, version] = await workspace.history.open(revision.id)
if (openError) throw openError
await version.readFile("index.html")
const [, page] = await workspace.history.list({ limit: 20 })
const [, usage] = await workspace.history.usage()
```

Commits publish the complete desired file set with an atomic head comparison.
Catch `isWorkspaceConflict(error)` for a stale `ifHead`. Omitted paths disappear
from the new revision; earlier versions retain their bytes. Read mode exposes
`head`, `list`, `refs`, `open`, `diff`, and `usage`. Stores without retained history
throw `WORKSPACE_OPERATION_UNSUPPORTED`. Existing checkpoint and rebase behavior is unchanged.

History has named refs. Calls without `ref` use `main`. Each ref has its own head
and timeline, and revisions and bytes are shared across refs. A `changes` commit
patches the ref head, so saving one draft file does not resend the folder:

```ts fragment
const [, draft] = await workspace.history.head({ ref: "draft" })
const [commitError] = await workspace.history.commit({
  ref: "draft",
  ifHead: draft?.id ?? null,
  changes: { put: { "posts/hello.md": markdown }, delete: ["posts/old.md"] },
})
if (commitError) throw commitError
const [, refs] = await workspace.history.refs() // [{ name: "draft", head }, { name: "main", head }]
```

`history.diff({ from, to })` lists the files that were added, modified, or removed
between two revisions, also on different refs. Changes to bytes, media type, or
retained metadata count as modifications:

```ts fragment
const [[, published], [, saved]] = await Promise.all([
  workspace.history.head({ ref: "published" }),
  workspace.history.head({ ref: "draft" }),
])
if (saved) {
  const [error, diff] = await workspace.history.diff({ from: published?.id, to: saved.id })
  if (error) throw error
  // diff.entries: [{ path: "posts/hello.md", type: "modified", before, after }]
}
```

Use `isWorkspaceName(name)` to check a Workspace name from a request or a database
before you pass it to `useWorkspace()`.

`history.deleteRef({ ref, ifHead? })` deletes a ref. It returns `false` when the ref
does not exist and no `ifHead` was supplied. It cannot delete `main` or the Store's
working ref:

```ts fragment
const [, head] = await workspace.history.head({ ref: runId })
const [error, deleted] = await workspace.history.deleteRef({ ref: runId, ifHead: head?.id })
```

Blob + Database checks `ifHead` atomically with ref deletion and also removes the
ref's revisions and bytes that no other revision uses. GitHub only deletes the
branch, so commits and bytes may still be readable by SHA. Its `ifHead` check
happens before a separate, unconditional delete request.

Rules, validators, hooks, and Source ownership run on every changed path in both
forms. Use `registerWorkspacePlugin(name, plugin)` to add rules and hooks to a
Workspace your package does not define. In a history commit, each hook gets
`input.commit`: the read-only `message`, revision `metadata`, and the sorted `paths`
that the commit changes. A hook can check all paths at once, and read the intent of
the caller from the metadata, as Content reads `lease: "override"`.

File objects use `_vitehub/workspace-history[/<prefix>]/<sha256(workspace)>/sha256/<digest>-<generation>` Blob keys. Existing digest-only keys remain readable.
The optional `prefix` nests below `_vitehub/workspace-history/`, so ViteHub owns every
history object.
Identical bytes share one object within a workspace. Database stores immutable
manifests, refs, an upload catalog, and Workspace metadata. Usage counts unique
uncompressed file bytes across committed revisions on every ref. Workspaces have separate
namespaces, so deletion needs no cross-workspace reference counts.

Normal file writes stage changes in instance memory until checkpoint or snapshot,
which commit to `main`. Only committed history is durable; keep drafts on a ref. `store.delete()` permanently tombstones the
identity and removes its history and objects. Retry deletion after storage errors
or after stopping abandoned uploads. Failed publications can leave reusable
objects outside retained usage accounting until deletion. `history.deleteRef()` deletes
one ref and the objects that no other revision uses.
Use a strongly consistent Blob backend and small folders. See
[configuration](https://vitehub.dev/docs/workspace/stores#blob-database-store)
and [server API](https://vitehub.dev/docs/workspace/server-api#retained-folder-history).

Read history from the CLI. The commands are operations that run in the Nitro
runtime of the dev server, or of a deployed app with `--url`, and never write:

```sh
vitehub workspace history content            # revisions on every ref, newest first
vitehub workspace history content --ref draft
vitehub workspace refs content                # each ref and its head revision
vitehub workspace get content draft          # one revision and its files
vitehub workspace get content draft posts/hello.md
```

Add `--json` for machine-readable output. A Store without retained history
fails with `WORKSPACE_OPERATION_UNSUPPORTED`.

Work on one ref in a local folder, as with `git pull` and `git push`:

```bash
vitehub pull content --dir content --ref draft --url https://docs.example.com
vitehub pull --dry-run    # local changes, and remote changes since the last pull
vitehub push              # pull, then commit the local changes to `draft`
```

The first pull writes `vitehub.lock`: commit it. Pull merges text by line and writes
Git conflict markers where both sides changed the same lines; push refuses until they
are gone. The commands call the `workspace.changes` and `workspace.commit` operations.
A push keeps the media type and metadata of the files that it replaces, and records
the signed-in user as `author` of the revision. When a Store starts a new ref from
another ref, the first push also pulls the files of that ref. Unknown flags and extra
positional arguments to pull or push fail before any call, so `vitehub push --dry-run` commits nothing.
A push that writes a file that someone else holds an edit lease on, such as a Content
document open in the Console, fails and saves nothing; the error names who edits which
documents. `vitehub push --override-lease` writes anyway and records `lease: "override"`
in the revision metadata. An Agent or an MCP client can pass `lease: "override"` to
`workspace.commit` only with `operations({ overrideLeases: true })`.
Checkout folders must be separate: they cannot share a folder or contain one another.
On Windows and macOS, folder names that differ only in case are one folder.
Paths with `.git`, `.vitehub`, `node_modules`, or `.DS_Store` components, in any letter
case and with any trailing dots or spaces, are excluded from pulls, status, and pushes;
their remote files stay unchanged.
Checkout paths must use portable names on every platform. Different spellings of a
file or directory that differ only in case or Unicode normalization fail with
`WORKSPACE_CHECKOUT_PATH` before remote changes are written. Names with trailing dots
or spaces, Windows device names, and Windows-invalid characters also fail. A pull does
not replace a file with a directory or a directory with a file. For these transitions,
keep local edits elsewhere, remove the lock entry, and pull into a new empty folder.
Top-level files named `__proto__`, `constructor`, or `prototype` fail with the same
error because the operation input map cannot carry these keys. Workspace names have no such restriction.
One push is one `workspace.commit` call of at most 4 MiB, which fits the request body
limit of every host (Vercel Functions: 4.5 MB). A larger push fails with
`WORKSPACE_CHECKOUT_TOO_LARGE` before the call and names the largest files. A pull reads
all changes in one response; on Vercel, keep it below 4.5 MB.
Pulls replace files through a rename, so a hard link to an old file keeps its content. A file that ends in `.vitehub-tmp` is the leftover of a stopped write and is never pulled or pushed.
A symbolic link at `vitehub.lock` fails. Commands in one project can run at the same time:
each one rewrites only its own Workspace entries of `vitehub.lock`, under a short
`vitehub.lock.lock` file. A command waits up to 10 seconds, then fails with
`WORKSPACE_LOCK_BUSY`. Lock age does not allow takeover. If a command stopped, check
that no command is running before you delete this file.
An existing checkout rejects a different `--url`; remove its lock entry and pull into
a new folder to change the remote. A push records the committed bytes after write
validation and updates the local file if it still contains the submitted bytes.
Commands reject existing symbolic links in the checkout folder and its ancestors
inside the project. These checks do not isolate files from another process that can
replace paths during an operation. Use an OS or container boundary for that isolation.
On the GitHub Store, revision ids are commit shas. An instance keeps a ref head for up to
5 seconds, so a pull can miss a newer commit for that time. The signed-in user is the Git
author of the commit when the user has a name and an email; the account of the token is
the committer. Without them, the account of the token is the author. Files
keep only their Git mode. The first push to a new ref starts it from the published or
default branch and then pulls the copied files. A pull reads one blob per changed file
(two when it also needs the old version), which counts against the GitHub rate limit.

`vitehub hooks install` adds a pre-commit hook that checks the staged files and working
tree for conflicts, and a pre-push hook
that runs `vitehub push` when Git pushes the default branch. When that push changes
`vitehub.lock` or pulls files, the hook fails: commit the changes and push again.
See [Work on a ref in a local folder](https://vitehub.dev/docs/workspace/server-api#work-on-a-ref-in-a-local-folder).

A derived file, such as a translation, can record its source as `derivedFrom: { path, digest }`
in Markdown frontmatter (`.md`, `.markdown`, `.mdx`), YAML, or JSON. `vitehub status` and
`vitehub workspace stale <workspace>` list the derived files whose source changed. `workspace stale`
also prints the source digest to write back as `derivedFrom.digest`. `@vite-hub/workspace/lineage` has the same checks.
See [Derived files](https://vitehub.dev/docs/workspace/server-api#derived-files).

## Reuse a Source definition

Bind a standalone Source definition when direct reads, Content, and Workspace
need the same origin:

```ts
import { glob, useSource } from "@vite-hub/source"
import { defineWorkspace } from "@vite-hub/workspace"

const docs = glob({ cwd: "docs", include: "**/*.md" })
const reader = useSource(docs)
const [error, intro] = await reader.read("intro.md")

export default defineWorkspace({
  sources: {
    docs: { source: docs, mount: "docs", materialize: "lazy" },
  },
})
```

The key `intro.md` appears at `docs/intro.md` in the Workspace. The binding owns
placement, materialization, sync, and access rules. Source owns retrieval.

Without a `mount` path, the Source kind picks the mount, not the import. A file
Source (`file()` or `markdown()` from either package, or the `"README.md"` and
`{ path }` shorthands) puts its one file at its own key, so
`readme: file("README.md")` appears at `README.md`. `url()` also puts its one
file at its own path. Every other Source mounts under its binding key. Set `mount` to move a file:
`readme: { source: file("README.md"), mount: "docs" }` appears at
`docs/README.md`.
Content also accepts the definition with `defineContent({ source: docs })` and
opens a new reader for each refresh.

In application `server/workspaces/<name>.ts` files, local Sources read from the
resolved project root. Flat files supplied by Nuxt layers keep their colocated
Source root: the file's folder, or its `workspace/` folder when present.
An explicit `sourceRootDir` overrides these defaults.

Use Workspace helpers such as `file()` and `github()` when a definition only
needs Workspace binding options. Existing bindings remain valid. For standalone
custom loaders, replace the Source `custom()` helper with `defineSource()`.
Workspace's `custom()` helper remains available.

Workspace resolves a Source revision once before preparation and materialization.
`materializeSources()` reports that generic revision in each Source status, and
every key and item read in the lifecycle observes the same identity. Workspace
search remains literal or regular-expression filesystem search over the visible
tree; use Comark Content through `@vite-hub/content` for parsed-document
navigation, query, cache, and ranked full-text search.

## Sandbox sessions

Workspace definitions are runtime-free. To run generated code, open a [`@vite-hub/sandbox`](../sandbox/README.md) session and pass it to `workspace.startSession({ host: sandboxSession })`. Workspace materializes files into the host and still owns diff, commit, and rollback; closing without commit restores the host tree from authoritative Workspace state. Sandbox owns execution and the host lifecycle. An explicit `target` takes precedence. Otherwise, Workspace uses `host.workspaceTarget`, a directory the host lets Workspace replace, or `/workspace` if the host does not provide one. `trusted-host` and Crabbox Sandboxes provide their temporary workspace directory only when `cwd` is not configured.

GitHub-backed Workspaces pin the branch head before a hosted Session starts and materialize a full-tree Session from one revision archive. Repeated Sessions reuse that immutable archive while the revision is unchanged; scoped Sessions and stores without revision archives use the normal Workspace file API. A hosted Session exposes that initial retained revision as `session.revision` when its Store provides one. Stores with retained history but no revision materializer, such as Blob Database, expose the retained head only when its file manifest matches the files copied to the host. Draft changes or unavailable history leave the revision unset and do not prevent the Session from opening.

Use `startSession({ attach: true, host })` only when another integration already owns the live materialized tree. Attached Sessions preserve that baseline without rematerializing the tree and roll back only their own uncommitted changes on close.

Use `startSession({ host, writeBack: false })` for a private writable runtime that must never publish its changes. `diff()` and `commit()` are unavailable in this mode, and `close()` restores the authoritative Workspace without first scanning the runtime tree. Agent Definitions select this mode automatically for read-only Workspaces.

Use `startSession({ disposableTarget: true, host, target })` only when the caller owns `target` and deletes it after `close()`. `close()` and failed setup then leave the target as it is instead of restoring the Workspace tree there. `commit()` is unchanged. This option cannot be combined with `attach`. The Provider Agent Driver sets it for its temporary root.

Basic Sessions started without a host also honor `writeBack: false`. Their private overlay remains writable, while `diff()` and `commit()` are unavailable.

Custom `WorkspaceSessionHost` implementations copy Workspace files serially by default. A host can set `materializationConcurrency` to a positive integer when it supports that many independent file reads and writes safely. ViteHub's local Node host uses `8`.

Built-in coding Agent Drivers use Workspace Sessions to materialize the selected Workspace Scope into their provider working directory. Workspace owns source materialization and write-mode sync through Workspace rules; the Agent Package owns provider execution and lifecycle events.

## Vite Integration

`vitehub({ workspace })` discovers workspace definitions, emits the workspace manifest for local development, and makes the runtime store available to server code. `@vite-hub/workspace/vite` exports `hubWorkspace()`, the plugin that it adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

Library authors can contribute a Workspace Definition from their own Vite plugin with `vitehub.workspaces`. Each entry has the shared contribution shape `{ name, definition: { module, export }, reason? }`. `module` is an absolute path, a `file:` URL, or a package specifier. `export` defaults to `default`:

```ts
const plugin = {
  name: "my-package/vite",
  vitehub: {
    workspaces: () => [{
      name: "content",
      definition: { module: "my-package/workspace", export: "contentWorkspace" },
      reason: "Stores CMS documents.",
    }],
  },
}
```

Contributed Workspaces appear in the generated registry, `WorkspaceName` types, `vitehub inspect`, and the Console, like discovered files. A name used by both a discovered file and a contribution fails the build with `WORKSPACE_B0003`.

## Hosted Cloudflare runtime

Nuxt apps enable Workspace through `vite-hub/nuxt`. It generates the hosted Workspace runtime setup with the Vite Integration and merges it into Nuxt's top-level Nitro config:

```ts
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: {
    workspace: {
      store: {
        driver: "github",
        repo: "owner/repo",
        branch: "main",
        root: ".vitehub/workspaces/docs",
      },
    },
  },
})
```

The `vitehub()` Vite plugin installs the Store runtime on every host, so `useWorkspace()` resolves a `cloudflare` Store from `workspace.store` or from the `store` of the Workspace Definition. There is no runtime setup to import.

Select Cloudflare Artifacts explicitly when a Cloudflare Worker needs durable, versioned Workspace state:

```ts
// vite.config.ts
import { vitehub } from "vite-hub"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [vitehub({
    workspace: {
      store: {
        driver: "cloudflare",
        binding: "WORKSPACE_ARTIFACTS",
        namespace: "vitehub",
      },
    },
  })],
})
```

The Vite Integration writes matching module-level and discovered definition-level Artifacts bindings into generated Cloudflare Provider Output. It reads a definition's `store` by loading the definition at build time. If the build cannot load a definition, it fails with `WORKSPACE_B0005`, unless the source shows a literal object with no `store` or with a literal store whose `driver` is not `cloudflare`; set the store in the `workspace` config then. Each named Workspace uses its own repository by default, and a successful `workspace.snapshot()` pushes a Git commit whose SHA is the snapshot id. The Worker adapter keeps its checkout in isolate memory, so use it for deliberately small Workspaces. Cloudflare Artifacts is in open beta and is not available on Workers Free; Cloudflare hosting therefore continues to default to the `memory` Store, and the build prints the notice `WORKSPACE_STORE_IN_WORKER_MEMORY` for each build that uses it without an explicit `store: { driver: "memory" }`.

Artifacts repositories are private Git storage, not public attachment hosting. Use `@vite-hub/blob` with R2 or another Blob provider when an Agent needs a stable public delivery URL.

## Vercel Blob persistence

The `vercel` Store keeps Workspace files under `_vitehub/workspaces/<workspace>/`.
The optional `prefix`, or `VITEHUB_WORKSPACE_BLOB_PREFIX`, nests below
`_vitehub/workspaces/`, so ViteHub owns every Workspace object. A prefix accepts
letters, numbers, underscores, dashes, and single slashes.

Without a `store`, a production build selects `vercel` when the project has
`BLOB_STORE_ID` or `BLOB_READ_WRITE_TOKEN`. With `BLOB_STORE_ID`, the store uses
Vercel OIDC, as `@vite-hub/blob` does. Off Vercel, it uses `BLOB_READ_WRITE_TOKEN`.

Vercel Blob writes preserve file bytes and JSON attributes in separate objects. Same-path writes and removals are serialized across Store instances in one process, including failed-write recovery. Readers are not isolated from in-progress writes. Coordinate access across processes or hosts when they share a Workspace; this adapter does not provide distributed transactions. Use the Blob + Database Store when you need atomic publication across replicas.

## GitHub-backed persistence

Use the GitHub Workspace Store when a hosted runtime needs durable Workspace file-tree state without a provider-specific artifact store:

```ts
import { defineWorkspace } from "@vite-hub/workspace"

export default defineWorkspace({
  store: {
    driver: "github",
    repo: "owner/repo",
    branch: "main",
    root: ".vitehub/workspaces/<workspace>",
  },
})
```

The GitHub Store talks to GitHub through `@vite-hub/forge`, an optional peer. Install it with `pnpm add @vite-hub/forge`. Without it, the first request fails with `INTERNAL_FORGE_NOT_INSTALLED`. Set `VITEHUB_GITHUB_TOKEN` or `FORGES_GITHUB_TOKEN` in the process environment or as a runtime binding with permission to read and write the repository contents. Set `VITEHUB_WORKSPACE_GITHUB_REPOSITORY`, `VITEHUB_WORKSPACE_GITHUB_BRANCH`, and `VITEHUB_WORKSPACE_GITHUB_ROOT` to configure the Store location when you omit those options. Reads and snapshots call the GitHub API, so this Store trades provider independence for GitHub API latency and rate limits. Branch heads are revalidated with their ETag, answers for a commit sha stay in memory, and with `registerWorkspaceKV()` (Content calls it with ViteHub KV) they also go to KV for 7 days. `history.list()` reads one request per page, `history.open(id).preload(paths)` reads many files from one archive, and `history.open(id).lastChanged(paths)` finds the last commit of 100 paths per request. `workspace.snapshot()` writes changed Workspace Store files as one GitHub commit. If the target branch moves after the Workspace Store loaded local changes, including during the final branch update, snapshot moves the changes onto the new head and commits once more. A path that changed on both sides, or a second move, fails with `WORKSPACE_CONFLICT`; `details.paths` names the paths. A Store without staged writes reads the branch head again when it loaded it more than 5 seconds ago, so one cached Store serves many requests without `resetWorkspaceStoreCache()`. The Cloudflare Artifacts Store does the same. Writes stay staged until `snapshot()`. When a request, a Schedule run, or a Queue job throws, a Store that holds only its staged writes drops them and loads the branch again on its next call, so a later snapshot cannot commit them. This holds for every writer of the Store, Source materialization included, and for Workspaces that live longer than one request. Requests that overlap in one instance share one Store, so their staged writes stay until one of them snapshots.

GitHub file reads share a blob cache across Store instances and history views in one isolate. Immutable blob shas identify the bytes, including across repositories. Concurrent reads of the same blob share one request when the repository and credentials match, and failed reads can be retried. A failed request does not affect readers using another repository or token. The cache retains up to 32 MiB of bytes, evicts the oldest entries first, and skips blobs larger than 4 MiB. A cold isolate or an evicted blob still needs a GitHub request.

GitHub-backed Stores also expose the retained history reader. Repository branches are
history refs, and GitHub commits are immutable Workspace revisions. Revision metadata
includes the commit author and a `url` that opens the commit on GitHub. Revision file
views read the configured Workspace root from the commit tree and fetch file bytes from
that commit. The `vitehub workspace history`, `refs`, and `get` CLI commands
inspect this data; the Console Workspace/files view does not yet provide a history
navigator.

`lastChanged(paths)` returns only changes it can confirm on the first-parent history,
including deletions. A `null` value means no change. A missing key means the Store
could not confirm an answer.

The GitHub Store also writes history. `history.commit()` creates one commit, checks `ifHead` and
`ifHeads` against the branch heads, and starts a missing branch from the `refs.published` branch when it is set, else from the default branch. `startFrom` names the revision a missing ref starts from. Options:
`root: ""` is the repository root. `refs: { published?: string, draft?: string }` names the branches
of the `published` and `draft` history refs and reports revisions with those names. `database` is
carried on the store target and not used by the Store. `history.digest(bytes)` and every revision
view use Git blob shas as digests. Commit `metadata` is kept in the commit message as a
`Vitehub-Metadata: {...}` line, a `metadata.author` with a `name` and an `email` is the Git author of the commit, and `history.list({ path })` returns the commits that changed that
path. `history.head()` keeps a branch head for 5 seconds. The Store reads the repository and token on
first use, so a missing one throws `WORKSPACE_R0072` then, not when the definition loads.

Built on [`@vite-hub/source`](../source/README.md) and [isomorphic-git](https://isomorphic-git.org/). Shell-backed Workspace tools load `@vite-hub/shell` only when the shell tool executes.

Startup and build Source cleanup track ownership by Workspace name. When definitions share a Store, removing or refreshing one definition does not remove files last materialized by another definition. Cleanup also preserves files without a recorded Workspace owner, including files from legacy snapshots. Shared paths still contain the most recent write.

Source Sync and runtime Source materialization change files only inside the mount of the Source that they process. A Source with an empty mount owns the Workspace root. Source Sync with `stale: "remove"` removes only stale paths inside the current mount. If you move a Source mount, the files in the old mount stay. Remove them yourself if you do not need them. When mounts for the same Source key share an output path, sync retains their claims separately. Each mount can update the file, and every claim tracks the digest of the latest Source write to that shared path. Stale cleanup removes the file only after the other mounts release their claims and its content still matches that digest. Releasing a claim preserves this digest without adopting current file content, including user edits that restore an older Source version.

`history.rebase({ takeRemote })` replaces local content at each listed path, so each path must be writable. A Source-backed path fails with `WORKSPACE_SOURCE_READ_ONLY` before the Store rebases.

Workspace internals keep Source Sync state, Source snapshots, startup and build indexes, and file owner records in Store metadata. Cleanup uses these records to decide which files to remove. Metadata keys that start with `source:`, `workspace:`, `workspace-file-`, or `loader:` are reserved for this, and public `setMeta` rejects them. Use your own prefix for application metadata.

`metadata.source` is reserved for internal Source materialization. Public Workspace writes and write validators cannot assign this ownership marker. Write validators and `write:before` hooks can change the write path. ViteHub checks the final path again, so a changed path cannot write into a Source mount or a Source-backed file. Explicit loaders write through `ctx.store`; when multiple build Sources share a mount, these writes must preserve the input item's `metadata.source` or set it to the owning Source key for derived output within that Source's mount. Ambiguous writes fail before storing the file.

File metadata must be a JSON-safe plain object containing only plain objects, dense arrays, strings, booleans, null, and finite numbers except negative zero. Omit optional properties instead of assigning `undefined`. Bigints, cycles, class instances, accessors, symbols, and functions are rejected. Workspace writes validate this contract before provider dispatch; direct local and memory Store writes also validate before changing file content. This keeps accepted metadata values consistent after a local Store restart.

Custom Stores can implement `removeEmptyDirectory(path)` to support build directory cleanup. The operation must check the path inside the Store mutation boundary, preserve files and missing paths, and reject nonempty directories. Stores without this method retain generated directories. The local, memory, and Cloudflare Artifacts Stores implement it.

Writable facade wrappers that replace `fs` and omit symbol properties must forward internal Source Sync routing explicitly. After creating a wrapper, call `forwardWorkspaceFacade(base, wrapped)` from `@vite-hub/workspace/runtime`. This preserves durable sync metadata and enclosing Source guards without exposing internal setters or passing capabilities to the wrapper's public `setMeta` method. Public metadata writes still reject reserved keys.

Learn more at [vitehub.dev](https://vitehub.dev).

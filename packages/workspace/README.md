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

## User reference

See the docs for Workspace guides, Store drivers, retained history, CLI sync, and host setup:

- [Get started](https://vitehub.dev/docs/workspace/get-started) and [Configure](https://vitehub.dev/docs/workspace/configure) (`defineWorkspace()`, [Source Binding options](https://vitehub.dev/docs/workspace/configure#source-binding-options), and [contributing Workspace Definitions](https://vitehub.dev/docs/workspace/configure#contribute-workspace-definitions-from-a-package))
- [Server API](https://vitehub.dev/docs/workspace/server-api) (`useWorkspace()`, `refresh: false`, `isWorkspaceName()`, `workspace.fs`, `workspace.tools`, [retained folder history](https://vitehub.dev/docs/workspace/server-api#retained-folder-history), [local folder pull/push](https://vitehub.dev/docs/workspace/server-api#work-on-a-ref-in-a-local-folder), [derived files](https://vitehub.dev/docs/workspace/server-api#derived-files), [plugins](https://vitehub.dev/docs/workspace/server-api#add-plugins-to-a-workspace), and [sessions](https://vitehub.dev/docs/workspace/server-api#use-sessions-and-shell))
- [Stores](https://vitehub.dev/docs/workspace/stores) ([Local path locks](https://vitehub.dev/docs/workspace/stores#local-path-locks), [Git checkout roots](https://vitehub.dev/docs/workspace/stores#git-checkout-roots), Vercel Blob, [Blob + Database](https://vitehub.dev/docs/workspace/stores#blob-database-store), and [GitHub Store](https://vitehub.dev/docs/workspace/stores#github-store))
- [Hosts](https://vitehub.dev/docs/workspace/hosts) ([Provider output](https://vitehub.dev/docs/workspace/hosts#provider-output), [Blob + Database history](https://vitehub.dev/docs/workspace/hosts#blob-database-history), and [Cloudflare Artifacts](https://vitehub.dev/docs/workspace/hosts#cloudflare-artifacts))
- [Limits and errors](https://vitehub.dev/docs/workspace/limits-and-errors) ([Local filesystem access](https://vitehub.dev/docs/workspace/limits-and-errors#local-filesystem-access) and [Local Store recovery](https://vitehub.dev/docs/workspace/limits-and-errors#recover-a-local-store-after-a-crash))
- [Read Workspace history during development](https://vitehub.dev/docs/cli/primitives#read-workspace-history-during-development) (`vitehub workspace history`, `refs`, and `get`)

## Contributor contracts

### HTTP file handler

`defineWorkspaceFileHandler()` and `readWorkspaceFileResponse()` from `@vite-hub/workspace/server` return Fetchable routes (`{ fetch(request) }`). The URL suffix after `base` is percent-decoded (`/api/data/my%20file.json` serves `my file.json`); invalid percent-encoding returns a `400` JSON Response, and missing or disallowed paths return `404` JSON. When Nitro has a non-root `baseURL`, pass the same `baseURL` to the handler so the full prefix matches the start of the request path (for example `{ baseURL: "/api/data/", base: "/api/data/" }` serves `a.json` at `/api/data/api/data/a.json`). See [Public imports](https://vitehub.dev/docs/workspace/server-api#public-imports).

### Local Store and Source lifecycle

Local Store metadata reads use the persisted state. Metadata writes serialize their read and atomic replacement across Store instances that share the same root, so updates to different keys do not overwrite each other. A failed read or write can be retried on the same Store instance.

Workspace resolves a Source revision once before preparation and materialization. `materializeSources()` reports that generic revision in each Source status, and every key and item read in the lifecycle observes the same identity. Workspace search remains literal or regular-expression filesystem search over the visible tree; use Comark Content through `@vite-hub/content` for parsed-document navigation, query, cache, and ranked full-text search.

Startup and build Source cleanup track ownership by Workspace name and preserve files without a recorded Workspace owner, including files from legacy snapshots. Shared paths still contain the most recent write.

Source Sync and runtime Source materialization change files only inside the mount of the Source that they process. A Source with an empty mount owns the Workspace root. Source Sync with `stale: "remove"` removes only stale paths inside the current mount. If you move a Source mount, the files in the old mount stay. When mounts for the same Source key share an output path, sync retains their claims separately. Each mount can update the file, and every claim tracks the digest of the latest Source write to that shared path. Stale cleanup removes the file only after the other mounts release their claims and its content still matches that digest. Releasing a claim preserves this digest without adopting current file content, including user edits that restore an older Source version.

`metadata.source` is reserved for internal Source materialization. Public Workspace writes and write validators cannot assign this ownership marker. Write validators and `write:before` hooks can change the write path. ViteHub checks the final path again, so a changed path cannot write into a Source mount or a Source-backed file. Explicit loaders write through `ctx.store`; when multiple build Sources share a mount, these writes must preserve the input item's `metadata.source` or set it to the owning Source key for derived output within that Source's mount. Ambiguous writes fail before storing the file.

File metadata must be a JSON-safe plain object containing only plain objects, dense arrays, strings, booleans, null, and finite numbers except negative zero. Omit optional properties instead of assigning `undefined`. Bigints, cycles, class instances, accessors, symbols, and functions are rejected. Workspace writes validate this contract before provider dispatch; direct local and memory Store writes also validate before changing file content. This keeps accepted metadata values consistent after a local Store restart.

Writable facade wrappers that replace `fs` and omit symbol properties must forward internal Source Sync routing explicitly. After creating a wrapper, call `forwardWorkspaceFacade(base, wrapped)` from `@vite-hub/workspace/runtime`. This preserves durable sync metadata and enclosing Source guards without exposing internal setters or passing capabilities to the wrapper's public `setMeta` method. Public metadata writes still reject reserved keys.

### Sandbox sessions

Workspace definitions are runtime-free. Workspace materializes files into a [`@vite-hub/sandbox`](../sandbox/README.md) session and owns diff, commit, and rollback; Sandbox owns execution and the host lifecycle.

GitHub-backed Workspaces pin the branch head before a hosted Session starts and materialize a full-tree Session from one revision archive. Repeated Sessions reuse that immutable archive while the revision is unchanged; scoped Sessions and stores without revision archives use the normal Workspace file API. A hosted Session exposes that initial retained revision as `session.revision` when its Store provides one. Stores with retained history but no revision materializer, such as Blob Database, expose the retained head only when its file manifest matches the files copied to the host. Draft changes or unavailable history leave the revision unset and do not prevent the Session from opening.

Basic Sessions started without a host also honor `writeBack: false`. Their private overlay remains writable, while `diff()` and `commit()` are unavailable.

Built-in coding Agent Drivers use Workspace Sessions to materialize the selected Workspace Scope into their provider working directory. Workspace owns source materialization and write-mode sync through Workspace rules; the Agent Package owns provider execution and lifecycle events.

### Vite integration and internal hooks

`@vite-hub/workspace/vite` exports `hubWorkspace()`, the plugin that `vitehub({ workspace })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

The GitHub Store talks to GitHub through `@vite-hub/forge`, an optional peer. A Store chosen only at runtime without it fails on the first request with `INTERNAL_FORGE_NOT_INSTALLED`. The GitHub Store caches commit answers in memory and, when `registerWorkspaceKV()` is called (Content calls it with ViteHub KV), in KV for 7 days.

Built on [`@vite-hub/source`](../source/README.md) and [isomorphic-git](https://isomorphic-git.org/). Shell-backed Workspace tools load `@vite-hub/shell` only when the shell tool executes.

Learn more at [vitehub.dev](https://vitehub.dev).

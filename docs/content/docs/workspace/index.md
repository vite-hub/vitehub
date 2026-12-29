---
title: Workspace
layout: landing
landingTemplate: v2
navigation.title: Overview
description: One folder of files for your server and AI Agents, with rules for each path and a record of every change.
seo.title: AI agent workspace with path rules and diffs
navigation.order: 1
icon: i-lucide-folder-git-2
---

::product-hero{install="vitehub add workspace" headline="Give routes and Agents files with write rules." tagline="Define file trees in `server/workspaces` with `defineWorkspace()` and read or edit via `useWorkspace()` from `vite-hub/workspace`."}
  :landing-demo{name="workspace"}
::

## How it works

::how-it-works
### [Set the rules](/docs/workspace/configure#workspace-definition-options)

The Source fills `docs/`. The rule stops writes there, not reads.

```ts [server/workspaces/docs.ts] {6} fragment
export default defineWorkspace({
  sources: {
    docs: glob({ cwd: 'docs', include: '**/*.md' }),
  },
  rules: {
    'docs/**': { write: false },
  },
})
```

| Path | Read | Write |
| --- | --- | --- |
| `docs/intro.md` | Yes | `WORKSPACE_SOURCE_READ_ONLY` |
| `drafts/hello.md` | Yes | Yes |

### [Write a draft](/docs/workspace/server-api#runtime-facade)

The draft stays in the Workspace. Your project folder does not change.

```ts [server/api/drafts.post.ts] {2} fragment
const docs = useWorkspace('docs', { mode: 'write' })
const [writeError] = await docs.fs.writeFile('drafts/hello.md', '# Hello')
if (writeError) throw writeError
const [diffError, changes] = await docs.diff()
if (diffError) throw diffError
return changes
```

| Changed path | Change | Type | Size |
| --- | --- | --- | --- |
| `drafts` | `added` | `directory` | |
| `drafts/hello.md` | `added` | `file` | 7 bytes |
::

## Use it when

| You need | Use |
| --- | --- |
| Writable file trees with path rules, diffs, and history | Workspace |
| Read-only files or paged GET routes | [Source](/docs/source) |
| Binary uploads and large objects by key | [Blob](/docs/blob) |

## Hosts

::support-matrix{rows="workspace"}
::

[Compare Workspace hosts](/docs/workspace/hosts).

## Limits

- Cloudflare defaults to Memory. Production Vercel defaults to Memory only if neither `BLOB_STORE_ID` nor `BLOB_READ_WRITE_TOKEN` is set at build time.
- Retained history `list()` accepts limits from 1 to 100. GitHub Store caches `history.head()` for 5 seconds.
- Local Stores reject symlinks. Use `recoverLocalWorkspaceLocks()` for crash lock markers the Store cannot reclaim automatically.

See [Limits and errors](/docs/workspace/limits-and-errors).

## Next

- [Build your first Workspace](/docs/workspace/get-started)
- [Read the server API](/docs/workspace/server-api)

::agent-only
Use Workspace for writable file-tree state, mounted Sources, path rules, snapshots, diffs, retained history, and Agent shell sessions.

Enable Workspace with `vitehub add workspace`. Define named Workspaces in `server/workspaces/<name>.ts` using `defineWorkspace()` from `vite-hub/workspace`, and open them with `useWorkspace(name)` or `useWorkspace(name, { mode: 'write' })`. Mounted Sources stay read-only (`WORKSPACE_SOURCE_READ_ONLY`); path rules restrict writes and media types, not reads.

Pick a durable Store explicitly for production. Cloudflare defaults to Memory (`WORKSPACE_STORE_IN_WORKER_MEMORY`). Production Vercel defaults to Memory only if neither `BLOB_STORE_ID` nor `BLOB_READ_WRITE_TOKEN` is set at build time, and the build prints the same notice. Retained history (`history.commit()`, refs, revisions) requires the Blob + Database Store or the GitHub Store; neither prunes committed revisions.

Prove read, scoped write, denied write on a Source path, `diff()`, and restart or provider persistence.
::

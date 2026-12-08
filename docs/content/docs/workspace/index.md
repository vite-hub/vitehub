---
title: Workspace
layout: landing
navigation.title: Overview
description: One folder of files for your server and AI Agents, with rules for each path and a record of every change.
seo.title: AI agent workspace with path rules and diffs
navigation.order: 1
icon: i-lucide-folder-git-2
---

::product-hero{headline="Give routes and Agents files with write rules." tagline="Define a folder (Workspace) in `server/workspaces`. Mount Sources, restrict writes by path, and read `diff()`." hosts="Node, Docker, Cloudflare, Vercel"}
  :landing-demo{name="workspace"}
::

::code-tree
```ts [server/workspaces/docs.ts]
import { defineWorkspace, glob } from 'vite-hub/workspace'

// This file defines the docs Workspace.
export default defineWorkspace({
  sources: {
    // Markdown from your docs folder
    docs: glob({ cwd: 'docs', include: '**/*.md' }),
  },
  rules: {
    // Your files stay read-only
    'docs/**': { write: false },
  },
})
```

```ts [server/workspaces/handbook.ts]
import { defineWorkspace, github } from 'vite-hub/workspace'

// Files from a GitHub repository.
// Private repositories read GITHUB_TOKEN.
export default defineWorkspace({
  sources: {
    handbook: github({
      repo: 'acme/handbook',
      ref: 'main',
    }),
  },
})
```

```ts [server/api/docs.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useWorkspace } from 'vite-hub/workspace'

// List every Markdown file
export default defineEventHandler(async () => {
  const docs = useWorkspace('docs')
  const [error, files] = await docs.fs.glob('**/*.md')
  if (error) throw error
  return files
})
```

```ts [server/api/drafts.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useWorkspace } from 'vite-hub/workspace'

// Write a draft, return the change
export default defineEventHandler(async () => {
  const docs = useWorkspace('docs', { mode: 'write' })

  const [writeError] = await docs.fs.writeFile('drafts/hello.md', '# Hello')
  if (writeError) throw writeError
  const [diffError, changes] = await docs.diff()
  if (diffError) throw diffError
  return changes
})
```

```md [docs/intro.md]
# Welcome

This file is in your project.
The Workspace shows it under docs/intro.md.
```
::

## Pick it when

Pick Workspace for writable file trees with rules and diffs. Pick Source for read-only files, or Blob for large uploads.

::product-features
  :::product-feature-item{title="Mount read-only Sources" icon="i-lucide-folder-input" to="/docs/workspace/configure#source-binding-options"}
  Mount project folders or GitHub repos. Original files and Source paths stay read-only.
  :::

  :::product-feature-item{title="Enforce write rules" icon="i-lucide-lock" to="/docs/workspace/configure#workspace-definition-options"}
  `useWorkspace()` exposes `readFile()`, `glob()`, and write-mode `writeFile()`. Each returns `[error, data]`. Path rules restrict writes and media types, not reads.
  :::

  :::product-feature-item{title="Inspect diffs and history" icon="i-lucide-history" to="/docs/workspace/server-api#retained-folder-history"}
  `diff()` lists changes and `snapshot()` saves versions. Retained history needs Blob + Database or GitHub.
  :::

  :::product-feature-item{title="Pick a durable Store" icon="i-lucide-server" to="/docs/workspace/configure#store-drivers"}
  Dev uses disk. Cloudflare defaults to memory. Vercel uses memory without build-time Blob env vars. Pick a durable Store.
  :::
::

## Next

- [Create your first Workspace](/docs/workspace/get-started)
- [Read the Workspace server API](/docs/workspace/server-api)
- [Compare Workspace hosts](/docs/workspace/hosts)

::agent-only
Use Workspace for persistent file-tree state, Sources, access rules, snapshots, diffs, and sessions. A Workspace is the boundary for file authority and write-back.

Set the root, store driver, mode, and write rules explicitly. Mount only the Sources an invocation needs. A mounted Source is context and does not imply write access.

Prove read, scoped write, diff, and restart or provider recovery. Inspect snapshots and generated Workspace state before relying on persistence.
::

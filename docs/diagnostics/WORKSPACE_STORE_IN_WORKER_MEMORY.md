---
description: "Fix WORKSPACE_STORE_IN_WORKER_MEMORY in ViteHub. A Cloudflare or Vercel build keeps Workspace files in memory, and they are lost when the instance stops."
seo.title: "WORKSPACE_STORE_IN_WORKER_MEMORY: Workspace files in memory"
---

A production build prints `WORKSPACE_STORE_IN_WORKER_MEMORY`. This is a notice, not an error, and the build continues. At least one Workspace uses the default Memory Store. The Store keeps the files that the app writes in the memory of one server instance. The files are lost when the instance stops, and other instances do not see them. Sources still read from the bundle.

## Why it happens

A Workspace without a `store`, or with a `store` that has no `driver` and no `root`, uses the default Store of the host:

- On Cloudflare, the default is Memory. The files stay in the memory of the Worker isolate.
- On Vercel, the default is Vercel Blob when the build has `BLOB_STORE_ID` or `BLOB_READ_WRITE_TOKEN`. Without these variables, the default is Memory, and the files stay in the memory of the Vercel Function instance.

A Vercel build with one of the Blob variables does not print the notice.

## Fix it

Select a durable Store in `vitehub()`, or in the Workspace Definition:

- On Cloudflare, set `workspace: { store: { driver: "cloudflare" } }` to keep the files in [Cloudflare Artifacts](/docs/workspace/hosts#cloudflare-artifacts).
- On Vercel, connect a Vercel Blob store to the project, so that the build gets `BLOB_STORE_ID`. Or set `workspace: { store: { driver: "vercel" } }`.
- On both hosts, you can use `{ driver: "github" }`.

To keep the Memory Store on purpose, set `store: { driver: "memory" }`. The build then does not print this notice.

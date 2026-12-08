import { ViteHubError, type ViteHubErrorShape } from "@vite-hub/runtime"

import type { WorkspaceErrorCode } from "@vite-hub/workspace"
import { isWorkspaceName, registerWorkspacePlugin, useWorkspace } from "@vite-hub/workspace"
import { createBlobDatabaseWorkspaceStore, workspaceHistorySchema } from "@vite-hub/workspace/blob-database"
import type { BlobStorage } from "@vite-hub/blob"
import type { DatabaseDefinition, RuntimeDrizzleDatabase } from "@vite-hub/database"

declare const blob: BlobStorage
declare const database: RuntimeDrizzleDatabase<typeof workspaceHistorySchema>
declare const definition: DatabaseDefinition<typeof workspaceHistorySchema>
declare const project: string
if (isWorkspaceName(project)) {
  useWorkspace(project)
  useWorkspace(project, { mode: "write" })
}
else {
  project.toUpperCase()
}
const store = createBlobDatabaseWorkspaceStore({ blob, database: () => database, workspace: "published-types" })
createBlobDatabaseWorkspaceStore({ blob, database, workspace: "published-types" })
// @ts-expect-error A Database Definition is not a Drizzle database. Pass `() => useDatabase(name).db`.
createBlobDatabaseWorkspaceStore({ blob, database: definition, workspace: "published-types" })
const workspace = useWorkspace("published-types", { mode: "write", definition: { name: "published-types", store } })
const [commitError, revision] = await workspace.history.commit({ ifHead: null, files: { "a.txt": "text" } })
if (commitError) throw commitError
const [openError, version] = await workspace.history.open(revision.id)
if (openError) throw openError
await version.readFile("a.txt") satisfies import("@vite-hub/workspace").WorkspaceResult<string>
await version.readFile("a.txt", { encoding: "binary" }) satisfies import("@vite-hub/workspace").WorkspaceResult<Uint8Array>
useWorkspace("published-types").history.head() satisfies Promise<import("@vite-hub/workspace").WorkspaceResult<import("@vite-hub/workspace").WorkspaceRevision | null>>
// @ts-expect-error Read mode cannot publish a revision.
useWorkspace("published-types").history.commit({ ifHead: null, files: {} })
// @ts-expect-error A revision view cannot change historical bytes.
version.writeFile("a.txt", "changed")
// @ts-expect-error Publication requires an expected head.
workspace.history.commit({ files: {} })
const [, draft] = await workspace.history.commit({ ref: "draft", ifHead: null, changes: { put: { "posts/a.md": { content: "---\n---\n", metadata: { title: "A" } } }, delete: ["old.md"] } })
draft?.ref satisfies string | undefined
await workspace.history.head({ ref: "draft" }) satisfies import("@vite-hub/workspace").WorkspaceResult<import("@vite-hub/workspace").WorkspaceRevision | null>
await workspace.history.refs() satisfies import("@vite-hub/workspace").WorkspaceResult<import("@vite-hub/workspace").WorkspaceHistoryRef[]>
// @ts-expect-error A commit takes either a complete file set or changes.
workspace.history.commit({ ifHead: null, files: {}, changes: {} })

registerWorkspacePlugin("published-types", { id: "content", hooks: { "write:validate": () => {} } }) satisfies () => void

const missing = new ViteHubError<"WORKSPACE_NOT_FOUND", { name: string }>(
  "WORKSPACE_NOT_FOUND",
  "Workspace is not registered.",
  { details: { name: "documents" } },
)
missing.code satisfies WorkspaceErrorCode
missing.toJSON() satisfies ViteHubErrorShape<"WORKSPACE_NOT_FOUND", { name: string }>

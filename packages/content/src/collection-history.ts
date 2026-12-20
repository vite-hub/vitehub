import { AsyncLocalStorage } from "node:async_hooks"
import { ViteHubError } from "@vite-hub/runtime"
import { isWorkspaceConflict, openWorkspaceFiles, registerWorkspaceKV } from "@vite-hub/workspace/internal/files"

import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { contentKV } from "./kv.ts"

import type { WorkspaceRetainedHistory } from "@vite-hub/workspace/internal/files"
import type { ContentCollectionsOptions } from "./collections-types.ts"

export function createCollectionHistory(options: ContentCollectionsOptions, isDocumentPath: (path: string) => boolean): () => Promise<WorkspaceRetainedHistory> {
  const workspaceName = options.workspace
  const seeding = options.seed && new AsyncLocalStorage<WorkspaceRetainedHistory>()
  let historyPromise: Promise<WorkspaceRetainedHistory> | undefined

  return function history(): Promise<WorkspaceRetainedHistory> {
    const fromHook = seeding?.getStore()
    if (fromHook) return Promise.resolve(fromHook)
    if (historyPromise) return historyPromise
    historyPromise = (async () => {
      registerWorkspaceKV(contentKV())
      // SAFETY: Content accepts any Workspace name; the registry rejects unknown names when the facade resolves.
      const workspace = openWorkspaceFiles(workspaceName as never, { mode: "write", ...(options.tenant === undefined ? {} : { partition: options.tenant }) })
      const capabilities = await workspace.capabilities().catch((error: unknown) => {
        if (options.defaultStore && error instanceof ViteHubError && error.code === "WORKSPACE_NOT_FOUND" && error.message.includes("is not registered")) {
          throw contentErrorDiagnostics.CONTENT_COLLECTIONS_WORKSPACE_MISSING({ workspace: workspaceName })
        }
        throw error
      })
      if (!capabilities.retainedHistory) {
        throw contentErrorDiagnostics.CONTENT_R0007({
          message: `[vitehub] Content collections need retained history, but Workspace ${JSON.stringify(workspaceName)} has none. Use the Blob + Database Store for this Workspace.`,
        })
      }
      if (seeding) await seeding.run(workspace.history, () => seedPublished(workspace.history, options, isDocumentPath))
      return workspace.history
    })()
    historyPromise.catch(() => {
      historyPromise = undefined
    })
    return historyPromise
  }
}

async function seedPublished(retained: WorkspaceRetainedHistory, options: ContentCollectionsOptions, isDocumentPath: (path: string) => boolean): Promise<void> {
  const files = options.seed
  const started = async () => await retained.head({ ref: "published" }) || await retained.head({ ref: "draft" })
  if (!files || !Object.keys(files).length || await started()) return
  if (options.publish === "pr" || await retained.forksFrom?.("draft")) {
    throw contentErrorDiagnostics.CONTENT_SEED_INVALID({ problem: "Commit the initial files to the published branch of the repository." })
  }
  for (const [path, text] of Object.entries(files)) {
    if (!isDocumentPath(path) || typeof text !== "string") {
      throw contentErrorDiagnostics.CONTENT_SEED_INVALID({ problem: `Expected text for a collection path, received ${JSON.stringify(path)}.` })
    }
  }
  try {
    await retained.commit({
      ref: "published",
      ifHead: null,
      ifHeads: { draft: null },
      files,
      message: "Publish initial Content documents",
      metadata: { content: { action: "seed" } },
    })
  }
  catch (error) {
    if (!isWorkspaceConflict(error) || !await started()) throw error
  }
}

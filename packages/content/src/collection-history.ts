import { AsyncLocalStorage } from "node:async_hooks"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { ViteHubError } from "@vite-hub/runtime"
import { isWorkspaceConflict, openWorkspaceFiles, registerWorkspaceKV } from "@vite-hub/workspace/internal/files"

import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { contentKV } from "./kv.ts"

import type { WorkspaceRetainedHistory, WorkspaceRevisionView } from "@vite-hub/workspace/internal/files"
import type { ContentCollectionsOptions } from "./collections-types.ts"

/**
 * The seed files that later deploys update: those of collections with `tenants: "override"`. A changed file reaches
 * `published`, and a file gone from the seed leaves it, while the newest published revision that touched its path is a
 * seed, so an editor's change or deletion stays. The draft takes the change where it still matches published. The draft
 * commits first, so a start that stops between the two commits finishes on the next one.
 */
export interface SeedUpdates {
  /** The folders that hold documents; `match` picks the seed files among them. */
  folders(): string[]
  match(path: string): boolean
  /** Runs the published commit as a publish, the only write that may delete a published document. */
  publishing<T>(commit: () => Promise<T>): Promise<T>
  updated(paths: string[]): Promise<unknown>
}

export function createCollectionHistory(options: ContentCollectionsOptions, isDocumentPath: (path: string) => boolean, updates: SeedUpdates): () => Promise<WorkspaceRetainedHistory> {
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
      if (seeding) await seeding.run(workspace.history, () => seedPublished(workspace.history, options, isDocumentPath, updates))
      return workspace.history
    })()
    historyPromise.catch(() => {
      historyPromise = undefined
    })
    return historyPromise
  }
}

async function seedPublished(retained: WorkspaceRetainedHistory, options: ContentCollectionsOptions, isDocumentPath: (path: string) => boolean, updates: SeedUpdates): Promise<void> {
  const files = options.seed
  const started = async () => await retained.head({ ref: "published" }) || await retained.head({ ref: "draft" })
  if (!files) return
  if (await started()) return await updateSeed(retained, files, updates)
  if (!Object.keys(files).length) return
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

const sha256HexPattern = /^[0-9a-f]{64}$/
const textEncoder = new TextEncoder()

async function seedDigest(retained: WorkspaceRetainedHistory, text: string): Promise<string> {
  const bytes = textEncoder.encode(text)
  if (retained.digest) return await retained.digest(bytes)
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes)
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("")
}

async function updateSeed(retained: WorkspaceRetainedHistory, files: Readonly<Record<string, string>>, updates: SeedUpdates): Promise<void> {
  const digests = new Map<string, string>()
  for (let attempt = 1; ; attempt++) {
    const [published, draft] = await Promise.all([retained.head({ ref: "published" }), retained.head({ ref: "draft" })])
    if (!published) return
    const [view, draftView] = await Promise.all([retained.open(published.id), draft && retained.open(draft.id)])
    const put: Record<string, string> = {}
    const drafted: Record<string, string> = {}
    const removed: string[] = []
    const undrafted: string[] = []
    const listed = (await Promise.all(updates.folders().map(folder => view.list(folder, { recursive: true })))).flat()
    const publishedDigests = new Map<string, string | undefined>()
    const gone: string[] = []
    for (const entry of listed) {
      if (entry.type !== "file") continue
      publishedDigests.set(entry.path, entry.digest)
      if (updates.match(entry.path) && !Object.hasOwn(files, entry.path)) gone.push(entry.path)
    }
    const candidates: Array<readonly [string, string | null]> = []
    for (const [path, text] of Object.entries(files)) {
      if (!updates.match(path)) continue
      const existingDigest = publishedDigests.get(path)
      if (existingDigest !== undefined && (retained.digest !== undefined || sha256HexPattern.test(existingDigest))) {
        let expected = digests.get(path)
        if (expected === undefined) {
          expected = await seedDigest(retained, text)
          digests.set(path, expected)
        }
        if (existingDigest === expected) continue
      }
      candidates.push([path, text] as const)
    }
    for (const path of new Set(gone)) {
      candidates.push([path, null] as const)
    }
    if (!candidates.length) return
    const preloadPaths: string[] = []
    for (const [path] of candidates) {
      if (publishedDigests.has(path)) preloadPaths.push(path)
    }
    if (preloadPaths.length) await view.preload?.(preloadPaths)
    const changes = await mapWithLimit(candidates, 8, async ([path, text]) => {
      const current = await textAt(view, path)
      if (current === text) return undefined
      const [last] = (await retained.list({ ref: "published", path, limit: 1 })).revisions
      if (last && Reflect.get(Object(last.metadata?.content), "action") !== "seed") return undefined
      const unchanged = Boolean(draftView && await textAt(draftView, path) === current)
      return { path, text, unchanged }
    })
    for (const change of changes) {
      if (!change) continue
      if (change.text === null) {
        removed.push(change.path)
        if (change.unchanged) undrafted.push(change.path)
      }
      else {
        put[change.path] = change.text
        if (change.unchanged) drafted[change.path] = change.text
      }
    }
    if (!Object.keys(put).length && !removed.length) return
    const message = "Update Content documents from seed"
    try {
      if (draft && (Object.keys(drafted).length || undrafted.length)) await retained.commit({ ref: "draft", ifHead: draft.id, changes: { put: drafted, delete: undrafted }, message, metadata: { content: { action: "seed" }, lease: "override" } })
      await updates.publishing(() => retained.commit({ ref: "published", ifHead: published.id, changes: { put, delete: removed }, message, metadata: { content: { action: "seed" } } }))
    }
    catch (error) {
      if (!isWorkspaceConflict(error) || attempt >= 8) throw error
      continue
    }
    await updates.updated([...Object.keys(put), ...removed])
    return
  }
}

async function textAt(view: WorkspaceRevisionView, path: string): Promise<string | null> {
  return await view.readFile(path).catch((error: unknown) => {
    if (error instanceof ViteHubError && error.code === "WORKSPACE_NOT_FOUND") return null
    throw error
  })
}

export async function* publishedHistory(retained: WorkspaceRetainedHistory, path?: string) {
  let cursor: string | undefined
  do {
    const page = await retained.list({ ref: "published", path, cursor, limit: 100 })
    yield* page.revisions
    cursor = page.cursor
  } while (cursor)
}

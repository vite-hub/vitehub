import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { redactInspectionText } from "@vite-hub/internal/inspect"

import { workspaceConflict, type WorkspaceErrorCode } from "../core/errors.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"

import { normalizeHistoryPath } from "../core/history.ts"
import { contentToBytes } from "../core/path.ts"
import { openWorkspaceFiles } from "../core/use.ts"
import { readDerivedFrom, staleDerivedFiles } from "../lineage.ts"
import { workspaceHistoryDefaultLimit } from "../results.ts"

import type { OperationRunContext } from "@vite-hub/internal/operations"
import type { InferDiagnosticCodes } from "nostics"
import type { WorkspaceEntry, WorkspaceHistoryFileInput, WorkspaceHistoryReader, WorkspaceRevision, WorkspaceRevisionView } from "../core/types.ts"
import type {
  WorkspaceChangedFile,
  WorkspaceChanges,
  WorkspaceCommitResult,
  WorkspaceHistoryContent,
  WorkspaceHistoryDetails,
  WorkspaceHistoryFile,
  WorkspaceHistoryList,
  WorkspaceHistoryRefs,
  WorkspaceHistoryRevision,
  WorkspaceStaleList,
} from "../results.ts"

type WorkspaceCode = InferDiagnosticCodes<typeof workspaceErrorDiagnostics> | WorkspaceErrorCode

const invalidRequestCodes: ReadonlySet<string> = new Set<WorkspaceCode>(["WORKSPACE_HISTORY_INVALID", "WORKSPACE_PATH_INVALID", "WORKSPACE_R0070", "WORKSPACE_R0071"])

function withStatus<TError extends Error>(error: TError, status: number, message = error.message): TError {
  return Object.defineProperties(error, {
    status: { configurable: true, enumerable: false, value: status, writable: true },
    statusMessage: { configurable: true, enumerable: false, value: redactInspectionText(message), writable: true },
  })
}

const operationStatus: Readonly<Record<string, number>> = {
  WORKSPACE_CONFLICT: 409,
  WORKSPACE_FORBIDDEN: 403,
  WORKSPACE_HISTORY_INVALID: 400,
  WORKSPACE_NOT_FOUND: 404,
  WORKSPACE_SOURCE_READ_ONLY: 403,
} satisfies Partial<Record<WorkspaceCode, number>>

function errorCode(error: unknown): string | undefined {
  const code: unknown = Object(error) === error ? Reflect.get(Object(error), "code") : undefined
  return typeof code === "string" ? code : undefined
}

function authorName(author: unknown): string | undefined {
  if (typeof author === "string") return author || undefined
  if (Object(author) !== author) return undefined
  for (const key of ["name", "email", "id"]) {
    const value: unknown = Reflect.get(Object(author), key)
    if (typeof value === "string" && value) return value
  }
}

function describeRevision(revision: WorkspaceRevision): WorkspaceHistoryRevision {
  const author = authorName(revision.metadata?.author)
  const result: WorkspaceHistoryRevision = { ...revision }
  if (author) result.author = author
  return result
}

function describeFile(entry: WorkspaceEntry): WorkspaceHistoryFile {
  const result: WorkspaceHistoryFile = {
    path: entry.path,
  }
  if (entry.size !== undefined) result.size = entry.size
  if (entry.mediaType !== undefined) result.mediaType = entry.mediaType
  if (entry.digest !== undefined) result.digest = entry.digest
  return result
}

const historyReadConcurrency = 16
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

function encodeContent(bytes: Uint8Array): Pick<WorkspaceHistoryContent, "content" | "encoding"> {
  try {
    return { content: utf8Decoder.decode(bytes), encoding: "utf8" }
  }
  catch {
    let binary = ""
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
    return { content: btoa(binary), encoding: "base64" }
  }
}

async function listHistory(workspace: string, history: WorkspaceHistoryReader, request: WorkspaceHistoryInput): Promise<WorkspaceHistoryList> {
  const limit = request.limit ?? workspaceHistoryDefaultLimit
  if (request.ref !== undefined) {
    const page = await history.list({ cursor: request.cursor, limit, ref: request.ref })
    return {
      workspace,
      ref: request.ref,
      revisions: page.revisions.map(describeRevision),
      cursor: page.cursor,
      more: Boolean(page.cursor),
    }
  }
  const pages = await Promise.all((await history.refs()).map(async ref => await history.list({ limit, ref: ref.name })))
  const revisions = pages.flatMap(page => page.revisions).map(describeRevision)
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
  return { workspace, revisions: revisions.slice(0, limit), more: revisions.length > limit || pages.some(page => page.cursor) }
}

async function showRevision(workspace: string, history: WorkspaceHistoryReader, request: WorkspaceShowInput): Promise<WorkspaceHistoryDetails> {
  const ref = (await history.refs()).find(entry => entry.name === request.target)
  let view
  try {
    view = await history.open(ref ? ref.head.id : request.target)
  }
  catch (error) {
    if (errorCode(error) !== "WORKSPACE_NOT_FOUND") throw error
    throw workspaceErrorDiagnostics.WORKSPACE_NOT_FOUND({ id: request.target, problem: "target", workspace, cause: error })
  }
  const revision = describeRevision(view.revision)
  if (request.path === undefined) {
    const files = (await view.list("", { recursive: true })).filter(entry => entry.type === "file").map(describeFile)
    return { workspace, revision, files }
  }
  let stat
  try {
    stat = await view.stat(request.path)
  }
  catch (error) {
    if (errorCode(error) !== "WORKSPACE_NOT_FOUND") throw error
    throw workspaceErrorDiagnostics.WORKSPACE_NOT_FOUND({ id: revision.id, path: request.path, problem: "path", workspace, cause: error })
  }
  if (stat.type === "directory") {
    const files = (await view.list(stat.path, { recursive: true })).filter(entry => entry.type === "file").map(describeFile)
    return { workspace, revision, path: stat.path, files }
  }
  const bytes = await view.readFile(stat.path, { encoding: "binary" })
  return { workspace, revision, path: stat.path, file: { ...describeFile(stat), ...encodeContent(bytes) } }
}

/** The input of `workspace.history`. */
export interface WorkspaceHistoryInput {
  cursor?: string
  limit?: number
  ref?: string
  workspace: string
}

/** The input of `workspace.show`. */
export interface WorkspaceShowInput {
  path?: string
  target: string
  workspace: string
}

/** The input of `workspace.changes`. */
export interface WorkspaceChangesInput {
  /** Leave out the content of the files, for a check that only counts them. */
  content?: boolean
  ref?: string
  /** The revision that the caller has. Null or missing: every file of the head. */
  since?: string | null
  workspace: string
}

/** The input of `workspace.commit`. */
export interface WorkspaceCommitInput {
  delete?: string[]
  ifHead: string | null
  message?: string
  put?: Record<string, { content: string, encoding: "base64" | "utf8" }>
  ref?: string
  workspace: string
  /**
   * `override`: write files that someone else holds an edit lease on. The revision records `lease: "override"` in its
   * metadata, and the plugin that keeps the leases, such as Content, lets the write through. An Agent or an MCP client
   * may pass it only when the developer allowed it with `operations({ overrideLeases: true })`.
   */
  lease?: "override"
}

function decodeContent(file: { content: string, encoding: "base64" | "utf8" }): string | Uint8Array {
  if (file.encoding === "utf8") return file.content
  return Uint8Array.from(atob(file.content), character => character.charCodeAt(0))
}

async function filesOf(view: WorkspaceRevisionView): Promise<Map<string, WorkspaceEntry>> {
  const files = new Map<string, WorkspaceEntry>()
  for (const entry of await view.list("", { recursive: true })) if (entry.type === "file") files.set(entry.path, entry)
  return files
}

async function readContent(view: WorkspaceRevisionView, path: string): Promise<Pick<WorkspaceHistoryContent, "content" | "encoding">> {
  return encodeContent(await view.readFile(path, { encoding: "binary" }))
}

async function openOrMissing(history: WorkspaceHistoryReader, id: string): Promise<WorkspaceRevisionView> {
  try {
    return await history.open(id)
  }
  catch (error) {
    if (errorCode(error) !== "WORKSPACE_NOT_FOUND") throw error
    throw workspaceErrorDiagnostics.WORKSPACE_NOT_FOUND({ id, problem: "revision", workspace: "", cause: error })
  }
}

async function listChanges(workspace: string, history: WorkspaceHistoryReader, request: WorkspaceChangesInput): Promise<WorkspaceChanges> {
  const ref = request.ref ?? "main"
  const head = await history.head({ ref })
  const result: WorkspaceChanges = { workspace, ref, head: head ? describeRevision(head) : null, files: [] }
  const since = request.since ?? null
  if (head?.id === since) return result
  const headView = head ? await history.open(head.id) : undefined
  const baseView = since === null ? undefined : await openOrMissing(history, since)
  const [headFiles, baseFiles] = await Promise.all([
    headView ? filesOf(headView) : Promise.resolve(new Map<string, WorkspaceEntry>()),
    baseView ? filesOf(baseView) : Promise.resolve(new Map<string, WorkspaceEntry>()),
  ])
  const withContent = request.content !== false
  const candidates: string[] = []
  const headPreload: string[] = []
  const basePreload: string[] = []
  for (const path of [...new Set([...headFiles.keys(), ...baseFiles.keys()])].sort()) {
    const now = headFiles.get(path)
    const before = baseFiles.get(path)
    if (now && before && now.digest !== undefined && before.digest !== undefined) {
      if (now.digest === before.digest) continue
      candidates.push(path)
      if (withContent) {
        headPreload.push(path)
        basePreload.push(path)
      }
      continue
    }
    candidates.push(path)
    if (now && before) {
      headPreload.push(path)
      basePreload.push(path)
    }
    else if (withContent && now) headPreload.push(path)
    else if (withContent && before) basePreload.push(path)
  }
  await Promise.all([
    headView && headPreload.length ? headView.preload?.(headPreload) : undefined,
    baseView && basePreload.length ? baseView.preload?.(basePreload) : undefined,
  ])
  const changed = await mapWithLimit(candidates, historyReadConcurrency, async (path): Promise<WorkspaceChangedFile | undefined> => {
    const now = headFiles.get(path)
    const before = baseFiles.get(path)
    if (now && before && (now.digest === undefined || before.digest === undefined)) {
      const [baseBytes, headBytes] = await Promise.all([
        baseView!.readFile(path, { encoding: "binary" }),
        headView!.readFile(path, { encoding: "binary" }),
      ])
      if (baseBytes.length === headBytes.length && baseBytes.every((byte, index) => byte === headBytes[index])) return undefined
      const file: WorkspaceChangedFile = { path }
      if (withContent) {
        file.head = encodeContent(headBytes)
        file.base = encodeContent(baseBytes)
      }
      return file
    }
    const file: WorkspaceChangedFile = { path, ...(now ? {} : { deleted: true }) }
    if (withContent) {
      const [headContent, baseContent] = await Promise.all([
        now ? readContent(headView!, path) : undefined,
        before ? readContent(baseView!, path) : undefined,
      ])
      if (headContent) file.head = headContent
      if (baseContent) file.base = baseContent
    }
    return file
  })
  for (const file of changed) if (file) result.files.push(file)
  return result
}

function replacement(content: string | Uint8Array, before: WorkspaceEntry | undefined): WorkspaceHistoryFileInput {
  const file: WorkspaceHistoryFileInput = { content }
  if (before?.mediaType) file.mediaType = before.mediaType
  if (before?.metadata) file.metadata = Object.fromEntries(Object.entries(before.metadata).filter(([key]) => key !== "source"))
  return file
}

function callerMetadata(context: OperationRunContext): Record<string, unknown> {
  const author = Object.fromEntries(["id", "name", "email"].flatMap((key) => {
    const value = context.app.user?.[key]
    return typeof value === "string" && value ? [[key, value]] : []
  }))
  return {
    source: context.app.surface ?? context.caller,
    ...(Object.keys(author).length ? { author } : {}),
    ...(context.app.actor?.id ? { agent: { actor: context.app.actor.id } } : {}),
  }
}

function modelSurface(context: OperationRunContext): boolean {
  return context.caller === "agent" || context.caller === "mcp"
}

async function commitChanges(workspace: string, request: WorkspaceCommitInput, context: OperationRunContext): Promise<WorkspaceCommitResult> {
  const remove = request.delete ?? []
  if (!Object.keys(request.put ?? {}).length && !remove.length) throw workspaceErrorDiagnostics.WORKSPACE_HISTORY_INVALID({ problem: "empty-commit" })
  if (request.lease === "override" && modelSurface(context) && !context.app.overrideLeases) {
    throw workspaceErrorDiagnostics.WORKSPACE_FORBIDDEN()
  }
  const { history } = openWorkspaceFiles(workspace, { mode: "write" })
  const ref = request.ref ?? "main"
  const forkRef = request.ifHead === null ? await history.forksFrom?.(ref) : undefined
  const startFrom = forkRef ? (await history.head({ ref: forkRef }))?.id : undefined
  const baseId = request.ifHead ?? startFrom
  const base = baseId ? await filesOf(await openOrMissing(history, baseId)) : new Map<string, WorkspaceEntry>()
  const put = Object.fromEntries(Object.entries(request.put ?? {}).map(([path, file]) => [path, replacement(decodeContent(file), base.get(normalizeHistoryPath(path)))]))
  try {
    const revision = await history.commit({
      ref,
      ifHead: request.ifHead,
      ...(startFrom ? { startFrom } : {}),
      ...(forkRef ? { ifHeads: { [forkRef]: startFrom ?? null } } : {}),
      changes: { put, delete: remove },
      message: request.message ?? `Push ${Object.keys(put).length + remove.length} files`,
      metadata: { ...callerMetadata(context), ...(request.lease === "override" ? { lease: "override" } : {}) },
    })
    const putEntries = Object.entries(put)
    const normalized: NonNullable<WorkspaceCommitResult["normalized"]> = {}
    if (putEntries.length) {
      const view = await history.open(revision.id)
      const normalizedPaths = putEntries.map(([path]) => normalizeHistoryPath(path))
      await view.preload?.(normalizedPaths)
      const checked = await mapWithLimit(putEntries, historyReadConcurrency, async ([path, file], index) => {
        const submitted = encodeContent(contentToBytes(file.content))
        const committed = await readContent(view, normalizedPaths[index]!)
        return committed.content !== submitted.content || committed.encoding !== submitted.encoding
          ? [path, committed] as const
          : undefined
      })
      for (const entry of checked) if (entry) normalized[entry[0]] = entry[1]
    }
    return { workspace, revision: describeRevision(revision), ...(Object.keys(normalized).length ? { normalized } : {}) }
  }
  catch (error) {
    if (errorCode(error) !== "WORKSPACE_CONFLICT") throw error
    throw workspaceConflict(`Ref "${request.ref ?? "main"}" of Workspace "${workspace}" moved after revision ${request.ifHead ?? "(none)"}. Pull, then push again.`, { cause: error })
  }
}

const derivedExtensions = /\.(?:json|markdown|md|mdx|ya?ml)$/i

async function listStale(workspace: string, history: WorkspaceHistoryReader, ref: string): Promise<WorkspaceStaleList> {
  const head = await history.head({ ref })
  if (!head) return { workspace, ref, head: null, stale: [] }
  const view = await history.open(head.id)
  const paths = new Set((await view.list("", { recursive: true })).filter(entry => entry.type === "file").map(entry => entry.path))
  const files = new Map<string, Uint8Array>()
  const candidatePaths = [...paths].filter(path => derivedExtensions.test(path))
  if (candidatePaths.length) {
    await view.preload?.(candidatePaths)
    const contents = await mapWithLimit(candidatePaths, historyReadConcurrency, async path => await view.readFile(path, { encoding: "binary" }))
    for (let index = 0; index < candidatePaths.length; index++) files.set(candidatePaths[index]!, contents[index]!)
  }
  let toInspect: Array<readonly [string, Uint8Array]> = [...files.entries()]
  while (toInspect.length) {
    const missingSources: string[] = []
    const queued = new Set<string>()
    for (const [path, bytes] of toInspect) {
      const source = readDerivedFrom(path, bytes)?.path
      if (source && !files.has(source) && paths.has(source) && !queued.has(source)) {
        queued.add(source)
        missingSources.push(source)
      }
    }
    if (!missingSources.length) break
    await view.preload?.(missingSources)
    const contents = await mapWithLimit(missingSources, historyReadConcurrency, async path => await view.readFile(path, { encoding: "binary" }))
    toInspect = []
    for (let index = 0; index < missingSources.length; index++) {
      const source = missingSources[index]!
      const bytes = contents[index]!
      files.set(source, bytes)
      toInspect.push([source, bytes] as const)
    }
  }
  return { workspace, ref, head: head.id, stale: staleDerivedFiles(files) }
}

/** The derived files on a ref whose source changed or is gone since they were made. */
export async function runWorkspaceStale(input: { ref?: string, workspace: string }): Promise<WorkspaceStaleList> {
  try {
    return await listStale(input.workspace, openWorkspaceFiles(input.workspace).history, input.ref ?? "main")
  }
  catch (error) {
    throw describeFailure(input.workspace, error)
  }
}

/** Lists the files that changed on a ref since a revision, with their content, for `vitehub pull`. */
export async function runWorkspaceChanges(input: WorkspaceChangesInput): Promise<WorkspaceChanges> {
  try {
    return await listChanges(input.workspace, openWorkspaceFiles(input.workspace).history, input)
  }
  catch (error) {
    throw describeFailure(input.workspace, error)
  }
}

/** Commits files to a ref when its head is still `ifHead`, for `vitehub push`. Write rules and validators run. */
export async function runWorkspaceCommit(input: WorkspaceCommitInput, context: OperationRunContext): Promise<WorkspaceCommitResult> {
  try {
    return await commitChanges(input.workspace, input, context)
  }
  catch (error) {
    throw describeFailure(input.workspace, error)
  }
}

/** Reads the retained history of one registered Workspace. It never writes. */
export async function runWorkspaceOperation(operation: "history", input: WorkspaceHistoryInput): Promise<WorkspaceHistoryList>
export async function runWorkspaceOperation(operation: "refs", input: { workspace: string }): Promise<WorkspaceHistoryRefs>
export async function runWorkspaceOperation(operation: "show", input: WorkspaceShowInput): Promise<WorkspaceHistoryDetails>
export async function runWorkspaceOperation(operation: "history" | "refs" | "show", input: WorkspaceHistoryInput | WorkspaceShowInput): Promise<WorkspaceHistoryDetails | WorkspaceHistoryList | WorkspaceHistoryRefs> {
  try {
    if (operation === "history" && "cursor" in input && input.cursor !== undefined && input.ref === undefined) {
      throw workspaceErrorDiagnostics.WORKSPACE_HISTORY_INVALID({ problem: "cursor-ref" })
    }
    const { history } = openWorkspaceFiles(input.workspace)
    if (operation === "refs") {
      const refs = await history.refs()
      return { workspace: input.workspace, refs: refs.map(ref => ({ name: ref.name, head: describeRevision(ref.head) })) }
    }
    if (operation === "history") return await listHistory(input.workspace, history, input as WorkspaceHistoryInput)
    return await showRevision(input.workspace, history, input as WorkspaceShowInput)
  }
  catch (error) {
    throw describeFailure(input.workspace, error)
  }
}

function describeFailure(workspace: string, error: unknown): Error {
  const code = errorCode(error)
  if (!(error instanceof Error) || !code) return withStatus(workspaceErrorDiagnostics.WORKSPACE_HISTORY_FAILED({ workspace, cause: error }), 500, error instanceof Error ? error.message : String(error))
  if (code === "WORKSPACE_OPERATION_UNSUPPORTED") {
    return withStatus(error, 409, `Workspace "${workspace}" has no retained history because its Store does not keep revisions. Use the Blob + Database Store, createBlobDatabaseWorkspaceStore() from @vite-hub/workspace/blob-database, to keep refs and revisions.`)
  }
  if (code === "WORKSPACE_NOT_FOUND" && error.message.includes(`Workspace "${workspace}" is not registered.`)) {
    return withStatus(workspaceErrorDiagnostics.WORKSPACE_NOT_FOUND({ problem: "workspace", workspace, cause: error }), 404)
  }
  const own: unknown = Reflect.get(error, "status")
  if (typeof own === "number" && own >= 400 && own < 500) return withStatus(error, own)
  const status = operationStatus[code] ?? (invalidRequestCodes.has(code) ? 400 : 500)
  return withStatus(error, status)
}

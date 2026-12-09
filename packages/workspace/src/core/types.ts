import type {
  FileSourceOptions as SourcePackageFileSourceOptions,
  GitHubSourceOptions as SourcePackageGitHubSourceOptions,
  GlobSourceOptions as SourcePackageGlobSourceOptions,
  Source as SourcePackageSource,
  SourceContext as SourcePackageSourceContext,
  SourceRevision,
} from "@vite-hub/source"
import type { McpResourcesSourceOptions as SourcePackageMcpResourcesSourceOptions } from "@vite-hub/source/mcp"
import type { ExecutionAuthority } from "@vite-hub/runtime"
import type { replaceStorePath, WorkspaceReplacement } from "../storage/replacement.ts"

export type WorkspaceContent = string | Uint8Array
export type WorkspaceContentStream = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>

export interface ReadFileOptions {
  encoding?: "utf8" | "binary"
}

export type ReadFileResult<TOptions extends ReadFileOptions | undefined = undefined> =
  TOptions extends { encoding: "binary" } ? Uint8Array : string

export interface WriteFileOptions {
  ifDigest?: string | null
  mediaType?: string
  /** JSON-safe file attributes. Undefined properties, cycles, class instances, and non-finite numbers are rejected before provider dispatch. */
  metadata?: Record<string, unknown>
  preservePath?: boolean
}

export type WorkspaceSessionWriteFileOptions = Omit<WriteFileOptions, "ifDigest" | "preservePath">

export interface ListOptions {
  exclude?: string[]
  recursive?: boolean
}

export interface GlobOptions {
  /** Workspace-relative directory to match patterns within. Result paths remain relative to the Workspace root. */
  cwd?: string
}

export interface WorkspaceSearchQuery {
  pattern: string
  cwd?: string
  paths?: string[]
  regex?: boolean
  caseSensitive?: boolean
  limit?: number
}

export interface WorkspaceSearchHit {
  path: string
  line: number
  column: number
  text: string
}

export interface MkdirOptions {
  recursive?: boolean
}

export interface RmOptions {
  recursive?: boolean
  force?: boolean
  /** Remove only when the current file digest matches. */
  ifDigest?: string | null
}

export type WorkspaceWriteOperation = "writeFile" | "mkdir" | "rm"

export type WorkspaceWriteMode = boolean | "create" | "update" | "delete"

export interface WorkspaceWriteInput {
  workspace: string
  operation: WorkspaceWriteOperation
  path: string
  /** The history ref of a history commit, such as `draft`. Undefined for writes to the working tree. */
  ref?: string
  content?: WorkspaceContent
  mediaType?: string
  metadata?: Record<string, unknown>
  previous?: WorkspaceStat
  rule?: ResolvedWorkspaceRule
  /** The history commit that the write is part of. Undefined for writes to the working tree. */
  commit?: WorkspaceWriteCommit
}

/** What a hook knows of the history commit that a write is part of. It is read-only. */
export interface WorkspaceWriteCommit {
  readonly message?: string
  /**
   * The revision metadata that the caller passed to `history.commit()`. A plugin can read the intent of the caller from
   * it. For example, `vitehub push --override-lease` records `lease: "override"`.
   */
  readonly metadata: Readonly<Record<string, unknown>>
  /** Every path that the commit adds, changes, or deletes, in sorted order. A hook can check all of them and name every problem in one error. */
  readonly paths: readonly string[]
}

export type WorkspaceWriteValidatorResult = boolean | void | WorkspaceWriteInput

export type WorkspaceWriteValidator =
  (input: WorkspaceWriteInput) => WorkspaceWriteValidatorResult | Promise<WorkspaceWriteValidatorResult>

/**
 * Limits writes to the paths that match the rule pattern. Every matching rule applies, from the least to the most
 * specific. A more specific rule replaces a field only when it sets that field, and the validators of every matching
 * rule run. Rules do not limit reads.
 */
export interface WorkspaceRule {
  commit?: boolean | string
  write?: WorkspaceWriteMode
  maxBytes?: number | `${number}kb` | `${number}mb`
  mediaType?: string | string[]
  validate?: WorkspaceWriteValidator | WorkspaceWriteValidator[]
}

export type WorkspaceRules = Record<string, WorkspaceRule>

export interface ResolvedWorkspaceRule extends Omit<WorkspaceRule, "maxBytes" | "validate"> {
  maxBytes?: number
  pattern: string
  validate: WorkspaceWriteValidator[]
}

export interface WorkspaceHookContext extends WorkspaceWriteInput {}

export interface WorkspaceHooks {
  "write:before"?: WorkspaceWriteHook | WorkspaceWriteHook[]
  "write:validate"?: WorkspaceWriteHook | WorkspaceWriteHook[]
  "write:after"?: WorkspaceWriteHook | WorkspaceWriteHook[]
  "write:error"?: WorkspaceWriteErrorHook | WorkspaceWriteErrorHook[]
}

export type WorkspaceWriteHook = (ctx: WorkspaceHookContext) => void | Promise<void>
export type WorkspaceWriteErrorHook = (ctx: WorkspaceHookContext & { error: unknown }) => void | Promise<void>

export interface WorkspacePlugin {
  id: string
  rules?: WorkspaceRules
  hooks?: WorkspaceHooks
}

/** The person that a snapshot or a history commit records as its author. */
export interface WorkspaceAuthor {
  name: string
  email: string
}

export interface SnapshotOptions {
  name?: string
  /**
   * Who made the change, such as the signed-in user. The GitHub and Cloudflare Artifacts Stores write it as the Git
   * commit author. Stores with retained history keep it as `metadata.author` of the revision.
   */
  author?: WorkspaceAuthor
}

export interface DiffOptions {
  from?: WorkspaceSnapshot
}

export type WorkspaceSourceSelection = "all" | readonly string[]

export type WorkspaceSyncResultDetails = "counts" | "paths"

export interface WorkspaceSyncSnapshotOptions extends SnapshotOptions {
  message?: string
}

export interface WorkspaceSyncOptions {
  details?: WorkspaceSyncResultDetails
  publishPartial?: boolean
  snapshot?: boolean | WorkspaceSyncSnapshotOptions
  sources: WorkspaceSourceSelection
}

export interface WorkspaceSessionOptions {
  signal?: AbortSignal
  attach?: boolean
  /**
   * Set when the caller owns `target` and deletes it after `close()`.
   * A hosted Session then leaves the target as it is on close and on failed setup.
   * It does not restore the Workspace tree or excluded paths there. Commits are unchanged.
   */
  disposableTarget?: boolean
  host?: WorkspaceSessionHost
  materializeSources?: false
  onProgress?: (event: WorkspacePrepareSessionProgressEvent) => void | Promise<void>
  paths?: readonly string[]
  /** Host directory of the Session. Defaults to `host.workspaceTarget`, then `/workspace`. */
  target?: string
  writeBack?: false | {
    exclude?: readonly string[]
  }
}

export interface WorkspaceSessionHostFileEntry {
  executable?: boolean
  path: string
  size?: number
  type: "directory" | "file" | "symlink"
}

export interface WorkspaceSessionHostFiles {
  exists(path: string, options?: { signal?: AbortSignal }): Promise<boolean>
  list(path: string, options?: { exclude?: readonly string[], recursive?: boolean, signal?: AbortSignal }): Promise<readonly WorkspaceSessionHostFileEntry[]>
  mkdir(path: string, options?: { recursive?: boolean, signal?: AbortSignal }): Promise<void>
  readFile(path: string, options?: { signal?: AbortSignal }): Promise<Uint8Array | null>
  rm(path: string, options?: { recursive?: boolean, signal?: AbortSignal }): Promise<void>
  writeFile(path: string, content: Uint8Array, options?: { signal?: AbortSignal }): Promise<void>
}

export interface WorkspaceSessionHost {
  /** Maximum compressed archive bytes accepted by `fs.writeFile`, after allowing for transport overhead. Omit to copy files individually. */
  readonly archiveMaxBytes?: number
  readonly executionAuthority: ExecutionAuthority
  readonly inspectionConcurrency?: number
  /** Absolute default target that a Workspace Session may empty and populate. */
  readonly workspaceTarget?: string
  /** Maximum independent workspace files copied into this host concurrently. Defaults to 1. */
  readonly materializationConcurrency?: number
  detachAbortSignal?(): void
  fs: WorkspaceSessionHostFiles
  exec(
    command: string,
    args?: readonly string[],
    options?: {
    cwd?: string
    env?: Readonly<Record<string, string>>
    signal?: AbortSignal
    timeout?: number
    },
  ): Promise<{ code: number, stderr: string, stdout: string }>
}

export interface ExecOptions {
  signal?: AbortSignal
  cwd?: string
  env?: Record<string, string>
  timeout?: number
}

export interface ExecResult {
  command: string
  args: string[]
  exitCode: number
  stdout: string
  stderr: string
}

export interface WorkspaceSession {
  readonly executionAuthority: ExecutionAuthority
  /** Retained revision used to materialize this Session, when the Store provides one. */
  readonly revision?: string
  readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: string, options?: TOptions): Promise<ReadFileResult<TOptions>>
  writeFile(path: string, content: WorkspaceContent, options?: WorkspaceSessionWriteFileOptions): Promise<void>
  mkdir(path: string, options?: MkdirOptions): Promise<void>
  rm(path: string, options?: RmOptions): Promise<void>
  list(path?: string, options?: ListOptions): Promise<WorkspaceEntry[]>
  glob(pattern: string | string[], options?: GlobOptions): Promise<WorkspaceEntry[]>
  search(query: WorkspaceSearchQuery): Promise<WorkspaceSearchHit[]>
  diff(options?: { signal?: AbortSignal }): Promise<WorkspaceDiff>
  commit(options?: { signal?: AbortSignal, message?: string }): Promise<void>
  exec(command: string, args?: string[], options?: ExecOptions): Promise<ExecResult>
  tools?: {
    aiSdk?(): Promise<Record<string, unknown>>
  }
  close(options?: { signal?: AbortSignal }): Promise<void>
}

declare global {
  interface ViteHubWorkspaceNameMap {}
  interface ViteHubWorkspaceAssetMap {}
  interface ViteHubWorkspaceSourceResolutionContextMap {}
  interface ViteHubWorkspaceScopeNameMap {}
}

export interface WorkspaceNameMap extends ViteHubWorkspaceNameMap {}
export interface WorkspaceSourceResolutionContextMap extends ViteHubWorkspaceSourceResolutionContextMap {}

export type WorkspaceName = [keyof ViteHubWorkspaceNameMap] extends [never] ? string : Extract<keyof ViteHubWorkspaceNameMap, string>
declare const validatedWorkspaceName: unique symbol
/** A name checked against the runtime Workspace registry by `isWorkspaceName()`. */
export type ValidatedWorkspaceName = string & { readonly [validatedWorkspaceName]: true }
export type WorkspaceLookupName = WorkspaceName | ValidatedWorkspaceName
export type WorkspaceScopeName = [keyof ViteHubWorkspaceScopeNameMap] extends [never] ? string : Extract<keyof ViteHubWorkspaceScopeNameMap, string>

export type WorkspaceAssetPath<Name extends WorkspaceLookupName = WorkspaceName> =
  Name extends keyof ViteHubWorkspaceAssetMap
    ? Extract<ViteHubWorkspaceAssetMap[Name], string>
    : string

export interface WorkspaceAssets<TKey extends string = string> {
  readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: TKey, options?: TOptions): Promise<ReadFileResult<TOptions>>
  stat(path: TKey): Promise<WorkspaceStat>
  exists(path: TKey): Promise<boolean>
  list(path?: TKey | (string & {}) | "", options?: ListOptions): Promise<WorkspaceEntry[]>
  glob(pattern: TKey | (string & {}) | Array<TKey | (string & {})>, options?: GlobOptions): Promise<WorkspaceEntry[]>
  search(query: WorkspaceSearchQuery): Promise<WorkspaceSearchHit[]>
  materializeSources?(options?: WorkspaceMaterializeSourcesOptions): Promise<WorkspaceMaterializeSourcesResult>
}

export type WorkspaceAssetsRegistry = Record<string, WorkspaceAssets>

export interface WorkspaceFile {
  path: string
  content: WorkspaceContent
  mediaType?: string
  /** JSON-safe file attributes: plain objects, dense arrays, strings, booleans, null, and finite numbers except negative zero. `source` is reserved for a string Source name. */
  metadata?: Record<string, unknown>
}

export interface WorkspaceStreamFile {
  path: string
  content: WorkspaceContentStream
  mediaType?: string
  /** JSON-safe file attributes: plain objects, dense arrays, strings, booleans, null, and finite numbers except negative zero. `source` is reserved for a string Source name. */
  metadata?: Record<string, unknown>
}

export interface WorkspaceEntry {
  path: string
  type: "file" | "directory"
  size?: number
  mtime?: number
  mediaType?: string
  metadata?: Record<string, unknown>
  digest?: string
}

export interface WorkspaceStat extends WorkspaceEntry {
  /** Opaque stored-file version. Must change on modification or recreation, even when bytes are unchanged. */
  revision?: string
  type: "file" | "directory"
}

export interface WorkspaceSnapshot {
  id: string
  name?: string
  createdAt: string
  entries: Record<string, {
    type: "file" | "directory"
    digest?: string
    metadata?: Record<string, unknown>
    size?: number
  }>
}

export interface WorkspaceRevision {
  id: string
  /** The history ref this revision was committed to. */
  ref: string
  parentId: string | null
  createdAt: string
  message?: string
  metadata?: Record<string, unknown>
  /**
   * How many files the revision has, and their total size. The GitHub Store leaves both out of `list()` and `head()`,
   * because counting needs one more request per commit. `open(id)` reports them.
   */
  files?: number
  bytes?: number
}

export interface WorkspaceHistoryRefOptions {
  /** Named history line inside the Workspace. Defaults to `main`. */
  ref?: string
}

/** File content with optional stored attributes. Plain content infers the media type from the path. */
export interface WorkspaceHistoryFileInput {
  content: WorkspaceContent
  mediaType?: string
  metadata?: Record<string, unknown>
}

export type WorkspaceHistoryFile = WorkspaceContent | WorkspaceHistoryFileInput

export interface WorkspaceHistoryChanges {
  /** Files to add or replace on top of the ref head. */
  put?: Record<string, WorkspaceHistoryFile>
  /** Files to remove from the ref head. Each path must exist in the head. */
  delete?: string[]
}

export interface WorkspaceHistoryCommitBase extends WorkspaceHistoryRefOptions {
  /** The expected head of `ref`. Use null for the first revision on the ref. */
  ifHead: string | null
  /** Expected heads of other refs that must remain unchanged for the commit. */
  ifHeads?: Record<string, string | null>
  /** Observe a rejection of this commit's own `ifHead` condition. The commit still throws the error. */
  onHeadConflict?: (error: unknown) => void
  /**
   * With `ifHead: null`, start the new ref from this revision instead of from the ref that `history.forksFrom(ref)`
   * names. Only Stores with `forksFrom` accept it. The caller has read the files of that revision.
   */
  startFrom?: string
  message?: string
  metadata?: Record<string, unknown>
}

export interface WorkspaceHistoryFilesCommitOptions extends WorkspaceHistoryCommitBase {
  /** The complete desired file set. Omitted paths are deleted. */
  files: Record<string, WorkspaceHistoryFile>
  changes?: never
}

export interface WorkspaceHistoryChangesCommitOptions extends WorkspaceHistoryCommitBase {
  /** A patch applied to the ref head. Unlisted paths keep their content. */
  changes: WorkspaceHistoryChanges
  files?: never
}

export type WorkspaceHistoryCommitOptions = WorkspaceHistoryFilesCommitOptions | WorkspaceHistoryChangesCommitOptions

/** Store commits receive normalized files after rules, validators, hooks, and Source grants pass. */
export type WorkspaceStoreHistoryCommitOptions = WorkspaceHistoryCommitBase & (
  | { files: Record<string, WorkspaceFile>, changes?: never }
  | { changes: { put?: Record<string, WorkspaceFile>, delete?: string[] }, files?: never }
)

export interface WorkspaceHistoryListOptions extends WorkspaceHistoryRefOptions {
  cursor?: string
  limit?: number
  /** Return revisions whose file manifest changed at this file or folder path. */
  path?: string
}

export interface WorkspaceHistoryListResult {
  revisions: WorkspaceRevision[]
  cursor?: string
}

export interface WorkspaceHistoryRef {
  name: string
  head: WorkspaceRevision
}

export interface WorkspaceRevisionView {
  readonly revision: WorkspaceRevision
  /** File digests, when provided, are the digests of the retained bytes: SHA-256, or the Git blob sha for the GitHub Store. Compute one with `history.digest`. */
  list(path?: string, options?: ListOptions): Promise<WorkspaceEntry[]>
  stat(path: string): Promise<WorkspaceStat>
  readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: string, options?: TOptions): Promise<ReadFileResult<TOptions>>
  /**
   * Read many files of the revision at once, so that `readFile()` of each path needs no request. The GitHub Store reads
   * them from one archive of the commit. Stores without it read each file on its own.
   */
  preload?(paths: readonly string[]): Promise<void>
  /**
   * The last revision that changed each path on the first-parent history, including deletions. A null value means
   * the path has no change. A missing key means the Store could not prove the answer. To resolve missing keys,
   * or when a Store does not implement this method, compare each revision's files with those of its first parent.
   */
  lastChanged?(paths: readonly string[]): Promise<ReadonlyMap<string, WorkspaceLastChange | null>>
}

/** The revision that last changed a path, as `WorkspaceRevisionView.lastChanged()` answers. */
export interface WorkspaceLastChange {
  /** The revision id: the commit sha for the GitHub Store. */
  id: string
  /** When the revision was made, as an ISO date: the commit's author date for the GitHub Store. */
  createdAt: string
}

/** An open pull request on a forge, for a Store whose refs are branches. */
export interface WorkspacePullRequest {
  number: number
  url: string
  title: string
  /** The ref of the branch that the pull request merges. */
  head: string
  /** The ref that it merges into. */
  base: string
  /** Common ancestor of the head and base, for comparing all changes in the pull request. */
  mergeBase?: string
}

export interface WorkspaceOpenPullRequestOptions {
  /** The ref to merge. */
  head: string
  /** The ref to merge into. */
  base: string
  title: string
  body?: string
  draft?: boolean
  /** Delete the head ref after GitHub definitively rejects the pull request. Unknown outcomes keep it for recovery. */
  deleteHeadOnFailure?: boolean
  /** Exclude overlapping open PRs across Store instances. Ambiguous requests retain their reservations until reconciled. */
  reservation?: { headPrefix: string, paths: string[] }
}

/** A file that both refs changed in different ways. Digests are the Store's (`history.digest`); null means deleted. */
export interface WorkspaceMergeConflict {
  /** The Workspace path. */
  path: string
  /** The digest on the ref that receives the merge. */
  ours: string | null
  /** The digest on the ref that is merged in. */
  theirs: string | null
  /** The digest at the merge base of both refs. Null when the file did not exist there. */
  base: string | null
}

/** What `onConflict` can use while it resolves conflicts. */
export interface WorkspaceMergeConflictContext {
  /** Reads the bytes of a digest that a conflict names. */
  read(digest: string): Promise<Uint8Array>
}

/** What `onConflict` decided. */
export interface WorkspaceMergeResolution {
  /** Metadata for the merge commit. It is added to `metadata`. */
  metadata?: Record<string, unknown>
  /**
   * Merged text of conflicting files, by Workspace path. The merge commit writes it instead of the receiving ref's
   * version. A path that is not one of the conflicts throws.
   */
  files?: Record<string, string>
}

export interface WorkspaceMergeOptions {
  /**
   * Called when the Store's own merge conflicts. With it, the Store merges everything else and calls this with the
   * files that both refs changed. Each file keeps the receiving ref's version unless the resolution gives its merged
   * text. Without it, a conflict throws `WORKSPACE_CONFLICT`.
   */
  onConflict?(conflicts: WorkspaceMergeConflict[], context: WorkspaceMergeConflictContext): WorkspaceMergeResolution | Promise<WorkspaceMergeResolution>
  /** The ref to bring in. */
  from: string
  /** The ref that receives the merge. */
  into: string
  /** The message of the merge commit. */
  message?: string
  /** Revision metadata, kept like the metadata of a commit. */
  metadata?: Record<string, unknown>
}

export interface WorkspaceHistoryReader {
  /**
   * The open pull requests whose head ref starts with `headPrefix`, newest first, for a Store that has them. The GitHub
   * Store finds the branches with that prefix first, so it requires `headPrefix`.
   */
  pullRequests?(options?: { headPrefix?: string }): Promise<WorkspacePullRequest[]>
  /**
   * The digest of file bytes, as `WorkspaceEntry.digest` reports it for this Store: SHA-256 by default, the Git blob sha
   * for the GitHub Store. Compare digests only with this function.
   */
  digest?(bytes: Uint8Array): Promise<string>
  /**
   * The ref that a missing `ref` starts from when a commit creates it with `ifHead: null`, or undefined when the ref
   * starts empty. The GitHub Store starts `draft` from the head of `published`.
   */
  forksFrom?(ref: string): Promise<string | undefined>
  head(options?: WorkspaceHistoryRefOptions): Promise<WorkspaceRevision | null>
  list(options?: WorkspaceHistoryListOptions): Promise<WorkspaceHistoryListResult>
  /** Refs that have at least one revision, sorted by name. */
  refs(): Promise<WorkspaceHistoryRef[]>
  open(id: string): Promise<WorkspaceRevisionView>
  /** Unique uncompressed file bytes retained across committed revisions on every ref. */
  usage(): Promise<{ bytes: number, objects: number }>
}

/** Writes that only some Stores have. A Store without them leaves the members out. */
export interface WorkspaceHistoryExtensions {
  /** Merge `from` into `into` with a merge commit. Returns null when `into` already has everything in `from`. A merge that conflicts throws `WORKSPACE_CONFLICT`. */
  merge?(options: WorkspaceMergeOptions): Promise<WorkspaceRevision | null>
  /** Open a pull request from one ref into another. */
  openPullRequest?(options: WorkspaceOpenPullRequestOptions): Promise<WorkspacePullRequest>
  /**
   * Delete a ref. Returns false when it does not exist and no `ifHead` was supplied. Deleting `main` or the Store's
   * working ref throws `WORKSPACE_DEFAULT_REF_DELETE`.
   * Blob + Database also deletes the ref's revisions and file bytes not used by other revisions. GitHub only deletes
   * the branch; commits and their bytes may still be readable by SHA.
   */
  deleteRef?(options: WorkspaceHistoryDeleteRefOptions): Promise<boolean>
}

export interface WorkspaceHistoryDeleteRefOptions {
  /** The ref to delete, such as `run-42`. */
  ref: string
  /**
   * The expected head of `ref`. A mismatch throws `WORKSPACE_CONFLICT`. Blob + Database checks the head atomically
   * with ref deletion. GitHub checks the head before sending an unconditional branch deletion request.
   */
  ifHead?: string
}

export interface WorkspaceHistoryDiffOptions {
  /** The older revision id. Leave it out to list every file of `to` as added. */
  from?: string
  /** The newer revision id. Revisions can be on different refs. */
  to: string
}

export interface WorkspaceHistoryDiffOptions {
  /** The older revision id. Leave it out to list every file of `to` as added. */
  from?: string
  /** The newer revision id. Revisions can be on different refs. */
  to: string
}

export interface WorkspaceRetainedHistory extends WorkspaceHistoryReader, WorkspaceHistoryExtensions {
  commit(options: WorkspaceHistoryCommitOptions): Promise<WorkspaceRevision>
  /** The files that were added, modified, or removed from `from` to `to`, sorted by path. Changes to bytes or retained attributes count as modifications. */
  diff(options: WorkspaceHistoryDiffOptions): Promise<WorkspaceDiff>
}

/** Run the Workspace commit policy on a prepared merge before the Store advances its destination ref. */
export type WorkspaceMergeCommit = (
  options: WorkspaceStoreHistoryCommitOptions,
  apply: (checked: WorkspaceStoreHistoryCommitOptions) => Promise<WorkspaceRevision>,
) => Promise<WorkspaceRevision>

export interface WorkspaceStoreHistory extends WorkspaceHistoryReader, Omit<WorkspaceHistoryExtensions, "merge"> {
  merge?(options: WorkspaceMergeOptions, commit?: WorkspaceMergeCommit): Promise<WorkspaceRevision | null>
  commit(options: WorkspaceStoreHistoryCommitOptions): Promise<WorkspaceRevision>
}

export interface WorkspaceDiffEntry {
  path: string
  type: "added" | "modified" | "removed"
  before?: WorkspaceSnapshot["entries"][string] & { mediaType?: string }
  after?: WorkspaceSnapshot["entries"][string] & { mediaType?: string }
}

export interface WorkspaceDiff {
  from?: string
  to: string
  entries: WorkspaceDiffEntry[]
}

export interface WorkspaceAutoCommitPlan {
  message: string
  paths: string[]
}

export interface WorkspaceRebaseOptions {
  takeRemote?: string[]
}

export interface WorkspaceStore {
  readonly capabilities?: WorkspaceCapabilities
  [replaceStorePath]?(replacement: WorkspaceReplacement): Promise<void>
  history?: WorkspaceStoreHistory
  readFile(path: string): Promise<WorkspaceFile | undefined>
  writeFile(path: string, file: WorkspaceFile): Promise<void>
  writeFileConditional?(path: string, file: WorkspaceFile, ifDigest: string | null): Promise<void>
  writeFileStream?(path: string, file: WorkspaceStreamFile): Promise<WorkspaceStat & { digest: string }>
  /**
   * Creates new files without replacing existing paths, then sets the metadata keys. Call `onWrite` with each file's
   * path after it is created, so the Workspace can roll back those files if a later write fails. Startup Source
   * materialization uses this for new files. Without it, each file and key is written on its own.
   */
  writeFiles?(files: readonly WorkspaceFile[], meta?: Readonly<Record<string, unknown>>, onWrite?: (path: string) => void): Promise<void>
  list(prefix?: string, options?: ListOptions): Promise<WorkspaceEntry[]>
  glob(pattern: string | string[], options?: GlobOptions): Promise<WorkspaceEntry[]>
  stat(path: string): Promise<WorkspaceStat | undefined>
  mkdir(path: string, options?: MkdirOptions): Promise<void>
  rm(path: string, options?: RmOptions): Promise<void>
  removeEmptyDirectory?(path: string): Promise<void>
  snapshot(options?: SnapshotOptions): Promise<WorkspaceSnapshot>
  rebase?(options?: WorkspaceRebaseOptions): Promise<void>
  diff(options?: DiffOptions): Promise<WorkspaceDiff>
  /** Callers must not mutate the returned value. The local Store returns a frozen value; other Stores may return a copy. */
  getMeta?(key: string): Promise<unknown>
  setMeta?(key: string, value: unknown, capability?: symbol): Promise<void>
}

export interface SourceContextWorkspaceFiles {
  readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: string, options?: TOptions): Promise<ReadFileResult<TOptions>>
  stat(path: string): Promise<WorkspaceStat | undefined>
  exists(path: string): Promise<boolean>
}

export interface SourceContext extends SourcePackageSourceContext {
  mountPath?: string
  selectedWorkspaceScope?: WorkspaceSelectedScope
  workspace: string
  workspaceFiles?: SourceContextWorkspaceFiles
}

export type MaybePromise<T> = T | Promise<T>

export interface WorkspaceSourceResolutionContextValueReader<TContextMap extends object = WorkspaceSourceResolutionContextMap> {
  entries(): IterableIterator<[string, unknown]>
  get<K extends Extract<keyof TContextMap, string>>(id: K): TContextMap[K] | undefined
  get(id: string): unknown
  has(id: string): boolean
  toJSON?(): Record<string, unknown>
}

export interface WorkspaceSelectedScope<TScopeName extends string = string> {
  all: boolean
  name: TScopeName
  paths?: readonly string[]
  role?: string
  sources?: readonly string[]
}

export interface WorkspaceSourceResolutionInvocation<TContextMap extends object = WorkspaceSourceResolutionContextMap> {
  context: WorkspaceSourceResolutionContextValueReader<TContextMap>
  run?: {
    channelId?: string
    messageId?: string
    origin?: string
    runId?: string
    threadId?: string
  }
}

export type WorkspaceSourceResolutionContext<
  TContextMap extends object = WorkspaceSourceResolutionContextMap,
  TScopeName extends string = WorkspaceScopeName,
> = Partial<TContextMap> & {
  invocation: WorkspaceSourceResolutionInvocation<TContextMap>
  selectedWorkspaceScope?: WorkspaceSelectedScope<TScopeName>
  source: {
    key: string
    mountPath: string
  }
  workspace: Pick<WorkspaceDefinition, "name" | "rootDir" | "sourceRootDir">
}

export type WorkspaceSourceResolutionResult = WorkspaceSource | false | null | undefined
export type WorkspaceSourceResolver<
  TContextMap extends object = WorkspaceSourceResolutionContextMap,
  TScopeName extends string = WorkspaceScopeName,
> = (context: WorkspaceSourceResolutionContext<TContextMap, TScopeName>) => MaybePromise<WorkspaceSourceResolutionResult>

export type WorkspaceMaterializeMode = "build" | "startup" | "lazy" | "none"

export type WorkspaceValidateMode = false | "request"

export interface WorkspaceCacheOptions {
  maxAge?: number
}

export interface WorkspaceSourceMountOptions {
  path?: string
  materialize?: WorkspaceMaterializeMode
  cache?: false | WorkspaceCacheOptions
  validate?: WorkspaceValidateMode
}

export type WorkspaceSourceMount = string | WorkspaceSourceMountOptions

export interface WorkspaceSourceItem {
  key: string
  path?: string
  content?: WorkspaceContent
  contentStream?: WorkspaceContentStream
  data?: unknown
  mediaType?: string
  metadata?: Record<string, unknown>
}

export type WorkspaceInstructionBindingValue = string | number | boolean | null

export type WorkspaceInstructionBinding =
  | WorkspaceInstructionBindingValue
  | { path: string }

export type WorkspaceSourceRequestMethod = "GET" | "HEAD" | "POST"

export interface WorkspaceSourceRequestDescriptor {
  cache?: false | WorkspaceCacheOptions
  credentials?: {
    cookies?: string[] | "dynamic"
    headers?: string[] | "dynamic"
  }
  description?: string
  method: WorkspaceSourceRequestMethod
  request?: {
    body?: unknown
    bodySchema?: Record<string, unknown>
    query?: Record<string, unknown>
    querySchema?: Record<string, unknown>
  }
  responseType?: "json" | "text"
  sourceKey?: string
  url: string
  workspacePath?: string
}

export interface WorkspaceSourceRequestExecutionInput {
  body?: unknown
  /** Abort a controlled request when its owning Shell invocation ends. */
  signal?: AbortSignal
  method: WorkspaceSourceRequestMethod
  url: string
}

export interface WorkspaceSourceRequestExecutionResult {
  content: WorkspaceContent
  mediaType?: string
  metadata?: Record<string, unknown>
  status?: number
}

export type WorkspaceSourceRequestExecutor = (
  input: WorkspaceSourceRequestExecutionInput,
  context: SourceContext,
) => MaybePromise<WorkspaceSourceRequestExecutionResult>

export interface WorkspaceSource {
  /** `false` keeps the Skills in this Source out of a Provider Agent's skill roots. */
  skills?: false
  /** Stable provider name used for inspection and diagnostics. */
  name?: string
  /**
   * The key of the one item of a file Source. Without a mount path, the Workspace places that item at this path.
   * Other Sources mount under their binding key.
   */
  key?: string
  mount?: WorkspaceSourceMount
  materialize?: WorkspaceMaterializeMode
  cache?: false | WorkspaceCacheOptions
  validate?: WorkspaceValidateMode
  sync?: WorkspaceSourceSyncConfig
  probeKeys?: string[]
  fingerprint?: unknown
  resolve?: WorkspaceSourceResolver
  resolveRevision?(ctx: SourceContext): Promise<SourceRevision | undefined>
  prepare?(ctx: SourceContext): Promise<void>
  /**
   * The build calls it for a `lazy` or `startup` Source, which the app reads after deploy. It throws when the Source
   * cannot reach its data with the credentials of the build, so a revoked token fails the build and not the first read.
   */
  checkAccess?(ctx: SourceContext): Promise<void>
  getKeys(ctx: SourceContext): Promise<string[]>
  getItem(key: string, ctx: SourceContext): Promise<WorkspaceSourceItem>
  getItems?(ctx: SourceContext): Promise<WorkspaceSourceItem[]>
  getMeta?(key: string, ctx: SourceContext): Promise<Record<string, unknown> | undefined>
  /**
   * Returns a Source that holds only the items that match `include`, inside the items this Source holds.
   * GitHub Sources fetch only the matching paths.
   */
  subset?(include: readonly string[]): WorkspaceSource
}

export interface WorkspaceSourceSyncPolicy {
  concurrency?: "skip" | "queue"
  stale?: "keep" | "remove"
}

export type WorkspaceSourceSyncConfig = boolean | WorkspaceSourceSyncPolicy

export type WorkspaceSourceDefinition = WorkspaceSource | SourcePackageSource

type WorkspaceSourceBindingOptions = Pick<
  WorkspaceSource,
  "cache" | "materialize" | "mount" | "probeKeys" | "sync" | "validate"
>

export interface WorkspaceSourceBindingInput extends WorkspaceSourceBindingOptions {
  source: WorkspaceSourceInput
  /** `false` keeps the Skills in this Source out of a Provider Agent's skill roots. */
  skills?: false
}

export type WorkspaceCustomSourceInput = WorkspaceSourceDefinition & WorkspaceSourceBindingOptions

export type WorkspaceFileSourceInput<TKey extends string = string> =
  | TKey
  | (SourcePackageFileSourceOptions<TKey> & WorkspaceSourceBindingOptions)

export interface WorkspaceFetchSourceRequestOptions {
  body?: unknown
  headers?: Record<string, string>
  maxResponseBytes?: number
  method?: "GET" | "HEAD" | "POST"
  query?: Record<string, unknown>
  timeout?: number
}

export interface WorkspaceFetchSourceInput<TResponse = unknown, TOutput = TResponse> extends WorkspaceSourceBindingOptions {
  maxResponseBytes?: number
  method?: "GET" | "HEAD" | "POST"
  path?: string
  request?: WorkspaceFetchSourceRequestOptions | (() => WorkspaceFetchSourceRequestOptions | Promise<WorkspaceFetchSourceRequestOptions>)
  responseType?: "json" | "text"
  schema?: unknown
  transform?: (data: TResponse) => TOutput | Promise<TOutput>
  url: string | URL
}

export type WorkspaceGlobSourceInput = SourcePackageGlobSourceOptions & WorkspaceSourceBindingOptions

export type WorkspaceGitHubSourceInput =
  Omit<SourcePackageGitHubSourceOptions, "ignore">
  & { ignore?: false | string | readonly string[] }
  & WorkspaceSourceBindingOptions

export type WorkspaceMcpResourcesSourceInput<TKey extends string = string> =
  Omit<SourcePackageMcpResourcesSourceOptions<TKey>, "cache"> & WorkspaceSourceBindingOptions

export type WorkspaceSourceInput =
  | WorkspaceSourceBindingInput
  | WorkspaceCustomSourceInput
  | WorkspaceFileSourceInput
  | WorkspaceFetchSourceInput
  | WorkspaceGlobSourceInput
  | WorkspaceGitHubSourceInput
  | WorkspaceMcpResourcesSourceInput

export interface WorkspaceLoaderSource extends WorkspaceSource {
  key: string
}

export interface LoaderContext {
  signal?: AbortSignal
  workspace: string
  rootDir: string
  sourceRootDir?: string
  sources: WorkspaceLoaderSource[]
  store: WorkspaceStore
  parseData(input: { id: string, data: unknown, filePath?: string }): Promise<unknown>
  generateDigest(input: unknown): string
  logger: Logger
  watcher?: unknown
}

export interface WorkspaceLoader {
  name: string
  schema?: unknown
  load(ctx: LoaderContext): Promise<void>
}

export interface Logger {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

export interface LocalWorkspaceStoreOptions {
  /**
   * `"git"` hides `.git` and paths that Git ignores, such as dependencies and build output, from
   * listings, snapshots, and diffs. The root must be a Git checkout.
   */
  ignore?: "git"
  /**
   * Path lock scope. `"filesystem"` (default) coordinates every process that shares the root
   * through lock directories under `.vitehub/locks`. `"process"` keeps the same per-path read and
   * write locks in memory. Use it only when one process owns the root.
   */
  locks?: "filesystem" | "process"
  driver?: "local"
  root?: string
}

export interface MemoryWorkspaceStoreOptions {
  driver: "memory"
}

export interface CloudflareArtifactsWorkspaceStoreOptions {
  driver: "cloudflare"
  binding?: string
  namespace?: string
  repo?: string
  repoPrefix?: string
  branch?: string
}

export interface VercelBlobWorkspaceStoreOptions {
  driver: "vercel"
  token?: string
  /**
   * A namespace under `_vitehub/workspaces/`. For example, `handbook`
   * stores Workspace files under `_vitehub/workspaces/handbook/`.
   */
  prefix?: string
  access?: "private" | "public"
}

/**
 * Keeps files in a Blob store and history in a Database, with retained history on every host. Add
 * `workspaceHistorySchema` from `@vite-hub/workspace/blob-database` to the Database.
 */
export interface DatabaseWorkspaceStoreOptions {
  driver: "database"
  /** The Blob store name. Defaults to `"default"`. */
  blob?: string
  /** The Database name. Defaults to `"default"`. */
  database?: string
  /** A namespace under `_vitehub/workspace-history/`. */
  prefix?: string
}

export type GitHubWorkspaceOption = string | (() => string | undefined)

/**
 * Branch names for the history refs `published` and `draft`. A history call on `published` reads or writes
 * `refs.published`, and revisions on that branch report the ref `published`. A ref without an alias is its own branch name.
 */
export interface GitHubWorkspaceRefs {
  published?: string
  draft?: string
}

export interface GitHubWorkspaceStoreOptions {
  driver: "github"
  branch?: GitHubWorkspaceOption
  /**
   * An opaque value that the store target carries for consumers that keep their own rows next to the Workspace, such as a
   * Drizzle Database. The store does not use it.
   */
  database?: unknown
  refs?: GitHubWorkspaceRefs
  /** The repository, as `owner/name`. Defaults to `VITEHUB_WORKSPACE_GITHUB_REPOSITORY`. */
  repo?: GitHubWorkspaceOption
  /** The folder of the Workspace in the repository. An empty string is the repository root. Defaults to `.vitehub/workspaces/<workspace>`. */
  root?: GitHubWorkspaceOption
  token?: GitHubWorkspaceOption
}

export type WorkspaceStoreOptions =
  | LocalWorkspaceStoreOptions
  | MemoryWorkspaceStoreOptions
  | CloudflareArtifactsWorkspaceStoreOptions
  | VercelBlobWorkspaceStoreOptions
  | GitHubWorkspaceStoreOptions
  | DatabaseWorkspaceStoreOptions
  | WorkspaceStore

export interface WorkspaceDefinition {
  name: string
  commit?: boolean | string
  rootDir?: string
  sourceRootDir?: string
  store?: WorkspaceStoreOptions
  bindings?: Record<string, WorkspaceInstructionBinding>
  sources?: Record<string, WorkspaceSourceInput>
  loaders?: WorkspaceLoader[]
  plugins?: WorkspacePlugin[]
  rules?: WorkspaceRules
  hooks?: WorkspaceHooks
}

export type WorkspaceDefinitionInput = Omit<WorkspaceDefinition, "name"> & {
  name?: never
}

export interface WorkspaceOptions {
  root?: string
  projectRoot?: string
  assets?: boolean | string[]
  store?: WorkspaceStoreOptions
}

export interface ResolvedWorkspaceModuleOptions {
  root: string
  assets?: boolean | string[]
  store: Exclude<WorkspaceStoreOptions, WorkspaceStore>
}

/** What a Workspace Store can do. Each `false` flag has a reason in `vitehub inspect capabilities`. */
export type WorkspaceCapabilities = {
  /** The files stay after the process ends. */
  readonly persistent: boolean
  /** `history` keeps revisions that a later call can open. */
  readonly retainedHistory: boolean
  /** `writeFile()` can check the digest of the file that it replaces. */
  readonly conditionalWrites: boolean
  /** `history.deleteRef()` removes a ref. */
  readonly deleteRef: boolean
  /** `history.usage()` counts the bytes and objects that revisions keep. */
  readonly revisionStats: boolean
  /** A revision has a Git author that the Store gives to the commit. */
  readonly gitAuthor: boolean
}

export interface Workspace {
  name: string
  history: WorkspaceRetainedHistory
  capabilities(): Promise<WorkspaceCapabilities>
  readonly storeCapabilities?: WorkspaceCapabilities
  sync(options: WorkspaceSyncOptions): Promise<WorkspaceSourceSyncResult>
  materializeSources?(options?: WorkspaceMaterializeSourcesOptions): Promise<WorkspaceMaterializeSourcesResult>
  getMeta?(key: string): Promise<unknown>
  setMeta?(key: string, value: unknown, capability?: symbol): Promise<void>
  readFile<TOptions extends ReadFileOptions | undefined = undefined>(path: string, options?: TOptions): Promise<ReadFileResult<TOptions>>
  writeFile(path: string, content: WorkspaceContent, options?: WriteFileOptions): Promise<string>
  list(path?: string, options?: ListOptions): Promise<WorkspaceEntry[]>
  glob(pattern: string | string[], options?: GlobOptions): Promise<WorkspaceEntry[]>
  search(query: WorkspaceSearchQuery): Promise<WorkspaceSearchHit[]>
  stat(path: string): Promise<WorkspaceStat>
  exists(path: string): Promise<boolean>
  mkdir(path: string, options?: MkdirOptions): Promise<void>
  rm(path: string, options?: RmOptions): Promise<void>
  snapshot(options?: SnapshotOptions): Promise<WorkspaceSnapshot>
  rebase(options?: WorkspaceRebaseOptions): Promise<void>
  diff(options?: DiffOptions): Promise<WorkspaceDiff>
  startSession(options?: WorkspaceSessionOptions): Promise<WorkspaceSession>
}

export interface WorkspaceSourceSyncCounts {
  added: number
  removed: number
  unchanged: number
  updated: number
}

export interface WorkspaceSourceSyncPathResult {
  path: string
  sourcePath: string
  status: "added" | "removed" | "unchanged" | "updated"
}

export interface WorkspaceSourceSyncStatus {
  counts: WorkspaceSourceSyncCounts
  error?: string
  mountPath: string
  paths?: WorkspaceSourceSyncPathResult[]
  source: string
  status: "error" | "ready" | "skipped"
}

export interface WorkspaceSourceSyncResult {
  durationMs: number
  snapshot?: WorkspaceSnapshot
  sources: WorkspaceSourceSyncStatus[]
  status: "error" | "partial" | "ready" | "skipped"
}

export interface WorkspaceSourceMaterializationStatus {
  cacheStatus?: "bypassed" | "disabled" | "hit" | "miss"
  counts?: WorkspaceSourceMaterializationCounts
  durationMs?: number
  source: string
  mountPath: string
  paths?: WorkspaceSourceMaterializationPathResult[]
  provider?: string
  status: "lazy" | "updating" | "ready" | "error"
  revision?: SourceRevision
  materializedAt?: string
  files?: number
  bytes?: number
  error?: string
}

export interface WorkspaceSourceMaterializationCounts {
  added: number
  removed: number
  unchanged: number
  updated: number
}

export interface WorkspaceSourceMaterializationPathResult {
  path: string
  status: "added" | "removed" | "unchanged" | "updated"
}

export interface WorkspaceMaterializeSourcesProgressEvent {
  bytes?: number
  cacheStatus?: WorkspaceSourceMaterializationStatus["cacheStatus"]
  counts?: WorkspaceSourceMaterializationCounts
  directories?: number
  durationMs?: number
  error?: string
  files?: number
  mountPath: string
  path: string
  provider?: string
  revision?: SourceRevision
  source: string
  status: "started" | "updating" | "completed" | "failed"
}

export interface WorkspaceMaterializeSourcesOptions {
  signal?: AbortSignal
  details?: "paths"
  onProgress?: (event: WorkspaceMaterializeSourcesProgressEvent) => void | Promise<void>
  sources?: string[]
  path?: string
}

export interface WorkspacePrepareSessionProgressEvent {
  data?: Record<string, unknown>
  durationMs?: number
  error?: string
  id: string
  label: string
  status: "started" | "updating" | "completed" | "failed"
}

export interface WorkspaceMaterializeSourcesResult {
  bytes: number
  directories: number
  durationMs: number
  files: number
  path: string
  sources: WorkspaceSourceMaterializationStatus[]
}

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

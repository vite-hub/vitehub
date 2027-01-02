import type { ConsoleCallerUser } from "@vite-hub/internal/console-signature"
import type { ViteHubContext } from "@vite-hub/runtime"

import type { CommentWriter } from "./operations-core/actions.ts"
import type { CommentsDefinition, CommentsUser } from "./operations-core/define.ts"
import type {
  CommentAnchor,
  CommentActor,
  CommentContext,
  CommentListCursor,
  CommentMetadata,
  CommentStatus,
  CommentSubject,
  CommentThread,
  CommentUser,
} from "./operations-core/types.ts"

export type * from "./operations-core/types.ts"
export type { CommentActionEvent, CommentChange, CommentWriter, CommentWrites } from "./operations-core/actions.ts"
export type {
  CommentAction,
  CommentMentionEvent,
  CommentMessageEvent,
  CommentsAttachmentFile,
  CommentsAuthorize,
  CommentsAuthorizeContext,
  CommentsCanMentionContext,
  CommentsDefinition,
  CommentsGitHubAccess,
  CommentsPeople,
  CommentsPeopleSearchContext,
  CommentsRateLimit,
  CommentsReadAttachmentContext,
  CommentsStoreAttachmentContext,
  CommentSubjectDefinition,
  CommentsUser,
} from "./operations-core/define.ts"

export interface CommentsForgeTarget {
  repository: string
  pullRequest: number
}

/**
 * Posts each thread to the pull request of the build that served its page: one comment per message, and one summary
 * comment that lists every thread. Credentials come from Server Env: a GitHub App (`VITEHUB_GITHUB_APP_ID` with
 * `VITEHUB_GITHUB_PRIVATE_KEY`), else `VITEHUB_GITHUB_TOKEN`.
 */
export interface CommentsForgeOptions {
  /** Only GitHub for now. */
  provider: "github"
  /** `owner/name`. Default: the repository of the build that served the thread's page. */
  repository?: string
  /**
   * The pull request of a thread. Default: the one the build names, else the open pull request whose head is the
   * build's branch. Return `undefined` to keep the thread off GitHub.
   */
  pullRequest?: (thread: CommentThread) => number | undefined | Promise<number | undefined>
  /**
   * The GitHub token of the person who wrote a message, such as the user token of their GitHub sign-in, so the
   * comment posts as them. Without one, the GitHub App posts it with their name.
   */
  token?: (author: CommentUser) => string | undefined | Promise<string | undefined>
  /** The heading of the summary comment. Default `"Preview comments"`. */
  title?: string
  /** GitHub Enterprise API base. Default `https://api.github.com`. */
  apiUrl?: string
  fetch?: typeof fetch
}

/**
 * The request event of a Comments call: the Request of the Comments API, or the server event of an operation call.
 * Read the request, its cookies, and the platform bindings from `event["~standard"]`. `context` is the H3 event
 * context, when the call came through an H3 event.
 */
export type CommentsRequestEvent = ViteHubContext<{ context?: Record<string, unknown> }>

export interface CommentsIdentifyContext {
  event: CommentsRequestEvent
  /** The signed Console caller of an operation. Never set by a browser cookie or a CLI key. */
  consoleUser?: ConsoleCallerUser
}

export interface CommentsPageContext {
  /** The page URL: the origin of the request and the normalized path, without query and hash. */
  url: URL
  event: CommentsRequestEvent
}

/** The subject of a page, and the version of the subject that new threads start on. */
export interface CommentsPageSubject extends CommentSubject {
  revision?: number
}

export interface DefineCommentsOptions extends CommentsDefinition {
  /**
   * Race the page tools session against rendering. Enable only if all tools and the account reader get equivalent
   * inputs on the navigation and browser session request, and the host never caches the personalized HTML publicly.
   * Default: false.
   */
  pageToolsSessionHandoff?: boolean
  /** Resolves the user of a request. Without it, Comments reads the ViteHub Auth session. Return `null` for anonymous. */
  identify?: (context: CommentsIdentifyContext) => CommentsUser | null | undefined | Promise<CommentsUser | null | undefined>
  /** Add signed team members' page grants alongside the app login. The app user stays the author. Guests add no grants. */
  siteAccess?: "members"
  /** Name of the Database that stores comments. Defaults to the `default` Database, or the only one. */
  database?: string
  /** Posts threads to the pull request that the page previews. */
  forge?: CommentsForgeOptions
  /**
   * The subject that the overlay comments on for a page, such as `{ kind: "drop", id, revision }`. The server decides:
   * the overlay reads the subject from `/session`, and a new thread from the overlay must be on it. `authorize` still
   * runs on the subject. Return `null` or `undefined` for the default, `{ kind: "page", id: url.pathname }`.
   */
  page?: (context: CommentsPageContext) => CommentsPageSubject | null | undefined | Promise<CommentsPageSubject | null | undefined>
}

export interface ListCommentThreadsOptions {
  subject?: CommentSubject
  /** Only threads about this kind of subject, across all its ids. */
  subjectKind?: string
  /** An app path. The same as a `page` subject. */
  page?: string
  /** Only the threads of this numbering scope, such as `site`. */
  scope?: string
  status?: CommentStatus
  /** Only threads started on this version of the subject or an earlier one. */
  revision?: { lte: number }
  /** Newest activity first. Default 200, at most 500. */
  limit?: number
  /** Where the next page starts: the `updatedAt` and `id` of the last thread of the page before. */
  before?: CommentListCursor
}

export interface CreateCommentThreadInput {
  /** What the thread is about. Or set `page`. */
  subject?: CommentSubject
  /** An app path, for a thread on a page. The same as `subject: { kind: "page", id: page }`. */
  page?: string
  /** Default `{ kind: "page" }`. */
  anchor?: CommentAnchor
  context?: CommentContext
  metadata?: CommentMetadata
  /** The version of the subject, such as a document version. */
  revision?: number
  /** A retry key. A second create with the same key and author in the same scope returns the first thread. */
  requestId?: string
  body: string
  author: CommentUser
  /** The agent that opened the thread for the author. */
  actor?: CommentActor
  session?: CommentWriter["session"]
  /** Ids of the people that `body` names with `@`. */
  mentions?: string[]
  mentionNames?: Record<string, string>
  attachments?: string[]
}

export interface EditCommentInput {
  body: string
  /** Replaces the mentions. Default: none. */
  mentions?: string[]
  mentionNames?: Record<string, string>
}

export interface ReplyInput {
  body: string
  author: CommentUser
  /** The agent replying on behalf of the author. */
  actor?: CommentActor
  session?: CommentWriter["session"]
  mentions?: string[]
  mentionNames?: Record<string, string>
  attachments?: string[]
  /** A retry key. A second reply with the same key and author in the same thread returns the first message. */
  requestId?: string
}

export interface FindCommentThreadInput {
  /** The subject that the create named. Or set `page`. */
  subject?: CommentSubject
  /** An app path, for a thread on a page. */
  page?: string
  requestId: string
}

export interface ReplyOptions {
  /** Reply to a resolved thread, and keep it resolved. Default `false`: the reply fails with `COMMENTS_RESOLVED`. */
  allowResolved?: boolean
}

/** Codes of the errors that Comments methods return in the `[error, data]` tuple. */
export type CommentsErrorCode =
  | "COMMENTS_NOT_INSTALLED"
  | "COMMENTS_NOT_FOUND"
  | "COMMENTS_INVALID_INPUT"
  | "COMMENTS_FORBIDDEN"
  | "COMMENTS_POLICY_MISSING"
  | "COMMENTS_RESOLVED"
  | "COMMENTS_THREAD_CHANGED"
  | "COMMENTS_CONTENT_MISSING"
  | "COMMENTS_FIELD_INVALID"
  | "COMMENTS_FIELD_NOT_EDITABLE"
  | "COMMENTS_FIELD_FORBIDDEN"
  | "COMMENTS_FIELD_CONFLICT"
  | "COMMENTS_FIELD_LOCKED"

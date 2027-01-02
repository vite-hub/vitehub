import * as v from "valibot"
import { clientRateLimitIssue } from "@vite-hub/internal/runtime/client-rate-limit"

import { reportAction } from "./operations-core/actions.ts"
import { markCommentsDefinition } from "./operations-core/define.ts"
import { commentsErrorDiagnostics } from "./operations-core/errors.ts"
import { can, createThread, earlierReply, earlierThread, editMessage, replyToThread, requestIdSchema, scopeOf, suggest, threadChanged } from "./operations-core/service.ts"
import { commentsErrors } from "./errors.ts"
import { pendingKey, runtimeOf, runtimes } from "./installed.ts"
import { replyMessageId } from "./reply-id.ts"
import { normalizeCommentPage } from "./page.ts"

import type { Result } from "@vite-hub/runtime"
import type { CommentAction, CommentsPolicyGate, CommentsUser } from "./operations-core/define.ts"
import type { CommentsRuntime } from "./operations-core/service.ts"
import type {
  CommentMessage,
  CommentSubject,
  CommentThread,
  CommentUser,
  CommentChange,
  CommentWriter,
  CreateCommentThreadInput,
  CommentsErrorCode,
  DefineCommentsOptions,
  EditCommentInput,
  FindCommentThreadInput,
  ListCommentThreadsOptions,
  ReplyInput,
  ReplyOptions,
} from "./types.ts"

export { describeCommentContext } from "./context.ts"
export { commentRoom, normalizeCommentPage } from "./page.ts"
export { commentsRoleAllows, defaultPolicy, defineCommentSubject } from "./operations-core/define.ts"
export type { CommentsPolicyGate } from "./operations-core/define.ts"
export type * from "./types.ts"

type Codes<T extends CommentsErrorCode> = T

/** The Comments runtime of an app: the export of `server/comments.ts`. */
export interface Comments {
  readonly options: DefineCommentsOptions
  /** Threads with their messages, newest activity first. */
  list(options?: ListCommentThreadsOptions): Promise<Result<CommentThread[], Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_INVALID_INPUT">>>
  get(id: string): Promise<Result<CommentThread, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND">>>
  /** The thread that holds a message, for a route that has only the message id. */
  getByMessage(messageId: string): Promise<Result<CommentThread, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND">>>
  /** Thread `#n` of a numbering scope, such as `site`. */
  getByNumber(scope: string, n: number): Promise<Result<CommentThread, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND">>>
  /**
   * The thread that a `create` with this `requestId` stored in the scope of the subject, else `null`. Check it before
   * work that a retry must not do twice, such as storing files. It does not compare authors: `create` does.
   */
  findThread(input: FindCommentThreadInput): Promise<Result<CommentThread | null, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_INVALID_INPUT">>>
  /** The message that a `reply` with this `requestId` stored in the thread, else `null`. */
  findReply(threadId: string, requestId: string): Promise<Result<CommentMessage | null, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND" | "COMMENTS_INVALID_INPUT">>>
  /** Starts a thread with its first message, numbered next in the scope of its subject. Runs `onComment`. */
  create(input: CreateCommentThreadInput): Promise<Result<CommentThread, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_INVALID_INPUT">>>
  /** Adds a message to an open thread. Runs `onComment`. */
  reply(threadId: string, input: ReplyInput, options?: ReplyOptions): Promise<Result<CommentMessage, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND" | "COMMENTS_INVALID_INPUT" | "COMMENTS_RESOLVED">>>
  /** Pass the thread's `updatedAt` as `ifUpdatedAt` to resolve only the version you read. */
  resolve(threadId: string, options: CommentChange & { ifUpdatedAt?: number }): Promise<Result<CommentThread, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND" | "COMMENTS_THREAD_CHANGED">>>
  /** Opens a resolved thread again. */
  reopen(threadId: string, writer?: CommentChange): Promise<Result<CommentThread, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND">>>
  /** Deletes a thread and all its messages. */
  remove(threadId: string, writer?: CommentChange): Promise<Result<void, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND">>>
  /** Deletes one message. Deleting the first message deletes the thread. */
  removeMessage(messageId: string, writer?: CommentChange): Promise<Result<void, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND">>>
  /** Changes the text of a message and sets `editedAt`. */
  edit(messageId: string, input: EditCommentInput, writer?: CommentChange): Promise<Result<CommentMessage, Codes<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND" | "COMMENTS_INVALID_INPUT">>>
  /** Deletes every thread of a numbering scope, such as when app code deletes the document that the scope names. */
  removeScope(scope: string, writer?: CommentWriter): Promise<Result<{ removed: number }, Codes<"COMMENTS_NOT_INSTALLED">>>
  /**
   * Whether the `authorize` policy allows an action. Without a policy, see `defaultPolicy()`. `gate` says what your
   * server checked before, such as Console section access; a route of your own usually passes nothing.
   */
  can(context: { user: CommentsUser | null, action: CommentAction, thread?: CommentThread, subject?: CommentSubject, console?: boolean }, gate?: CommentsPolicyGate): Promise<boolean>
  /** People that `@` suggests to `user`, at most 20: `people`, else Auth, else the authors of threads that `user` may read. An aborted search returns no suggestions. */
  people(context: { query: string, user: CommentsUser | null, thread?: CommentThread, subject?: CommentSubject, limit?: number, signal?: AbortSignal, gate?: CommentsPolicyGate }): Promise<Result<CommentUser[], Codes<"COMMENTS_NOT_INSTALLED">>>
  /**
   * With `forge`: brings the thread's pull request comments in line with the thread now, and posts what failed
   * before. Every change starts this on its own; `flush()` waits for it.
   */
  sync(threadId: string): Promise<void>
  /** Waits for the pull request syncs, `onMention` calls, and `onComment` `waitUntil` work that earlier changes started. On Cloudflare, pass it to `waitUntil`. */
  flush(): Promise<void>
}

function gone(error: unknown): undefined {
  if (error instanceof Error && Reflect.get(error, "code") === "COMMENTS_R0002") return undefined
  throw error
}

function resultError(error: unknown, id: string): ReturnType<typeof commentsErrors.COMMENTS_NOT_FOUND> | ReturnType<typeof commentsErrors.COMMENTS_INVALID_INPUT> | ReturnType<typeof commentsErrors.COMMENTS_RESOLVED> {
  const code = error instanceof Error ? Reflect.get(error, "code") : undefined
  if (code === "COMMENTS_R0002" || code === "COMMENTS_R0003") return commentsErrors.COMMENTS_NOT_FOUND({ id })
  if (code === "COMMENTS_R0016") return commentsErrors.COMMENTS_RESOLVED()
  return invalidInput(error)
}

function invalidInput(error: unknown): ReturnType<typeof commentsErrors.COMMENTS_INVALID_INPUT> {
  const code = error instanceof Error ? Reflect.get(error, "code") : undefined
  if (typeof code === "string" && ["COMMENTS_R0005", "COMMENTS_R0007", "COMMENTS_R0008", "COMMENTS_R0017", "COMMENTS_R0018", "COMMENTS_R0022"].includes(code)) {
    return commentsErrors.COMMENTS_INVALID_INPUT({ issue: error instanceof Error ? error.message : String(error) })
  }
  throw error
}

/** Defines Comments for the app: the access policy, the people, the hooks, and the trusted server API. */
export function defineComments(options: DefineCommentsOptions = {}): Comments {
  const rateLimitIssue = options.rateLimit && clientRateLimitIssue(options.rateLimit)
  if (rateLimitIssue) throw commentsErrorDiagnostics.COMMENTS_RATE_LIMIT_INVALID({ issue: rateLimitIssue })
  const pending = new Set<Promise<unknown>>()
  const runtime = () => runtimeOf(comments)
  const notInstalled = (): [ReturnType<typeof commentsErrors.COMMENTS_NOT_INSTALLED>, undefined] => [commentsErrors.COMMENTS_NOT_INSTALLED(), undefined]
  const notFound = (id: string): [ReturnType<typeof commentsErrors.COMMENTS_NOT_FOUND>, undefined] => [commentsErrors.COMMENTS_NOT_FOUND({ id }), undefined]

  async function withRuntime<TResult>(run: (current: CommentsRuntime) => Promise<TResult>) {
    const current = await runtime()
    return current ? run(current) : notInstalled()
  }

  function subjectOf(subject?: CommentSubject, page?: string): CommentSubject | undefined {
    return subject ?? (page === undefined ? undefined : { id: normalizeCommentPage(page), kind: "page" })
  }

  async function withForge(current: CommentsRuntime, threads: CommentThread[]): Promise<CommentThread[]> {
    return current.forge ? await current.forge.attach(threads) : threads
  }

  async function one(current: CommentsRuntime, found: CommentThread | null, id: string): Promise<Result<CommentThread, "COMMENTS_NOT_FOUND">> {
    return found ? [undefined, (await withForge(current, [found]))[0]!] : notFound(id)
  }

  const comments: Comments = {
    options,
    list: (query = {}) => withRuntime(async (current) => {
      const limit = Math.min(Math.max(Math.trunc(query.limit ?? 200), 1), 500)
      const { page, ...rest } = query
      const subject = subjectOf(query.subject, page)
      try {
        return [undefined, await withForge(current, await current.store.list({ ...rest, ...(subject ? { subject } : {}), limit }))]
      }
      catch (error) {
        return [invalidInput(error), undefined]
      }
    }),
    get: id => withRuntime(async current => one(current, await current.store.getById(id), id)),
    getByMessage: messageId => withRuntime(async current => one(current, await current.store.getByMessage(messageId), messageId)),
    getByNumber: (scope, n) => withRuntime(async current => one(current, await current.store.getByNumber(scope, n), `${scope}#${n}`)),
    findThread: ({ page, subject, requestId }) => withRuntime(async (current) => {
      const target = subjectOf(subject, page)
      if (!target) return [commentsErrors.COMMENTS_INVALID_INPUT({ issue: "subject: Give a subject, or a page." }), undefined]
      try {
        const found = await earlierThread(current, { requestId, subject: target })
        return [undefined, found ? (await withForge(current, [found]))[0]! : null]
      }
      catch (error) {
        return [invalidInput(error), undefined]
      }
    }),
    findReply: (threadId, requestId) => withRuntime(async (current) => {
      if (current.store.getThreadMessage && v.is(requestIdSchema, requestId)) {
        const found = await current.store.getThreadMessage(threadId, await replyMessageId(threadId, requestId))
        return found ? [undefined, found.message] : notFound(threadId)
      }
      const found = await current.store.getById(threadId)
      if (!found) return notFound(threadId)
      try {
        return [undefined, await earlierReply(found, requestId) ?? null]
      }
      catch (error) {
        return [invalidInput(error), undefined]
      }
    }),
    create: ({ page, subject, session, ...input }) => withRuntime(async (current) => {
      const target = subjectOf(subject, page)
      if (!target) return [commentsErrors.COMMENTS_INVALID_INPUT({ issue: "subject: Give a subject, or a page." }), undefined]
      try {
        return [undefined, await createThread(current, { ...input, subject: target }, { writer: { by: input.author, actor: input.actor, session } })]
      }
      catch (error) {
        const failure = resultError(error, target.id)
        return [failure.code === "COMMENTS_NOT_FOUND" ? commentsErrors.COMMENTS_INVALID_INPUT({ issue: failure.why }) : failure, undefined] as [ReturnType<typeof commentsErrors.COMMENTS_INVALID_INPUT>, undefined]
      }
    }),
    reply: (threadId, { session, ...input }, replyOptions = {}) => withRuntime(async (current) => {
      const found = await current.store.getById(threadId)
      if (!found) return notFound(threadId)
      try {
        const { message } = await replyToThread(current, found, input, { allowResolved: replyOptions.allowResolved === true, writer: { by: input.author, actor: input.actor, session } })
        return [undefined, message]
      }
      catch (error) {
        return [resultError(error, threadId), undefined]
      }
    }),
    resolve: (threadId, { by, actor, session, ifUpdatedAt, writes }) => withRuntime(async (current) => {
      if (!await current.store.getById(threadId)) return notFound(threadId)
      const outcome = { changed: true }
      let thread: CommentThread
      try {
        thread = await current.store.setStatus(threadId, "resolved", by, Date.now(), actor, ifUpdatedAt, writes, outcome)
      }
      catch (error) {
        if (commentsErrors.COMMENTS_THREAD_CHANGED.is(error)) return [error, undefined]
        gone(error)
        return notFound(threadId)
      }
      if (outcome.changed) await threadChanged(current, thread, "thread.resolved", { by, actor, session })
      return [undefined, thread]
    }),
    reopen: (threadId, writer) => withRuntime(async (current) => {
      if (!await current.store.getById(threadId)) return notFound(threadId)
      const outcome = { changed: true }
      const thread = await current.store.setStatus(threadId, "open", { id: "" }, Date.now(), undefined, undefined, writer?.writes, outcome).catch(gone)
      if (!thread) return notFound(threadId)
      if (outcome.changed) await threadChanged(current, thread, "thread.reopened", writer)
      return [undefined, thread]
    }),
    remove: (threadId, writer) => withRuntime(async (current) => {
      const found = await current.store.getById(threadId)
      if (!found) return notFound(threadId)
      const outcome = { changed: true }
      await current.store.deleteThread(threadId, undefined, writer?.writes, outcome)
      if (outcome.changed) await threadChanged(current, found, "thread.deleted", writer)
      return [undefined, undefined]
    }),
    removeMessage: (messageId, writer) => withRuntime(async (current) => {
      const thread = await current.store.getByMessage(messageId)
      if (!thread) return notFound(messageId)
      if (thread.messages[0]?.id === messageId) return comments.remove(thread.id, writer)
      const outcome = { changed: true }
      const next = await current.store.deleteMessage(thread.id, messageId, Date.now(), writer?.writes, outcome).catch(gone)
      if (!next) return notFound(messageId)
      if (outcome.changed) await threadChanged(current, next, "message.deleted", writer, messageId)
      return [undefined, undefined]
    }),
    edit: (messageId, input, writer) => withRuntime(async (current) => {
      const thread = await current.store.getByMessage(messageId)
      if (!thread) return notFound(messageId)
      const author = thread.messages.find(message => message.id === messageId)!.author
      try {
        const next = await editMessage(current, thread, messageId, input, { writer, writes: writer?.writes, user: author.guest ? null : { ...author } })
        return [undefined, next.messages.find(message => message.id === messageId)!]
      }
      catch (error) {
        const failure = resultError(error, messageId)
        return [failure.code === "COMMENTS_RESOLVED" ? commentsErrors.COMMENTS_INVALID_INPUT({ issue: failure.why }) : failure, undefined]
      }
    }),
    removeScope: (scope, writer) => withRuntime(async (current) => {
      if (!scope || scope.length > 256) return [undefined, { removed: 0 }]
      const removed = await current.store.deleteScope(scope)
      const at = Date.now()
      for (const threadId of removed) {
        current.forge?.changed(threadId)
        if (writer) await reportAction(current.definition.onAction, { threadId, writer, action: "thread.deleted", at })
      }
      return [undefined, { removed: removed.length }]
    }),
    async can(context, gate) {
      const current = await runtime()
      return can(current ?? { definition: options }, context, gate)
    },
    people: ({ query, user, thread, subject, limit = 20, gate, signal }) => withRuntime(async (current) => {
      if (subject) scopeOf(current, subject)
      return [undefined, await suggest(current, { signal, limit: Math.min(Math.max(limit, 1), 20), query, user, ...(gate ? { gate } : {}), ...(thread ? { thread } : {}), ...(subject ? { subject } : {}) })]
    }),
    async sync(threadId) {
      await runtime()
      await runtimes.get(comments)?.sync?.(threadId)
    },
    async flush() {
      while (pending.size) await Promise.all(pending)
    },
  }
  Reflect.set(comments, pendingKey, pending)
  return Object.freeze(markCommentsDefinition(comments))
}

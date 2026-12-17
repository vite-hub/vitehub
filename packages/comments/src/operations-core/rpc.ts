import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"
import { operationRpcPath } from "@vite-hub/internal/operation-rpc"

import { commentsAnswerError, commentsUnansweredError } from "../client-diagnostics.ts"
import { outboxAccountHeader, retryAfterOf, withCommentFiles } from "../client-files.ts"

import type {
  CommentCreateInput,
  CommentDeleteInput,
  CommentAttachment,
  CommentEditInput,
  CommentFiles,
  CommentGetInput,
  CommentListQuery,
  CommentReplyInput,
  CommentsTransport,
  CommentStatusInput,
  CommentThread,
  CommentUploadInput,
  CommentUser,
  CommentUsersInput,
} from "./types.ts"

export interface RpcTransportOptions {
  /** The app origin and mount, such as `https://app.example.com` or `/portal`. Defaults to the page origin. */
  base?: string
  /** Replaces `fetch`, for tests. */
  fetch?: typeof fetch
}

interface CommentRpcResults {
  "comments.create": CommentThread
  "comments.delete": CommentThread | null
  "comments.edit": CommentThread
  "comments.get": CommentThread | null
  "comments.list": CommentThread[]
  "comments.reopen": CommentThread
  "comments.reply": CommentThread
  "comments.resolve": CommentThread
  "comments.upload": CommentAttachment
  "comments.users": CommentUser[]
}

/**
 * A transport over the operations RPC at `POST /_vitehub/rpc/<operation>`, one call for each request, for development only.
 * A browser cannot sign Console calls, so it works on a development server with `console: { auth: false }` or without
 * the `console` option. Pages of a production app use `createRestTransport()` from `@vite-hub/comments/client`. It has
 * no `subscribe`: the client refreshes when the window gets focus.
 */
export function createRpcTransport(options: RpcTransportOptions = {}): CommentsTransport {
  const base = (options.base ?? "").replace(/\/+$/, "")
  async function call<Name extends keyof CommentRpcResults>(operation: Name, input: unknown, account?: string): Promise<CommentRpcResults[Name]> {
    const send = options.fetch ?? globalThis.fetch
    let response: Response
    let body: unknown
    try {
      response = await send(`${base}${operationRpcPath}/${operation}`, {
        body: JSON.stringify(input),
        cache: "no-store",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-vitehub-console": "1", ...(account === undefined ? {} : { [outboxAccountHeader]: encodeURIComponent(account) }) },
        method: "POST",
      })
      body = await response.json().catch(() => undefined)
    }
    catch (cause) {
      throw commentsUnansweredError(0, cause)
    }
    // SAFETY: The operation of the same name answers with the type of the transport method that called it.
    if (isRecord(body) && body.ok === true) return body.output as CommentRpcResults[Name]
    const failure = isRecord(body) && isRecord(body.failure) ? body.failure : body
    const why = isRecord(failure) ? failure.why ?? failure.message : undefined
    const retryAfter = retryAfterOf(response)
    if (!isRecord(failure) || typeof failure.code !== "string" || typeof why !== "string") throw commentsUnansweredError(response.status, undefined, retryAfter)
    throw commentsAnswerError({
      code: failure.code,
      status: typeof failure.status === "number" ? failure.status : response.status,
      why,
      ...(retryAfter === undefined ? {} : { retryAfter }),
      ...(typeof failure.fix === "string" ? { fix: failure.fix } : {}),
      ...(isRecord(failure.details) ? { details: failure.details } : {}),
    })
  }
  const upload = (input: CommentUploadInput, account?: string) => call("comments.upload", input, account)
  return {
    async create({ files, outbox, ...input }: CommentCreateInput & CommentFiles) {
      const body = await withCommentFiles(input, { files, outbox }, input.subject, data => upload(data, outbox?.account))
      return call("comments.create", body, outbox?.account)
    },
    delete: (input: CommentDeleteInput) => call("comments.delete", input),
    edit: (input: CommentEditInput) => call("comments.edit", input),
    get: (input: CommentGetInput) => call("comments.get", input),
    list: (query: CommentListQuery) => call("comments.list", query),
    reopen: (input: CommentStatusInput) => call("comments.reopen", input),
    async reply({ subject, files, outbox, ...input }: CommentReplyInput & CommentFiles) {
      const body = await withCommentFiles(input, { files, outbox }, subject, data => upload(data, outbox?.account))
      return call("comments.reply", body, outbox?.account)
    },
    resolve: (input: CommentStatusInput) => call("comments.resolve", input),
    users: (input: CommentUsersInput) => call("comments.users", input),
  }
}

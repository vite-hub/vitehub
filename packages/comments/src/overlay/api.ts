import { commentsApiRoute, commentsRoute } from "../page.ts"
import { Diagnostic } from "nostics"

import { readCommentsGuest } from "../guest.ts"
import { createCommentsRestRequest, createRestTransport } from "../rest-transport.ts"

import type { CommentsAgentAccess } from "../agent-prompt.ts"

import type { CommentsRestAnswer, RestCommentThread, RestTransport } from "../rest-transport.ts"
import type { CommentListQuery, CommentsGitHubAccess, CommentSubject, CommentUser } from "../types.ts"

export interface CommentsSession {
  user: CommentUser | null
  /** For a person signed in with GitHub: their login, and whether they can push to the repository. */
  github?: CommentsGitHubAccess
  /** `change: false` keeps every message as it was sent: no one edits or deletes one, not even their own. */
  can: { read: boolean, comment: boolean, resolve: boolean, delete?: boolean, change?: false }
  /**
   * The GitHub sign-in, when the person may not read yet and the site offers it. With `newTab`, `url` is complete and
   * opens in a new tab, and the page stays.
   */
  signIn?: { provider: "github" | "console", url: string }
  /** Signs out of the GitHub sign-in of Comments. */
  signOut?: string
  realtime: boolean
  attachments?: false
  /** `false` when the app shows its own presence, so the overlay shows no faces and no cursors. */
  presence?: false
  content: boolean
  agent?: CommentsAgentAccess
  /** The GitHub repository of the app, `owner/name`, that "Open in T3 Code" opens. */
  repository?: string
  /** The subject of the page, which `page` of `defineComments()` decides on the server. */
  subject?: CommentSubject
  /** The version of the subject that new threads start on. */
  revision?: number
}

export interface CommentsField {
  field: string
  value: string | null
  editable: boolean
  digest: string
  collection: string
  id: string
}

/** The error part of an API answer: the code, `why`, and `fix` of a Comments error. */
export interface CommentsApiError {
  code: string
  why: string
  fix?: string
}

export type ApiResult<T> = [CommentsApiError, undefined] | [undefined, T]

const route = commentsApiRoute(import.meta.url)

/**
 * Where the outbox of the overlay keeps its comments: one queue for each destination, so a comment saved for one
 * Comments API or Hosted Comments project never goes out through another on the same origin.
 */
export function overlayOutboxNamespace(): string {
  return backend ? backend.namespace : new URL(route, location.href).href
}

const send = createCommentsRestRequest({ route, guest: readCommentsGuest })

/**
 * The error part of an API answer, from the diagnostic that a failed request throws.
 * It reads the diagnostic by its shape, because the hosted entry and the tools bundle each have their own copy of the class.
 */
export function apiError(error: unknown): CommentsApiError {
  if (!isDiagnostic(error)) throw error
  return { code: error.code, why: error.message, ...(error.fix ? { fix: error.fix } : {}) }
}

function isDiagnostic(error: unknown): error is Pick<Diagnostic, "code" | "message" | "fix"> {
  if (error instanceof Diagnostic) return true
  if (!(error instanceof Error) || !("code" in error) || typeof error.code !== "string" || error.name !== error.code) return false
  return !("fix" in error) || error.fix === undefined || typeof error.fix === "string"
}

async function call<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  try {
    return [undefined, (await send<T>(path, init)).data]
  }
  catch (error) {
    return [apiError(error), undefined]
  }
}

/**
 * Where the overlay reads its session and threads when they do not come from the Comments API of the page, such as
 * the hosted embed, whose Console frame makes every request.
 */
export interface CommentsOverlayBackend {
  /** A stable key of the destination, such as the Console URL of the project, that scopes the outbox. */
  namespace: string
  session: (page: string) => Promise<ApiResult<CommentsSession>>
  transport: (onAnswer: (answer: CommentsRestAnswer<unknown>) => void) => RestTransport
  /** Runs `listener` each time the threads changed elsewhere, such as through the Console. Returns a function that stops it. */
  changes?: (listener: () => void) => () => void
}

let backend: CommentsOverlayBackend | undefined

/** Sends the session and thread requests of the overlay to `next`. Call it before the overlay starts. */
export function useCommentsOverlayBackend(next: CommentsOverlayBackend): void {
  backend = next
}

/** Runs `listener` each time the backend says that the threads changed. Returns a function that stops it. */
export function onOverlayBackendChange(listener: () => void): () => void {
  return backend?.changes?.(listener) ?? (() => undefined)
}

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) })

const firstListPageSize = 200

/** The first page of a page's threads, which the overlay asks for next to `/session`. */
export interface PageThreads {
  answer: Promise<CommentsRestAnswer<RestCommentThread[]>>
  signal: AbortSignal
}

function pageThreads(page: string, signal: AbortSignal): PageThreads | undefined {
  if (backend) return undefined
  const answer = send<RestCommentThread[]>(`/threads?page=${encodeURIComponent(page)}&limit=${firstListPageSize}`, { signal })
  answer.catch(() => undefined)
  return { answer, signal }
}

/** The routes that are not comment threads: who the person is on a page, and the Content fields of inline edits. */
export const api = {
  session: (page: string) => backend ? backend.session(page) : call<CommentsSession>(`/session?page=${encodeURIComponent(page)}`),
  pageThreads,
  field: (field: string, page: string) => call<CommentsField>(`/fields?page=${encodeURIComponent(page)}&field=${encodeURIComponent(field)}`),
  saveField: (input: { field: string, value: string, ifDigest: string }, page: string) => call<{ field: string, value: string, digest: string }>(`/fields?page=${encodeURIComponent(page)}`, post(input)),
}

export interface OverlayTransportOptions {
  /** The people that an answer named, so their mentions get names. */
  onPeople: (people: readonly CommentUser[]) => void
  /** After each change, so the other people on the page read the threads again. */
  onChange: () => void
  /** The threads of `subject` that the overlay asked for next to `/session`. They answer the first list of that subject. */
  pageThreads?: PageThreads & { subject: CommentSubject }
}

function isFirstList(query: CommentListQuery, subject: CommentSubject): boolean {
  const { subject: listed, limit, ...rest } = query
  return Object.keys(rest).length === 0 && limit === firstListPageSize && listed?.kind === subject.kind && listed.id === subject.id
}

/**
 * The comment parts' transport: `createRestTransport()` over the Comments API of the page, with the guest of this
 * browser. Each change tells the other people on the page. A new thread sends the `context` and `revision` that the
 * overlay put on its input at Send, because the outbox may send a saved copy of it later.
 */
export function createOverlayTransport(options: OverlayTransportOptions): RestTransport {
  const onAnswer = (answer: CommentsRestAnswer<unknown>) => answer.people.length && options.onPeople(answer.people)
  const rest = backend ? backend.transport(onAnswer) : createRestTransport({ base: route.slice(0, -commentsRoute.length), guest: readCommentsGuest, onAnswer })
  let pageThreads = options.pageThreads
  const list: RestTransport["list"] = async (query) => {
    options.pageThreads?.signal.throwIfAborted()
    const asked = pageThreads
    pageThreads = undefined
    const answer = asked && isFirstList(query, asked.subject) ? await asked.answer.catch(() => undefined) : undefined
    asked?.signal.throwIfAborted()
    if (!answer) return await rest.list(query)
    onAnswer(answer)
    return answer.data
  }
  const changed = <A extends unknown[], T>(run: (...input: A) => Promise<T>) => async (...input: A): Promise<T> => {
    const value = await run(...input)
    options.onChange()
    return value
  }
  return {
    ...rest,
    list,
    create: changed(rest.create),
    reply: changed(rest.reply),
    edit: changed(rest.edit),
    delete: changed(rest.delete),
    resolve: changed(rest.resolve),
    reopen: changed(rest.reopen),
  }
}

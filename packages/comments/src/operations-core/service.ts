import * as v from "valibot"

import { logFailure } from "@vite-hub/internal/runtime/request-log"

import type { ConsoleCallerUser } from "@vite-hub/internal/console-signature"
import type { SharedRateLimit } from "@vite-hub/internal/runtime/client-rate-limit"

import { reportAction, type CommentActionEvent, type CommentWriter, type CommentWrites } from "./actions.ts"
import { builtinCommentSubjects, commentRolesAllow, commentsRoleAllows, defaultPolicy, deniedForMissingPolicy } from "./define.ts"
import { commentsErrorDiagnostics } from "./errors.ts"
import { isPagePath } from "./path.ts"
import { foldName, matchMentionNames } from "../fold-name.ts"
import { isGuestId, personOf } from "../identity.ts"
import { replyMessageId } from "../reply-id.ts"

import type {
  CommentsAuthorizeContext,
  CommentsDefinition,
  CommentsPeople,
  CommentsPolicyGate,
  CommentSubjectDefinition,
  CommentsUser,
} from "./define.ts"
import type { CommentsStore } from "./store.ts"
import type {
  CommentActor,
  CommentAnchor,
  CommentAttachment,
  CommentContext,
  CommentMessage,
  CommentMetadata,
  CommentSubject,
  CommentThread,
  CommentUser,
} from "./types.ts"

/** Longest message, in characters. */
export const maximumCommentBodyLength = 10_000
export const maximumMentions = 20
export const maximumAttachments = 10
/** Largest attachment, in bytes. */
export const maximumAttachmentBytes = 5 * 1024 * 1024
/** The media types that `upload` stores. SVG and HTML are left out because a browser runs their scripts. */
export const attachmentTypes: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "application/pdf", "text/plain"]

/** The parts of a Blob store that attachments use: `blob` of `@vite-hub/blob`. */
export interface CommentsAttachmentStore {
  put: (pathname: string, body: Uint8Array, options: { contentType: string }) => Promise<readonly [unknown, unknown]>
  get?: (pathname: string) => Promise<readonly [unknown, Blob | null | undefined]>
}

const inlineTypes: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]

/** A file to answer, with the headers that keep a browser from running it. */
export interface CommentsAttachmentBody {
  key: string
  name: string
  /** The stored media type when Comments attaches that type, else `application/octet-stream`. */
  type: string
  size: number
  /** Whether a browser may show it in the page: images other than SVG. */
  inline: boolean
  data: Blob
}

/** The pull request sync of `defineComments({ forge })`. */
export interface CommentsForgeHooks {
  /** Starts the sync of a thread after a change. */
  changed: (threadId: string) => void
  /** The threads with their `forge` link. */
  attach: (threads: CommentThread[]) => Promise<CommentThread[]>
}

/** Everything that the comment operations, the server API, and the overlay API share. */
export interface CommentsRuntime {
  definition: CommentsDefinition
  /**
   * The app's `identify`, given the server event of a call. With it, the comment operations ask it for the user, as
   * the overlay API does, instead of taking the Console's user.
   */
  identify?: (event: unknown, consoleUser?: ConsoleCallerUser) => Promise<CommentsUser | null>
  store: CommentsStore
  /** The Auth adapter. `people` wins over it. Without both, `@` finds the authors that the store knows. */
  users?: CommentsPeople
  /** Vite's serve command, for the default guest policy. */
  development?: boolean
  /** The Blob store for attachments, when the app has one and no `storeAttachment`. */
  attachments?: CommentsAttachmentStore
  forge?: CommentsForgeHooks
  /**
   * `checkRateLimit` of ViteHub Rate Limit, when it counts in a KV store that every server process shares. Guest writes
   * then count under the Rate Limit name `comments`. Without it, they count in the memory of this process.
   */
  rateLimit?: SharedRateLimit
  /** Work that runs after the answer, such as `onMention`. `flush()` of the server API waits for it. */
  background?: (task: Promise<unknown>) => void
  /** Tells the open pages of a thread that it changed, such as through a Realtime notice to its page room. */
  changed?: (thread: CommentThread) => Promise<void>
}

/** Runs the hooks that follow a change of a thread: the pull request sync and the notice to its open pages. */
export async function threadChanged(runtime: CommentsRuntime, thread: CommentThread, action: CommentActionEvent["action"], writer?: CommentWriter, messageId?: string): Promise<void> {
  const changedAt = action === "thread.resolved" ? thread.resolvedAt ?? thread.updatedAt : thread.updatedAt
  await reportAction(runtime.definition.onAction, {
    threadId: thread.id, action, writer, messageId,
    at: action === "thread.deleted" ? Date.now() : changedAt,
  })
  runtime.forge?.changed(thread.id)
  await runtime.changed?.(thread).catch(() => undefined)
}

/** An error with the HTTP status that the operation RPC answers. */
export function fail(error: Error, status: number): Error {
  return Object.assign(error, { status })
}

export function subjectDefinition(runtime: CommentsRuntime, kind: string): CommentSubjectDefinition | undefined {
  return [...builtinCommentSubjects, ...(runtime.definition.subjects ?? [])].reverse().find(candidate => candidate.kind === kind)
}

export function scopeOf(runtime: CommentsRuntime, target: CommentSubject): string {
  const definition = subjectDefinition(runtime, target.kind)
  if (!definition) throw fail(commentsErrorDiagnostics.COMMENTS_R0008({ kind: target.kind }), 400)
  if (target.kind === "page" && !isPagePath(target.id)) throw fail(commentsErrorDiagnostics.COMMENTS_R0007({ message: 'A page subject takes an app path that starts with one "/", such as "/pricing", without "?" or "#".' }), 400)
  if (target.kind === "content" && !target.id.includes("/")) throw fail(commentsErrorDiagnostics.COMMENTS_R0007({ message: 'A content subject is "<collection>/<id>".' }), 400)
  return definition.scope(target.id)
}

/**
 * The one access policy of every surface: `authorize`, else `defaultPolicy()`. Only `true` allows. `gate` says what the
 * server checked before, such as the Console's section access; `development` defaults to the runtime's. `authorize`
 * gets `console` for admitted operations and signed members within their roles. Mention checks exclude the writer's
 * Site access because it says nothing about the mentioned person.
 */
export async function can(runtime: Pick<CommentsRuntime, "definition" | "development">, context: CommentsAuthorizeContext, gate: CommentsPolicyGate = {}): Promise<boolean> {
  if (gate.site && !commentsRoleAllows(context.user, context.action)) return false
  const { authorize } = runtime.definition
  const subject = context.subject ?? context.thread?.subject
  const checked = { ...gate, development: gate.development ?? runtime.development === true }
  const member = gate.pageMember
    ? subject?.kind === "page" && commentRolesAllow(gate.pageMember.roles, context.action)
    : gate.site === "member" && (!subject || subject.kind === "page")
  const user = gate.pageMember?.onlyIdentity && !member ? null : context.user
  const full = { ...context, ...(member ? { console: true } : {}), user: user ? { ...user } : null, ...(subject ? { subject } : {}), development: checked.development }
  if (authorize) return await authorize(full) === true
  if (member || defaultPolicy(full.user, checked, full.action)) return true
  if (deniedForMissingPolicy(runtime.definition, full.user, checked)) warnMissingPolicy()
  return false
}

let warned = false

function warnMissingPolicy(): void {
  if (warned) return
  warned = true
  const diagnostic = commentsErrorDiagnostics.COMMENTS_R0006()
  globalThis.console.warn(`[vitehub] ${diagnostic.code}: ${diagnostic.why} ${diagnostic.fix}`)
}

/** The diagnostic of a denied action: `COMMENTS_R0006` when only the missing `authorize` denied it, else `COMMENTS_R0009`. */
export function deniedError(runtime: Pick<CommentsRuntime, "definition" | "development">, action: string, user: CommentsUser | null, gate: CommentsPolicyGate = {}): Error {
  const checked = { ...gate, development: gate.development ?? runtime.development === true }
  if (deniedForMissingPolicy(runtime.definition, user, checked)) return fail(commentsErrorDiagnostics.COMMENTS_R0006(), 403)
  return fail(commentsErrorDiagnostics.COMMENTS_R0009({ action }), 403)
}

async function mayMention(runtime: CommentsRuntime, user: CommentsUser | null, found: CommentUser, target: { thread?: CommentThread, subject?: CommentSubject, gate?: CommentsPolicyGate }): Promise<boolean> {
  const subject = target.subject ?? target.thread?.subject
  const person = { ...found }
  const context = { person, user, ...(target.thread ? { thread: target.thread } : {}), ...(subject ? { subject } : {}) }
  try {
    if (runtime.definition.canMention) return await runtime.definition.canMention(context) === true
    return await can(runtime, { action: "read", user: { ...person }, ...(target.thread ? { thread: target.thread } : {}), ...(subject ? { subject } : {}) }, target.gate?.site || target.gate?.pageMember ? { development: target.gate.development } : target.gate)
  }
  catch {
    return false
  }
}

function peopleOf(runtime: CommentsRuntime, reader: CommentsUser | null, gate?: CommentsPolicyGate, console?: boolean): CommentsPeople {
  const explicit = runtime.definition.people ?? runtime.users
  if (explicit) return explicit
  const readable = (thread: CommentThread) => can(runtime, { action: "read", thread, user: reader, ...(console ? { console: true } : {}) }, gate).catch(() => false)
  return {
    byIds: ids => runtime.store.knownUsersByIds(ids, readable),
    search: (query, limit) => runtime.store.knownUsers(query, limit, readable),
  }
}

const suggestionConcurrency = 5

/** People that `@` suggests to `user`, without the ones that may not be mentioned in the thread. */
export async function suggest(runtime: CommentsRuntime, input: { query: string, limit: number, signal?: AbortSignal, user: CommentsUser | null, thread?: CommentThread, subject?: CommentSubject, gate?: CommentsPolicyGate, console?: boolean }): Promise<CommentUser[]> {
  if (input.signal?.aborted) return []
  const subject = input.subject ?? input.thread?.subject
  const context = { user: input.user, ...(input.thread ? { thread: input.thread } : {}), ...(subject ? { subject } : {}) }
  const found = await peopleOf(runtime, input.user, input.gate, input.console).search(input.query, input.limit * 2, context)
  const needle = foldName(input.query.trim())
  const people: CommentUser[] = []
  const batch: CommentUser[] = []
  async function checkBatch() {
    const allowed = await Promise.all(batch.map(person => !input.signal?.aborted && mayMention(runtime, input.user, person, input)))
    for (const [index, person] of batch.entries()) if (allowed[index]) people.push(personOf(person))
    batch.length = 0
  }
  for (const person of found) {
    if (input.signal?.aborted) return []
    if (people.length >= input.limit) break
    if (isGuestId(person.id) || (needle && !foldName(person.name ?? person.id).includes(needle) && !foldName(person.username ?? "").includes(needle))) continue
    batch.push(person)
    if (batch.length >= Math.min(suggestionConcurrency, input.limit - people.length)) await checkBatch()
  }
  if (batch.length) await checkBatch()
  return input.signal?.aborted ? [] : people
}

/** The people that the messages of `threads` mention, so a UI can show their names. */
export async function mentionedPeople(runtime: CommentsRuntime, reader: CommentsUser | null, threads: readonly CommentThread[], gate?: CommentsPolicyGate): Promise<CommentUser[]> {
  const ids = [...new Set(threads.flatMap(thread => thread.messages.flatMap(message => message.mentions)))]
  if (!ids.length) return []
  return (await peopleOf(runtime, reader, gate).byIds(ids)).map(personOf)
}

async function checkMentions(runtime: CommentsRuntime, input: { body: string, mentionNames?: Record<string, string> | undefined, previous?: CommentMessage, ids: readonly string[] | undefined, user: CommentsUser | null, thread?: CommentThread, subject?: CommentSubject, gate?: CommentsPolicyGate, console?: boolean }) {
  const unique = [...new Set(input.ids ?? [])]
  if (!unique.length) return { people: [], mentions: [] }
  if (unique.length > maximumMentions) throw fail(commentsErrorDiagnostics.COMMENTS_R0007({ message: `A message mentions at most ${maximumMentions} people.` }), 400)
  const found = new Map((await peopleOf(runtime, input.user, input.gate, input.console).byIds(unique)).map(person => [person.id, person]))
  const people: CommentUser[] = []
  for (const mentioned of unique) {
    const person = found.get(mentioned)
    if (!person || isGuestId(person.id)) throw fail(commentsErrorDiagnostics.COMMENTS_R0007({ message: `The mentioned user ${JSON.stringify(mentioned)} does not exist.` }), 400)
    if (!await mayMention(runtime, input.user, person, input)) {
      throw fail(commentsErrorDiagnostics.COMMENTS_R0007({ message: `${person.name ?? person.id} may not be mentioned here.` }), 400)
    }
    people.push(personOf(person))
  }
  const names = matchMentionNames(input.body, people.map(person => {
    const display = person.name ?? person.id
    const previous = input.previous?.mentions.includes(person.id) ? input.previous.mentionNames?.[person.id] ?? display : undefined
    const allowed = [previous, display, person.username]
    const chosen = input.mentionNames && Object.hasOwn(input.mentionNames, person.id) ? input.mentionNames[person.id] : undefined
    return { id: person.id, names: chosen === undefined ? allowed : allowed.filter(name => name === chosen) }
  }))
  for (const person of people) {
    if (!names.has(person.id)) {
      throw fail(commentsErrorDiagnostics.COMMENTS_R0007({ message: `The text does not name @${person.username ?? person.name ?? person.id}. Select the recipient again.` }), 400)
    }
  }
  if (!input.previous?.mentionNames && !people.some(person => person.username)) return { people, mentions: unique }
  return { people, mentions: unique, mentionNames: Object.fromEntries(names) }
}

const metadataSchema = v.pipe(
  v.record(v.pipe(v.string(), v.minLength(1), v.maxLength(64)), v.union([v.pipe(v.string(), v.maxLength(4_000)), v.number(), v.boolean(), v.null()])),
  v.check(value => Object.keys(value).length <= 50, "Keep at most 50 metadata fields."),
)

const short = (max: number) => v.pipe(v.string(), v.maxLength(max))
const size = v.pipe(v.number(), v.minValue(0), v.maxValue(100_000))

/** The page context that the overlay reads. The server checks its URL and adds the build. */
export const contextSchema = v.object({
  url: short(2048),
  title: v.optional(short(256)),
  route: v.optional(short(256)),
  element: v.optional(v.object({
    tag: short(64),
    id: v.optional(short(128)),
    testId: v.optional(short(128)),
    role: v.optional(short(64)),
    name: v.optional(short(120)),
    classes: v.optional(v.pipe(v.array(short(64)), v.maxLength(8))),
  })),
  components: v.optional(v.pipe(v.array(v.object({ name: short(128), files: v.optional(v.pipe(v.array(short(512)), v.maxLength(8))) })), v.maxLength(12))),
  environment: v.optional(v.object({
    viewport: v.object({ width: size, height: size }),
    devicePixelRatio: v.pipe(v.number(), v.minValue(0), v.maxValue(16)),
    userAgent: short(512),
    language: v.optional(short(64)),
    colorScheme: v.optional(v.picklist(["light", "dark"])),
    timeZone: v.optional(short(64)),
  })),
  build: v.optional(v.object({
    commit: v.optional(short(64)),
    branch: v.optional(short(256)),
    repository: v.optional(short(256)),
    pullRequest: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  })),
})

const revisionSchema = v.pipe(v.number(), v.integer(), v.minValue(0))
/** The retry key of `comments.create` and `comments.reply`, such as `crypto.randomUUID()`. */
export const requestIdSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(200))
const attachmentKey = v.pipe(v.string(), v.minLength(1), v.maxLength(500))

function invalid(issues: readonly v.BaseIssue<unknown>[], field: string): Error {
  const issue = issues[0]
  const path = [field, ...(issue?.path?.map(item => String(item.key)) ?? [])].join(".")
  return fail(commentsErrorDiagnostics.COMMENTS_R0018({ message: `${path}: ${issue?.message ?? "invalid."}` }), 400)
}

function check<T>(schema: v.GenericSchema<unknown, T>, value: unknown, field: string): T {
  const parsed = v.safeParse(schema, value)
  if (!parsed.success) throw invalid(parsed.issues, field)
  return parsed.output
}

function cleanBody(runtime: CommentsRuntime, input: { body: string, attachments: readonly string[], subject: CommentSubject, metadata?: CommentMetadata }): string {
  if (input.body.length > maximumCommentBodyLength) throw fail(commentsErrorDiagnostics.COMMENTS_R0018({ message: `body: Keep a message under ${maximumCommentBodyLength.toLocaleString("en")} characters.` }), 400)
  const trimmed = input.body.trim()
  if (trimmed || input.attachments.length) return trimmed
  const allowed = subjectDefinition(runtime, input.subject.kind)?.emptyBody
  if (allowed === true || (typeof allowed === "function" && allowed(input.metadata ? { metadata: input.metadata } : {}))) return ""
  throw fail(commentsErrorDiagnostics.COMMENTS_R0005(), 400)
}

function attachmentsOf(list: readonly string[] | undefined): string[] {
  const keys = check(v.pipe(v.array(attachmentKey), v.maxLength(maximumAttachments)), list ?? [], "attachments")
  return [...new Set(keys)]
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`
}

async function announce(runtime: CommentsRuntime, thread: CommentThread, message: CommentMessage | undefined, mentions: CommentUser[], fresh: CommentUser[], options: { comment: boolean, request?: Request, waitUntil?: (task: Promise<unknown>) => void }): Promise<void> {
  if (!message) return
  const { onComment, onMention } = runtime.definition
  const keep = (promise: Promise<unknown>) => {
    options.waitUntil?.(promise)
    runtime.background?.(promise)
  }
  const failedLater = (hook: "onComment" | "onMention") => (error: unknown) => {
    logFailure({ field: "comments", fields: { hook, thread: thread.id }, message: `Comments ${hook} failed`, error, waitUntil: keep }, () => globalThis.console.error(`[vitehub] Comments ${hook} failed:`, error))
  }
  if (options.comment && onComment) {
    try {
      await onComment({ mentions, message, thread, waitUntil: promise => keep(promise.catch(failedLater("onComment"))) })
    }
    catch (error) {
      logFailure({ field: "comments", fields: { hook: "onComment", thread: thread.id }, message: "Comments onComment failed", error, ...(options.request ? { request: options.request } : {}) }, () => globalThis.console.error("[vitehub] Comments onComment failed:", error))
    }
  }
  if (!onMention || !fresh.length) return
  const link = subjectDefinition(runtime, thread.subject.kind)?.link?.(thread)
  keep((async () => onMention({ message, thread, users: fresh, ...(link ? { link } : {}) }))().catch(failedLater("onMention")))
}

export interface CreateThreadInput {
  subject: CommentSubject
  anchor?: CommentAnchor
  body: string
  author: CommentUser
  actor?: CommentActor
  mentions?: readonly string[]
  mentionNames?: Record<string, string>
  attachments?: readonly string[]
  metadata?: CommentMetadata
  context?: CommentContext
  revision?: number
  /** A retry with the same key in the same scope gets the thread of the first call. */
  requestId?: string
}

export interface WriteOptions {
  writer?: CommentWriter
  /** The person whose `@` suggestions the mentions came from. Default: the author. */
  user?: CommentsUser | null
  /** What the server checked about `user`, for the mention checks. */
  gate?: CommentsPolicyGate
  /** Console admission of the calling reader, never of a mentioned recipient. */
  console?: boolean
  waitUntil?: (task: Promise<unknown>) => void
  /** The request of the call. A failed `onComment` goes on its evlog wide event. */
  request?: Request
  /** Whether the caller may read the thread that a retry of `createThread` gets back. Default: yes. */
  canRead?: (thread: CommentThread) => Promise<boolean>
}

/** The thread that an earlier `createThread` with this `requestId` stored. A retry gets it back before the create checks. */
export async function earlierThread(runtime: CommentsRuntime, input: Pick<CreateThreadInput, "requestId" | "subject">): Promise<CommentThread | undefined> {
  if (input.requestId === undefined) return undefined
  return await runtime.store.getByRequestId(scopeOf(runtime, input.subject), check(requestIdSchema, input.requestId, "requestId")) ?? undefined
}

/** Only the author of the first call gets its thread back, for the same subject, and only while they may read it. */
export async function retried(thread: CommentThread, input: Pick<CreateThreadInput, "author" | "subject">, canRead?: WriteOptions["canRead"]): Promise<CommentThread> {
  const sameSubject = thread.subject.kind === input.subject.kind && thread.subject.id === input.subject.id
  if (!sameSubject || thread.author.id !== personOf(input.author).id || (canRead && !(await canRead(thread)))) throw fail(commentsErrorDiagnostics.COMMENTS_R0022(), 409)
  return thread
}

/** Starts a thread. The caller checked access. */
export async function createThread(runtime: CommentsRuntime, input: CreateThreadInput, options: WriteOptions = {}): Promise<CommentThread> {
  const earlier = await earlierThread(runtime, input)
  if (earlier) return retried(earlier, input, options.canRead)
  const scope = scopeOf(runtime, input.subject)
  const metadata = input.metadata === undefined ? undefined : check(metadataSchema, input.metadata, "metadata")
  const context = input.context === undefined ? undefined : check(contextSchema, input.context, "context")
  const revision = input.revision === undefined ? undefined : check(revisionSchema, input.revision, "revision")
  const requestId = input.requestId === undefined ? undefined : check(requestIdSchema, input.requestId, "requestId")
  const attachments = attachmentsOf(input.attachments)
  const body = cleanBody(runtime, { attachments, body: input.body, subject: input.subject, ...(metadata ? { metadata } : {}) })
  const user = options.user === undefined ? { ...input.author } : options.user
  const { people: mentioned, ...recipients } = await checkMentions(runtime, { console: options.console, body, ids: input.mentions, mentionNames: input.mentionNames, subject: input.subject, user, ...(options.gate ? { gate: options.gate } : {}) })
  const author = personOf(input.author)
  const threadId = newId("thread")
  const created = await runtime.store.createThread({
    anchor: input.anchor ?? { kind: "page" },
    attachments,
    author,
    body,
    id: newId("message"),
    ...recipients,
    now: Date.now(),
    scope,
    subject: input.subject,
    threadId,
    ...(input.actor ? { actor: input.actor } : {}),
    ...(metadata ? { metadata } : {}),
    ...(context ? { context } : {}),
    ...(revision === undefined ? {} : { revision }),
    ...(requestId === undefined ? {} : { requestId }),
  })
  if (created.id !== threadId) return retried(created, input, options.canRead)
  await announce(runtime, created, created.messages[0], mentioned, mentioned, { comment: true, ...(options.request ? { request: options.request } : {}), ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}) })
  await threadChanged(runtime, created, "thread.created", options.writer, created.messages[0]?.id)
  return created
}

export interface ReplyInput {
  body: string
  author: CommentUser
  actor?: CommentActor
  mentions?: readonly string[]
  mentionNames?: Record<string, string>
  attachments?: readonly string[]
  /** A retry with the same key in the same thread gets the message of the first call. */
  requestId?: string
}

/** The message that an earlier reply with this `requestId` stored in the thread. A retry gets it back before the reply checks. */
export async function earlierReply(thread: CommentThread, requestId: string | undefined): Promise<CommentMessage | undefined> {
  if (requestId === undefined) return undefined
  const id = await replyMessageId(thread.id, check(requestIdSchema, requestId, "requestId"))
  return thread.messages.find(message => message.id === id)
}

/** Only the author of the first call gets its message back. */
export function retriedReply(thread: CommentThread, message: CommentMessage, author: CommentUser): { thread: CommentThread, message: CommentMessage } {
  if (message.author.id !== personOf(author).id) throw fail(commentsErrorDiagnostics.COMMENTS_R0022(), 409)
  return { message, thread }
}

/** Adds a message to a thread. The caller checked access. */
export async function replyToThread(runtime: CommentsRuntime, thread: CommentThread, input: ReplyInput, options: WriteOptions & { allowResolved?: boolean } = {}): Promise<{ thread: CommentThread, message: CommentMessage }> {
  const earlier = await earlierReply(thread, input.requestId)
  if (earlier) return retriedReply(thread, earlier, input.author)
  if (thread.status === "resolved" && !options.allowResolved) throw fail(commentsErrorDiagnostics.COMMENTS_R0016(), 409)
  const attachments = attachmentsOf(input.attachments)
  const body = cleanBody(runtime, { attachments, body: input.body, subject: thread.subject, ...(thread.metadata ? { metadata: thread.metadata } : {}) })
  const user = options.user === undefined ? { ...input.author } : options.user
  const { people: mentioned, ...recipients } = await checkMentions(runtime, { console: options.console, body, ids: input.mentions, mentionNames: input.mentionNames, thread, user, ...(options.gate ? { gate: options.gate } : {}) })
  const id = input.requestId === undefined ? newId("message") : await replyMessageId(thread.id, input.requestId)
  let next: CommentThread
  try {
    next = await runtime.store.addMessage(thread.id, {
      attachments,
      author: personOf(input.author),
      body,
      id,
      ...recipients,
      now: Date.now(),
      ...(input.actor ? { actor: input.actor } : {}),
    }, { allowResolved: options.allowResolved === true })
  }
  catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === "COMMENTS_R0022") {
      const stored = await runtime.store.getById(thread.id)
      const winner = stored?.messages.find(message => message.id === id)
      if (stored && winner) return retriedReply(stored, winner, input.author)
      throw fail(error, 409)
    }
    if (error instanceof Error && Reflect.get(error, "code") === "COMMENTS_R0016") throw fail(error, 409)
    if (error instanceof Error && Reflect.get(error, "code") === "COMMENTS_R0002") throw fail(error, 404)
    throw error
  }
  const message = next.messages.find(entry => entry.id === id)!
  await announce(runtime, next, message, mentioned, mentioned, { comment: true, ...(options.request ? { request: options.request } : {}), ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}) })
  await threadChanged(runtime, next, "message.replied", options.writer, message.id)
  return { message, thread: next }
}

/** Changes the text of a message. The caller checked access and authorship. */
export async function editMessage(runtime: CommentsRuntime, thread: CommentThread, messageId: string, input: { body: string, mentions?: readonly string[], mentionNames?: Record<string, string> }, options: WriteOptions & { user: CommentsUser | null, writes?: CommentWrites }): Promise<CommentThread> {
  const target = thread.messages.find(entry => entry.id === messageId)
  if (!target) throw fail(commentsErrorDiagnostics.COMMENTS_R0003({ messageId }), 404)
  const body = cleanBody(runtime, { attachments: target.attachments, body: input.body, subject: thread.subject, ...(thread.metadata ? { metadata: thread.metadata } : {}) })
  const { people: mentioned, ...recipients } = await checkMentions(runtime, { console: options.console, body, ids: input.mentions, mentionNames: input.mentionNames, previous: target, thread, user: options.user, ...(options.gate ? { gate: options.gate } : {}) })
  const outcome = { changed: true }
  const next = await runtime.store.editMessage(thread.id, target.id, { body, ...recipients, now: Date.now() }, options.writes, outcome)
  if (!outcome.changed) return next
  const fresh = mentioned.filter(person => !target.mentions.includes(person.id))
  await announce(runtime, next, next.messages.find(entry => entry.id === target.id), mentioned, fresh, { comment: false, ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}) })
  await threadChanged(runtime, next, "message.edited", options.writer, target.id)
  return next
}

function safeName(name: string): string {
  const cleaned = name.normalize("NFKC").replaceAll(/[^\w.-]+/g, "-").replaceAll(/^[-.]+|-+$/g, "").slice(0, 100)
  return cleaned || "file"
}

function decodeBase64(data: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) throw fail(commentsErrorDiagnostics.COMMENTS_R0017({ message: "The file data is not Base64." }), 400)
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

async function attachmentRecord(key: string, data: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(data)))
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")
  return JSON.stringify({ key, sha256 })
}

/** Checks a file and stores it with `storeAttachment`, else in the Blob store. The caller checked access. */
export async function storeAttachment(runtime: CommentsRuntime, input: { name: string, type: string, data: Uint8Array | string, subject?: CommentSubject }, user: CommentsUser | null): Promise<CommentAttachment> {
  const type = input.type.toLowerCase().split(";", 1)[0]!.trim()
  if (!attachmentTypes.includes(type)) throw fail(commentsErrorDiagnostics.COMMENTS_R0017({ message: `Comments does not attach files of type ${JSON.stringify(input.type)}.` }), 415)
  if (typeof input.data === "string" && input.data.length > Math.ceil(maximumAttachmentBytes / 3) * 4) throw fail(commentsErrorDiagnostics.COMMENTS_R0017({ message: "The file is larger than 5 MB." }), 413)
  const data = typeof input.data === "string" ? decodeBase64(input.data) : input.data
  if (data.byteLength > maximumAttachmentBytes) throw fail(commentsErrorDiagnostics.COMMENTS_R0017({ message: "The file is larger than 5 MB." }), 413)
  if (!data.byteLength) throw fail(commentsErrorDiagnostics.COMMENTS_R0017({ message: "The file is empty." }), 400)
  const name = safeName(input.name)
  const file = { data, name, size: data.byteLength, type }
  if (input.subject) scopeOf(runtime, input.subject)
  let key: string
  if (runtime.definition.storeAttachment) {
    key = check(attachmentKey, await runtime.definition.storeAttachment(file, { user, ...(input.subject ? { subject: input.subject } : {}) }), "storeAttachment")
  }
  else {
    if (!runtime.attachments) throw fail(commentsErrorDiagnostics.COMMENTS_R0014(), 501)
    const id = crypto.randomUUID()
    key = `comments/${id}/${name}`
    const [error] = await runtime.attachments.put(key, data, { contentType: type })
    if (error) throw error
    const record = new TextEncoder().encode(await attachmentRecord(key, data))
    const [recordError] = await runtime.attachments.put(`comments/${id}/.upload.json`, record, { contentType: "application/json" })
    if (recordError) throw recordError
  }
  return { key, name, size: file.size, type }
}

/** The thread through which `user` may read the file of `key`, else `COMMENTS_R0020` as not found. */
export async function attachmentThread(runtime: CommentsRuntime, key: string, readable: (thread: CommentThread) => Promise<boolean>): Promise<CommentThread> {
  check(attachmentKey, key, "key")
  let cursor: string | undefined
  do {
    const page = await runtime.store.getByAttachment(key, cursor)
    for (const thread of page.threads) {
      if (await readable(thread).catch(() => false)) return thread
    }
    cursor = page.cursor
  } while (cursor)
  throw fail(commentsErrorDiagnostics.COMMENTS_R0020({ key }), 404)
}

/** The Base64 text of the bytes of an attachment, for the operations and the MCP tools. */
export function base64(bytes: Uint8Array): string {
  let binary = ""
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

/**
 * Reads the file of `key` with `readAttachment`, else from the Blob store, for a reader who may read `thread`. A
 * stored type that Comments does not attach, such as SVG from an app's own hook, answers as a download.
 */
export async function readAttachment(runtime: CommentsRuntime, key: string, context: { user: CommentsUser | null, thread: CommentThread }): Promise<CommentsAttachmentBody> {
  const { readAttachment: read, storeAttachment: store } = runtime.definition
  const missing = () => fail(commentsErrorDiagnostics.COMMENTS_R0020({ key }), 404)
  let data: Blob | null | undefined
  if (read) data = await read(key, { thread: context.thread, user: context.user ? { ...context.user } : null })
  else if (store) throw fail(commentsErrorDiagnostics.COMMENTS_R0021(), 501)
  else if (runtime.attachments?.get) {
    const match = /^comments\/([\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})\/\w[\w.-]{0,99}$/.exec(key)
    if (!match) throw missing()
    const [recordError, record] = await runtime.attachments.get(`comments/${match[1]}/.upload.json`)
    if (recordError) throw recordError
    if (!record || record.size > 1024) throw missing()
    const [error, found] = await runtime.attachments.get(key)
    if (error) throw error
    if (!found || found.size > maximumAttachmentBytes || await record.text() !== await attachmentRecord(key, new Uint8Array(await found.arrayBuffer()))) throw missing()
    data = found
  }
  else throw fail(commentsErrorDiagnostics.COMMENTS_R0014(), 501)
  if (!data) throw missing()
  const stored = data.type.toLowerCase().split(";", 1)[0]!.trim()
  const type = attachmentTypes.includes(stored) ? stored : "application/octet-stream"
  const name = safeName(data instanceof File && data.name ? data.name : key.split("/").at(-1) ?? "file")
  return { data, inline: inlineTypes.includes(type), key, name, size: data.size, type }
}

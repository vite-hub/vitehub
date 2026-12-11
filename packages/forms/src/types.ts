import type { StandardSchemaV1 } from "@standard-schema/spec"

declare global {
  namespace ViteHub {
    interface AuthRegistry {}
  }
}

/** Where a submission is in the owner's inbox. */
export type FormStatus = "open" | "done" | "spam"

/** The signed-in person who sent a submission. */
export interface FormUser {
  id: string
  name?: string
  email?: string
}

/**
 * The part of the page that the sender pointed at: an element, and inside it a W3C text quote of the selected text.
 * It is the shape of a Comments text anchor, so `resolveAnchor({ kind: "text", ...anchor })` of `@vite-hub/comments/client` finds the sentence.
 * `exact` is empty when the sender pointed at the whole element.
 */
export interface FormAnchor {
  /** A CSS selector of the element. */
  selector: string
  /** The selected text. At most 1,000 characters. */
  exact: string
  /** Up to 64 characters before `exact`, to tell repeated text apart. */
  prefix: string
  /** Up to 64 characters after `exact`. */
  suffix: string
}

/** One message that a visitor sent through a form. */
export interface FormSubmission<TData = unknown> {
  id: string
  /** The form name, such as `contact`. */
  form: string
  /** The validated output of the form schema, in its JSON representation. */
  data: TData
  /** The app path that the form was on, such as `/pricing`. */
  page: string | null
  anchor: FormAnchor | null
  user: FormUser | null
  status: FormStatus
  /** Milliseconds since the epoch. */
  createdAt: number
  updatedAt: number
}

/** A fixed-window budget for each sender address. */
export interface FormRateLimit {
  limit: number
  /** A duration such as `30s`, `1m`, or `1h`. */
  window: string
}

/** The email that the owner gets for each submission. */
export interface FormEmailNotify<TData> {
  to: string | readonly string[]
  /** The sender address. Default: the `from` of the Email configuration. */
  from?: string
  subject?: string | ((data: TData) => string)
  /** The field that holds the sender's email, so a reply goes to them. */
  replyTo?: Extract<keyof TData, string>
}

/** What `defineForm()` sends after it stores a submission. */
export interface FormNotify<TData> {
  email?: FormEmailNotify<TData>
}

/** The signed-in user of ViteHub Auth, with every field of the app's Auth Definition, such as `role`. */
export type FormAuthUser = ViteHub.AuthRegistry extends { sessionResult: { user: infer TUser extends { id: string } } } ? TUser : Record<string, unknown> & { id: string }

/** The Auth Session of the signed-in user. */
export type FormAuthSession = ViteHub.AuthRegistry extends { sessionResult: { session: infer TSession extends object } } ? TSession : Record<string, unknown>

/** The signed-in caller of a request, from ViteHub Auth. */
export interface FormIdentity {
  user: FormAuthUser
  session: FormAuthSession
}

/** The input of `authorize`. A signed-out caller has `user` and `session` set to `null`. */
export interface FormAuthorizeContext {
  request: Request
  user: FormAuthUser | null
  session: FormAuthSession | null
}

/**
 * Who may send a form. `true` requires sign-in. A callback decides each request, also for a signed-out caller: return
 * `false` for 403 (401 when signed out), or a `Response` to answer with it.
 */
export type FormAuthorize = true | ((context: FormAuthorizeContext) => boolean | Response | Promise<boolean | Response>)

export interface FormSubmitContext {
  request: Request
}

type FormJsonValue = null | boolean | number | string | readonly FormJsonValue[] | FormJsonObject
type FormJsonObject = { readonly [key: string]: FormJsonValue }
export type FormSubmitAnswer = void | Response | FormJsonObject

export interface DefineFormOptions<TSchema extends StandardSchemaV1, TData extends FormSubmitAnswer = FormSubmitAnswer> {
  /** Any Standard Schema with JSON output: plain objects, arrays, strings, finite numbers, booleans, or null. */
  schema: TSchema
  /** Who may send. Default: anyone. `true` requires sign-in with ViteHub Auth. */
  authorize?: FormAuthorize
  /** Default `{ limit: 5, window: "1m" }` for each sender address. `true` keeps the default. `false` turns it off. */
  rateLimit?: FormRateLimit | boolean
  /**
   * A field that people leave empty and bots fill. A filled field gets a success answer and is not stored.
   * Default `website`. `true` keeps the default. `false` turns it off.
   */
  honeypot?: string | boolean
  /** Largest body in bytes. Default 64 KB. */
  maxBytes?: number
  /**
   * Other origins that may post an HTML form, such as `https://example.com`. The app's own origin may always post. The
   * route sends no CORS headers, so `submitForm()` and other `fetch` calls work only from the app's own origin.
   */
  origins?: readonly string[]
  /** Keep submissions in the Database, for the Console inbox. Default `true`; requires a store service. */
  store?: boolean
  notify?: FormNotify<StandardSchemaV1.InferOutput<TSchema>>
  /**
   * Runs after validation and before the submission is stored. Return a Response to answer with it and store nothing,
   * for example a 404 when the reported page does not exist. Return a JSON object to store the submission as usual and
   * send the object to the client next to the `id`, such as `{ status: "queued" }`. For requests that accept JSON
   * instead of HTML, h3 `createError({ status })` and ViteHub errors answer with their status, such as 409 for
   * `WORKSPACE_CONFLICT`. Other errors answer 500. For requests that accept HTML, the framework handles thrown errors.
   */
  onSubmit?: (submission: FormSubmission<StandardSchemaV1.InferOutput<TSchema>>, context: FormSubmitContext) => TData | Promise<TData>
}

/** A form that `defineForm()` checked. */
export interface FormDefinition<TSchema extends StandardSchemaV1 = StandardSchemaV1, TData extends FormSubmitAnswer = FormSubmitAnswer> {
  readonly "~form": true
  readonly options: Readonly<DefineFormOptions<TSchema, TData>>
}

type FormAnswerOf<TForm> = TForm extends { readonly options: { readonly onSubmit?: (...args: never) => infer TResult } } ? Awaited<TResult> : FormSubmitAnswer
type FormAnswerFields<T> = T extends FormJsonObject ? Partial<Omit<T, "id">> : never

/**
 * The JSON body of a send that worked: the `id`, and the object that `onSubmit` returned. Pass the type of the
 * Definition to read it typed: `submitForm<typeof report>("report", values)`. Without it, the fields are `unknown`.
 * Hook fields can be absent, for example on a retry with the same `Idempotency-Key`. When the hook can return a
 * custom `Response`, all fields are unknown. Only a string `id` is a receipt.
 */
export type FormSent<TForm = unknown> = [Extract<FormAnswerOf<TForm>, Response>] extends [never]
  ? { id?: string } & ([FormAnswerFields<FormAnswerOf<TForm>>] extends [never] ? unknown : FormAnswerFields<FormAnswerOf<TForm>>)
  : Record<string, unknown>

/** One validation problem. `path` is empty for a problem of the whole form. */
export interface FormIssue {
  message: string
  path: (string | number)[]
}

/** The rate limit decision for one request. */
export interface FormRateLimitDecision {
  allowed: boolean
  /** Seconds until the sender may try again. */
  retryAfter?: number
}

export interface FormEmailMessage {
  to: string | readonly string[]
  from?: string
  replyTo?: string
  subject: string
  text: string
}

/** What a submission reads, writes, and sends. A framework integration passes them; tests pass fakes. */
export interface FormServices {
  store?: FormsStore
  /** Reads the caller from the bounded request. A `Response` stops the submission. */
  identify?: (request: Request) => FormIdentity | Response | null | Promise<FormIdentity | Response | null>
  rateLimit?: (request: Request, key: string, policy: FormRateLimit) => Promise<FormRateLimitDecision>
  email?: (message: FormEmailMessage) => Promise<void>
  /** Keeps background work, such as a notification, alive after the response. */
  waitUntil?: (promise: Promise<unknown>) => void
  /** Reports a failure that does not change the response, such as a notification that did not send. */
  log?: (message: string, error: unknown) => void
  now?: () => number
  id?: () => string
}

export interface ListFormSubmissionsOptions {
  form?: string
  status?: FormStatus
  /** Default 100, at most 500. */
  limit?: number
  /** Where the next page starts: the `createdAt` and `id` of the last submission of the page before. */
  before?: { createdAt: number, id: string }
}

/** Lifecycle phase of a pending submission reservation. */
export type FormReservationPhase = "reserved" | "publishing"

/** A pending submission reservation left while `onSubmit` runs or after a crash before commit. */
export interface FormReservation {
  id: string
  /** The form name, such as `contact`. */
  form: string
  /** Phase when the reservation was last updated. */
  phase: FormReservationPhase
  /** Milliseconds elapsed since the reservation was created. */
  ageMs: number
  /** Monotonic revision token required by `reservations.resolve()`. */
  revision: string
  /** Milliseconds since the epoch when the reservation was created. */
  createdAt: number
  /** Milliseconds since the epoch when the reservation was last updated. */
  updatedAt: number
}

export interface ListFormReservationsOptions {
  form?: string
  /** Only return reservations at least this old in milliseconds. */
  minAgeMs?: number
  /** Default 100, at most 500. */
  limit?: number
  /** Current time in milliseconds since the epoch. Defaults to `Date.now()`. */
  now?: number
}

/**
 * Operator recovery action for a pending reservation:
 * - `"release"` deletes the reservation so the idempotency key can be retried.
 * - `"commit"` publishes the stored payload as an `"open"` submission without re-running `onSubmit`.
 */
export type FormReservationResolveAction = "release" | "commit"

export interface ResolveFormReservationOptions {
  /** Revision returned by `reservations.list()`. Resolution aborts if the reservation changed. */
  expectedRevision: string
  action: FormReservationResolveAction
  /** Current time in milliseconds since the epoch. Defaults to `Date.now()`. */
  now?: number
}

export type ResolveFormReservationResult =
  | { resolved: true, action: "release", id: string }
  | { resolved: true, action: "commit", id: string, submission: FormSubmission }
  | { resolved: false, reason: "not_found" | "revision_mismatch" | "payload_missing" }

/** Operator inspection and recovery for stuck pending submission reservations. */
export interface FormsReservationsStore {
  list(options?: ListFormReservationsOptions): Promise<FormReservation[]>
  resolve(id: string, options: ResolveFormReservationOptions): Promise<ResolveFormReservationResult>
}

/** Where submissions live. */
export interface FormsStore {
  /** Stores a new submission. Returns false if its id already exists or is reserved. */
  insert(submission: FormSubmission): Promise<boolean>
  /**
   * Like `insert`, but atomically reserves the id before calling `beforeInsert`. A collision skips the callback.
   * Keep the reservation out of the inbox, and release it if the callback returns false or throws.
   * If it returns true, publish the submission; if that write fails, make a best-effort attempt to release the
   * reservation before rethrowing the write error. When cleanup succeeds, a retry can store the submission and runs
   * `beforeInsert` again. When cleanup fails, the reservation stays pending and retries collide.
   * Return false for a collision or a callback veto.
   */
  insertWith(submission: FormSubmission, beforeInsert: () => Promise<boolean>): Promise<boolean>
  list(options?: ListFormSubmissionsOptions): Promise<FormSubmission[]>
  get(id: string): Promise<FormSubmission | undefined>
  setStatus(id: string, status: FormStatus, now: number): Promise<FormSubmission | undefined>
  /** Deletes the submissions that this signed-in user sent. Auth calls it when the user deletes the account. */
  deleteUser(userId: string): Promise<void>
  /** Lists and conditionally resolves stuck pending reservations. */
  reservations?: FormsReservationsStore
}

/** A Forms store with built-in support for reservation recovery. */
export interface FormsStoreWithReservations extends FormsStore {
  reservations: FormsReservationsStore
}
